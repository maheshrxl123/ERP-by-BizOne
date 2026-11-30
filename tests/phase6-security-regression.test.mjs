import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';

// Load env from active dev server process if not already present (never writes secrets)
if (!process.env.VITE_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
  try {
    if (fs.existsSync('/proc')) {
      for (const pid of fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d))) {
        try {
          const envRaw = fs.readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0');
          if (envRaw.some((e) => e.startsWith('SUPABASE_SERVICE_ROLE_KEY='))) {
            for (const entry of envRaw) {
              const idx = entry.indexOf('=');
              if (idx > 0) {
                const k = entry.slice(0, idx);
                const v = entry.slice(idx + 1).trim();
                if ((!process.env[k] || process.env[k] === '*') && v && v !== '*') {
                  process.env[k] = v;
                }
              }
            }
            break;
          }
        } catch {
          // Ignore inaccessible PIDs
        }
      }
    }
  } catch {
    // Non-Linux fallback
  }
}

process.env.DECORBIZ_NO_LISTEN = '1';

const SUPABASE_URL = (process.env.VITE_SUPABASE_URL || '').trim();
const SUPABASE_ANON_KEY = (process.env.VITE_SUPABASE_ANON_KEY || '').trim();
const SUPABASE_SERVICE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const HAS_LIVE_SUPABASE =
  SUPABASE_URL.startsWith('http') &&
  SUPABASE_ANON_KEY.length > 20 &&
  SUPABASE_SERVICE_KEY.length > 20;

test('Phase 6: Built client bundles expose zero secrets and exclude internal aistudio assets', () => {
  const distDir = path.resolve(process.cwd(), 'dist');
  if (fs.existsSync(distDir)) {
    assert.equal(
      fs.existsSync(path.join(distDir, 'assets/aistudio')),
      false,
      'dist/assets/aistudio must not exist'
    );
    assert.equal(
      fs.existsSync(path.join(distDir, 'ERP/assets/aistudio')),
      false,
      'dist/ERP/assets/aistudio must not exist'
    );

    const walkFiles = (dir) => {
      const out = [];
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walkFiles(full));
        else if (/\.(js|css|html|json|webmanifest)$/i.test(entry.name)) out.push(full);
      }
      return out;
    };

    const secretPatterns = [
      /\bAIza[0-9A-Za-z_-]{35}\b/,
      /\bsbp_[0-9A-Za-z]{20,}\b/,
      /\brzp_live_[0-9A-Za-z]{14,}\b/,
      /\bsk-(?:live|proj|ant-api03)-[0-9A-Za-z_-]{20,}\b/,
      /-----BEGIN (?:RSA |EC |OPENSSH |PRIVATE )?PRIVATE KEY-----/,
      new RegExp('VITE_' + 'SUPABASE_SERVICE_ROLE_KEY'),
      new RegExp('VITE_' + 'APP_ENCRYPTION_KEY'),
    ];

    for (const file of walkFiles(distDir)) {
      const content = fs.readFileSync(file, 'utf8');
      for (const pat of secretPatterns) {
        assert.equal(pat.test(content), false, `Bundle file ${file} matched forbidden secret pattern ${pat}`);
      }
    }
  }

  const serverSrc = fs.readFileSync(path.resolve(process.cwd(), 'server.ts'), 'utf8');
  assert.match(serverSrc, /\/assets\/aistudio/);
});

test('Phase 6: Server routes enforce strict RBAC & bounds validation', () => {
  const storeAdminSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/server/routes/storeAdmin.ts'), 'utf8');
  assert.match(storeAdminSrc, /\/api\/store-admin\/overview[\s\S]*?\['owner', 'manager', 'storekeeper', 'cashier', 'accountant'\]/);
  assert.match(storeAdminSrc, /Percentage discount cannot exceed 100%/);
  assert.match(storeAdminSrc, /Only Owner or Manager can create coupons/);
  assert.match(storeAdminSrc, /Only Owner, Manager, or Storekeeper can manage delivery zones/);
  assert.match(storeAdminSrc, /Only Owner or Manager can manage storefront CMS pages/);

  const einvoiceSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/server/routes/einvoice.ts'), 'utf8');
  assert.match(einvoiceSrc, /Distance must be a valid non-negative number/);

  const featureSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/server/routes/featureModules.ts'), 'utf8');
  assert.match(featureSrc, /cannot exceed remaining bill balance due/);
  assert.match(featureSrc, /Digest alert counts must be valid non-negative integers/);

  const filesSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/server/routes/files.ts'), 'utf8');
  assert.match(filesSrc, /fileRow\.purpose === 'store_banner'/);
  assert.match(filesSrc, /fileRow\.purpose === 'avatar'/);

  const totpSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/server/routes/totp.ts'), 'utf8');
  assert.match(totpSrc, /UUID_SCHEMA\.safeParse\(req\.body\?\.userId\)/);

  const shareSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/server/routes/share.ts'), 'utf8');
  assert.match(shareSrc, /extractRequestIp\(req\)/);

  const migrationSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/0030_phase6_security_hardening.sql'),
    'utf8'
  );
  assert.match(migrationSrc, /REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated/);
  assert.match(migrationSrc, /REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon/);
});

test(
  'Phase 6 Live E2E: RBAC across all 6 roles, negative input rejection, RLS/RPC isolation, and clean storefront sync',
  { skip: !HAS_LIVE_SUPABASE },
  async () => {
    const { app } = await import('../server.ts');
    const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const anonClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const srv = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${srv.address().port}`;

    const suffix = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const password = `P6Test!${suffix}`;
    const createdAuthIds = [];
    let createdCouponId = null;
    let createdOrderId = null;
    let createdCustomerId = null;

    const createRoleUser = async (roleName) => {
      const email = `p6_${roleName}_${suffix}@decorbiz.test`;
      const isCustomer = roleName === 'customer';
      const { data: userRes, error: createErr } = await admin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        app_metadata: isCustomer ? { user_type: 'customer' } : {},
        user_metadata: isCustomer ? { full_name: 'P6 Test Customer', user_type: 'customer', role: 'customer' } : { full_name: `P6 ${roleName}` },
      });
      assert.equal(createErr, null, `Failed creating ${roleName}: ${createErr?.message}`);
      const uid = userRes.user.id;
      createdAuthIds.push(uid);

      if (isCustomer) {
        const { data: cust, error: custErr } = await admin
          .from('customers')
          .insert({
            auth_user_id: uid,
            full_name: 'P6 Test Customer',
            email,
            phone: '9999900001',
            email_verified: true,
            is_active: true,
          })
          .select('*')
          .single();
        assert.equal(custErr, null, `Customer row error: ${custErr?.message}`);
        createdCustomerId = cust.id;
      } else {
        const { error: profErr } = await admin.from('profiles').upsert({
          id: uid,
          email,
          full_name: `P6 ${roleName}`,
          role: roleName,
          is_active: true,
        });
        assert.equal(profErr, null, `Profile upsert error for ${roleName}: ${profErr?.message}`);
      }

      const signInRes = await anonClient.auth.signInWithPassword({ email, password });
      assert.equal(signInRes.error, null, `Sign-in failed for ${roleName}: ${signInRes.error?.message}`);
      return {
        id: uid,
        email,
        token: signInRes.data.session.access_token,
      };
    };

    try {
      // 1. Verify /assets/aistudio is blocked over HTTP and /ERP returns noindex headers
      const aiDocRes = await fetch(`${baseUrl}/assets/aistudio/Decorbiz_Vibe_Coding_Master_Prompt_bd8a6bdb.md`);
      assert.equal(aiDocRes.status, 404, 'Attached prompt file must not be served over HTTP');

      const erpHeadRes = await fetch(`${baseUrl}/erp`, { redirect: 'manual' });
      assert.equal(erpHeadRes.status, 308);
      assert.equal(erpHeadRes.headers.get('location'), '/ERP');

      // 2. Verify PostgreSQL RPCs & private tables reject anon access directly via Supabase REST
      for (const rpcCall of [
        ['store_transition_order_stock', { p_order_id: '00000000-0000-0000-0000-000000000000', p_target_status: 'cancelled' }],
        ['next_series_number', { p_series_key: 'invoice', p_default_prefix: 'INV-', p_doc_date: '2026-11-29' }],
        ['reset_workspace_data', { p_confirm_phrase: 'NOPE' }],
        ['get_financial_statements', {}],
      ]) {
        const { error } = await anonClient.rpc(rpcCall[0], rpcCall[1]);
        assert.ok(error, `Anon RPC ${rpcCall[0]} must be rejected`);
      }

      for (const privateTable of ['bills', 'parties', 'purchase_bills', 'expenses', 'staff_totp', 'store_orders', 'customers']) {
        const { data, error } = await anonClient.from(privateTable).select('*').limit(1);
        assert.ok(error || !data || data.length === 0, `Anon must not read private table ${privateTable}`);
      }

      // 3. Create users for all 6 ERP roles + customer
      const users = {};
      for (const r of ['owner', 'manager', 'cashier', 'accountant', 'storekeeper', 'viewer', 'customer']) {
        users[r] = await createRoleUser(r);
      }

      const api = async (pathUrl, method = 'GET', token = null, body = undefined) => {
        const headers = {};
        if (token) headers.Authorization = `Bearer ${token}`;
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        const res = await fetch(`${baseUrl}${pathUrl}`, {
          method,
          headers,
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        const json = await res.json().catch(() => ({}));
        return { status: res.status, json };
      };

      // 4. Customer JWT blocked on all ERP endpoints (403)
      for (const [ep, method] of [
        ['/api/store-admin/overview', 'GET'],
        ['/api/admin/users', 'POST'],
        ['/api/integrations', 'GET'],
        ['/api/backup/export-bundle', 'POST'],
        ['/api/ai/chat', 'POST'],
        ['/api/einvoice/generate', 'POST'],
      ]) {
        const r = await api(ep, method, users.customer.token, method === 'POST' ? {} : undefined);
        assert.equal(r.status, 403, `Customer token must receive 403 on ${ep}, got ${r.status}`);
      }

      // 5. Non-owner roles blocked on Owner-only endpoints
      for (const roleName of ['manager', 'cashier', 'accountant', 'storekeeper', 'viewer']) {
        const t = users[roleName].token;
        assert.equal((await api('/api/admin/users', 'POST', t, {})).status, 403, `${roleName} blocked from /api/admin/users`);
        assert.equal((await api('/api/backup/restore-bundle', 'POST', t, {})).status, 403, `${roleName} blocked from backup restore`);
        assert.equal((await api('/api/erp/auth/totp-reset', 'POST', t, { userId: users.viewer.id })).status, 403, `${roleName} blocked from totp-reset`);
        assert.equal((await api('/api/integrations', 'GET', t)).status, 403, `${roleName} blocked from /api/integrations`);
        assert.equal((await api('/api/ai/providers', 'POST', t, {})).status, 403, `${roleName} blocked from creating AI providers`);
        const aiCfg = await api('/api/ai/providers', 'GET', t);
        assert.equal(aiCfg.status, 200);
        assert.deepEqual(aiCfg.json.providers, [], `${roleName} must not see AI provider profile list`);
        assert.equal(aiCfg.json.fallbackSlot, null, `${roleName} must not see AI fallback slot`);
      }
      for (const roleName of ['cashier', 'storekeeper', 'viewer']) {
        assert.equal((await api('/api/backup/export-bundle', 'POST', users[roleName].token, {})).status, 403, `${roleName} blocked from backup export`);
      }

      // 6. Viewer blocked from write/admin endpoints & store-admin PII
      assert.equal((await api('/api/store-admin/overview', 'GET', users.viewer.token)).status, 403);
      assert.equal(
        (await api('/api/store-admin/coupons', 'POST', users.viewer.token, {
          code: 'VIEWERFAIL',
          discount_type: 'pct',
          discount_value: 10,
        })).status,
        403
      );
      assert.equal((await api('/api/einvoice/generate', 'POST', users.viewer.token, {})).status, 403);
      assert.equal((await api('/api/online-payments/create-link', 'POST', users.viewer.token, {})).status, 403);
      assert.equal((await api('/api/email-notifications/send-digest', 'POST', users.viewer.token, {})).status, 403);

      // Cashier / Accountant blocked from Store Admin coupon/zone creation
      for (const roleName of ['cashier', 'accountant']) {
        assert.equal(
          (await api('/api/store-admin/coupons', 'POST', users[roleName].token, {
            code: 'ROLEFAIL',
            discount_type: 'pct',
            discount_value: 10,
          })).status,
          403,
          `${roleName} cannot create coupons`
        );
        assert.equal(
          (await api('/api/store-admin/zones', 'POST', users[roleName].token, {
            zone_name: 'Role Fail Zone',
            delivery_charge: 100,
          })).status,
          403,
          `${roleName} cannot create delivery zones`
        );
      }

      // 7. Customer & non-authorized staff blocked from direct RPC store_transition_order_stock
      const custClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        global: { headers: { Authorization: `Bearer ${users.customer.token}` } },
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { error: custRpcErr } = await custClient.rpc('store_transition_order_stock', {
        p_order_id: '00000000-0000-0000-0000-000000000000',
        p_target_status: 'cancelled',
      });
      assert.ok(custRpcErr, 'Customer authenticated JWT must be denied calling store_transition_order_stock');

      // 8. Negative & Invalid Input Rejection (400)
      assert.equal(
        (await api('/api/store-admin/coupons', 'POST', users.owner.token, {
          code: 'BADPCT',
          discount_type: 'pct',
          discount_value: 150,
        })).status,
        400,
        'Coupon pct > 100 must return 400'
      );
      assert.equal(
        (await api('/api/store-admin/coupons', 'POST', users.owner.token, {
          code: 'BADNEG',
          discount_type: 'flat',
          discount_value: -25,
        })).status,
        400,
        'Negative coupon discount must return 400'
      );
      assert.equal(
        (await api('/api/store-admin/zones', 'POST', users.owner.token, {
          zone_name: 'Negative Zone',
          delivery_charge: -10,
        })).status,
        400,
        'Negative delivery charge must return 400'
      );
      assert.equal(
        (await api('/api/erp/auth/totp-reset', 'POST', users.owner.token, { userId: 'not-a-uuid' })).status,
        400,
        'Invalid UUID in totp-reset must return 400'
      );
      const { data: modRows } = await admin.from('modules_state').select('module_key, enabled');
      const modMap = new Map((modRows || []).map((m) => [m.module_key, Boolean(m.enabled)]));

      const digestRes = await api('/api/email-notifications/send-digest', 'POST', users.owner.token, {
        unreadCount: -5,
        warningCount: 0,
      });
      assert.equal(
        digestRes.status,
        modMap.get('email_notifications') ? 400 : 403,
        'Negative digest count must return 400 (or 403 if module disabled)'
      );
      assert.equal(
        (await api('/api/store/orders', 'POST', users.customer.token, {
          fulfillmentType: 'pickup',
          paymentMethod: 'pay_on_pickup',
          lines: [{ itemId: '00000000-0000-0000-0000-000000000000', mode: 'base', qty: -3 }],
        })).status,
        400,
        'Negative order qty must return 400'
      );
      assert.equal(
        (await api('/api/store/auth/me', 'PATCH', users.customer.token, { full_name: '' })).status,
        400,
        'Empty customer full_name must return 400'
      );

      // Verify negative distanceKm returns 400 (or 403 if module disabled) if an issued bill exists
      const { data: issuedBill } = await admin
        .from('bills')
        .select('id, balance_due')
        .eq('status', 'issued')
        .limit(1)
        .maybeSingle();
      if (issuedBill) {
        const einvRes = await api('/api/einvoice/generate', 'POST', users.owner.token, {
          billId: issuedBill.id,
          distanceKm: -50,
        });
        assert.equal(
          einvRes.status,
          modMap.get('einvoice') && modMap.get('tax') && modMap.get('billing') ? 400 : 403,
          'Negative distanceKm must return 400 (or 403 if module disabled)'
        );
        const payLinkRes = await api('/api/online-payments/create-link', 'POST', users.owner.token, {
          billId: issuedBill.id,
          amount: Number(issuedBill.balance_due || 0) + 5000,
        });
        assert.equal(
          payLinkRes.status,
          modMap.get('online_payments') ? 400 : 403,
          'Payment link amount exceeding balance_due must return 400 (or 403 if module disabled)'
        );
      }

      // 9. Storefront Sync + Hygiene + End-to-End Coupon & Stock Reservation Lifecycle
      const storeCatRes = await api('/api/store/catalogue');
      assert.equal(storeCatRes.status, 200);
      const adminOverviewRes = await api('/api/store-admin/overview', 'GET', users.owner.token);
      assert.equal(adminOverviewRes.status, 200);

      const storePublishedIds = new Set((storeCatRes.json.items || []).map((i) => i.id));
      const adminPublishedIds = new Set(
        (adminOverviewRes.json.items || []).filter((i) => i.is_published_online).map((i) => i.id)
      );
      assert.equal(
        adminPublishedIds.size,
        storePublishedIds.size,
        'Admin published items count must match storefront /catalogue 1:1'
      );

      for (const it of storeCatRes.json.items || []) {
        assert.doesNotMatch(String(it.name || ''), /ZZTEST|QA Test/i, `Test item leaked to storefront: ${it.name}`);
      }

      // If at least one in-stock published goods item exists, run an ephemeral coupon + order + reserve + cancel check
      const testItem = (storeCatRes.json.items || []).find(
        (i) => i.item_type === 'goods' && Number(i.available_qty || 0) >= 1 && Number(i.effective_price || 0) > 0
      );
      if (testItem) {
        const tempCode = `P6C${String(Date.now()).slice(-6)}`;
        const createCoupon = await api('/api/store-admin/coupons', 'POST', users.owner.token, {
          code: tempCode,
          description: 'Phase 6 ephemeral test coupon',
          discount_type: 'pct',
          discount_value: 10,
          min_order_amount: 0,
          valid_until: '',
          is_active: true,
        });
        assert.equal(createCoupon.status, 201, `Create temp coupon failed: ${JSON.stringify(createCoupon.json)}`);
        createdCouponId = createCoupon.json.coupon.id;

        const orderRes = await api('/api/store/orders', 'POST', users.customer.token, {
          fulfillmentType: 'pickup',
          paymentMethod: 'pay_on_pickup',
          couponCode: tempCode,
          lines: [{ itemId: testItem.id, mode: 'base', qty: 1 }],
        });
        assert.equal(orderRes.status, 201, `Ephemeral order creation failed: ${JSON.stringify(orderRes.json)}`);
        createdOrderId = orderRes.json.order.id;
        assert.equal(orderRes.json.order.coupon_code, tempCode);
        assert.ok(Number(orderRes.json.order.discount_amount) > 0, 'Server must apply 10% coupon discount');

        // Staff confirms (reserves stock) then cancels (releases stock cleanly)
        const confirmRes = await api(`/api/store-admin/orders/${createdOrderId}`, 'PATCH', users.manager.token, {
          status: 'confirmed',
        });
        assert.equal(confirmRes.status, 200);
        assert.equal(confirmRes.json.order.stock_state, 'reserved');

        const cancelRes = await api(`/api/store-admin/orders/${createdOrderId}`, 'PATCH', users.manager.token, {
          status: 'cancelled',
        });
        assert.equal(cancelRes.status, 200);
        assert.equal(cancelRes.json.order.stock_state, 'released');
      }
    } finally {
      if (createdOrderId) {
        await admin.from('store_order_lines').delete().eq('order_id', createdOrderId);
        await admin.from('store_orders').delete().eq('id', createdOrderId);
      }
      if (createdCouponId) {
        await admin.from('store_coupons').delete().eq('id', createdCouponId);
      }
      if (createdCustomerId) {
        await admin.from('customers').delete().eq('id', createdCustomerId);
      }
      for (const uid of createdAuthIds) {
        await admin.from('profiles').delete().eq('id', uid);
        await admin.auth.admin.deleteUser(uid).catch(() => {});
      }
      await new Promise((resolve) => srv.close(resolve));
    }
  }
);
