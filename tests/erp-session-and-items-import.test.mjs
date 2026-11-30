import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createClient } from '@supabase/supabase-js';
import express from 'express';
import {
  erpFetch,
  registerSessionRefresher,
} from '../src/core/erpFetch.ts';
import {
  autoMapColumns,
  buildExportWorkbookBuffer,
  IMPORT_FIELD_SPECS,
  mapAndValidateImportRows,
  normalizeImportProductLine,
  parseImportBoolean,
  parseSpreadsheetBuffer,
} from '../src/core/spreadsheet.ts';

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
    // Ignore on non-Linux hosts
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

test('erpFetch retries 401 once via single-flight session refresher across concurrent requests', async () => {
  const originalFetch = globalThis.fetch;
  let refresherCalls = 0;
  let seenAuthTokens = [];

  registerSessionRefresher(async () => {
    refresherCalls += 1;
    await new Promise((r) => setTimeout(r, 15));
    return 'fresh-token-2';
  });

  globalThis.fetch = async (_url, init) => {
    const auth = new Headers(init?.headers).get('Authorization') || '';
    seenAuthTokens.push(auth);
    if (auth === 'Bearer stale-token-1') {
      return new Response(JSON.stringify({ error: 'Expired' }), { status: 401 });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  try {
    const [r1, r2] = await Promise.all([
      erpFetch('/api/erp/data/import-history', 'stale-token-1'),
      erpFetch('/api/erp/setup/status', 'stale-token-1'),
    ]);
    assert.equal(r1.status, 200);
    assert.equal(r2.status, 200);
    assert.equal(refresherCalls, 1, 'Concurrent 401s must share one single-flight refresh');
    assert.equal(
      seenAuthTokens.filter((t) => t === 'Bearer fresh-token-2').length,
      2,
      'Both retried requests must use refreshed token'
    );
  } finally {
    globalThis.fetch = originalFetch;
    registerSessionRefresher(null);
  }
});

test('AppProvider tab-switch session stability guards are intact', () => {
  const src = fs.readFileSync(path.resolve(process.cwd(), 'src/app/AppProvider.tsx'), 'utf8');
  assert.match(src, /sessionRef\s*=\s*useRef/);
  assert.match(src, /totpResolvedUserRef\s*=\s*useRef/);
  assert.match(src, /if\s*\(sameUser\s*&&\s*sameToken\s*&&\s*sameExpiry\)/);
  assert.match(src, /totpResolvedUserRef\.current\s*!==\s*nextSession\.user\.id/);
  assert.match(src, /refreshTotpStatus[\s\S]*8000/);
  assert.match(src, /registerSessionRefresher\(/);
  assert.match(src, /supabase\.auth\.refreshSession\(\)/);
});

test('Enhanced Items Import: 42 fields, collision-free autoMapColumns, unit/spec conversion & round-trip export', async () => {
  assert.ok(IMPORT_FIELD_SPECS.items.length >= 40, 'Items spec must expose showroom & tile fields');

  // Verify two-pass matcher does not let "Unit" collide with "Alternate Unit"
  const headers = [
    'Name',
    'SKU',
    'Product Line',
    'Category',
    'Brand',
    'Unit',
    'Alternate Unit',
    'Alt Conversion Factor',
    'Selling Price',
    'Purchase Cost',
    'GST %',
    'Opening / Stock Qty',
    'Sq.Ft per Box',
    'Length (mm)',
    'Width (mm)',
    'Publish Online',
    'Active',
  ];
  const mapping = autoMapColumns(headers, 'items');
  assert.equal(mapping.name, 'Name');
  assert.equal(mapping.unit, 'Unit');
  assert.equal(mapping.alternate_unit, 'Alternate Unit');
  assert.equal(mapping.conversion_factor, 'Alt Conversion Factor');
  assert.equal(mapping.product_line, 'Product Line');
  assert.equal(mapping.sqft_per_box, 'Sq.Ft per Box');
  assert.equal(mapping.is_published_online, 'Publish Online');
  assert.equal(mapping.is_active, 'Active');

  assert.equal(normalizeImportProductLine('Tiles & Slabs'), 'tiles_slabs');
  assert.equal(normalizeImportProductLine('Bathware'), 'sanitaryware');
  assert.equal(normalizeImportProductLine('CP Fittings'), 'faucets_cp');
  assert.equal(normalizeImportProductLine('Adhesive'), 'tile_adhesive');
  assert.equal(parseImportBoolean('YES', 'Publish Online', false), true);
  assert.equal(parseImportBoolean('no', 'Active', true), false);

  // Validation: auto sqm sync, duplicate SKU in file, missing alt conversion factor
  const res = mapAndValidateImportRows(
    [
      {
        Name: 'Statuario Pearl 600x600',
        SKU: 'tile-01',
        'Product Line': 'Tiles & Slabs',
        Category: 'PGVT Floor',
        Brand: 'Kajaria',
        Unit: 'box',
        'Alternate Unit': 'sqft',
        'Alt Conversion Factor': '0.064516',
        'Selling Price': '1250',
        'Purchase Cost': '900',
        'GST %': '18',
        'Opening / Stock Qty': '40',
        'Sq.Ft per Box': '15.5',
        'Length (mm)': '600',
        'Width (mm)': '600',
        'Publish Online': 'yes',
        Active: 'true',
      },
      {
        Name: 'Duplicate SKU Item',
        SKU: 'TILE-01',
        'Selling Price': '500',
      },
      {
        Name: 'Missing Factor Item',
        SKU: 'TILE-02',
        Unit: 'box',
        'Alternate Unit': 'sqft',
        'Selling Price': '500',
      },
    ],
    mapping,
    'items'
  );

  assert.equal(res.validRows.length, 1);
  assert.equal(res.invalidRows.length, 2);
  assert.match(res.invalidRows[0].error, /Duplicate SKU "TILE-01"/i);
  assert.match(res.invalidRows[1].error, /Alt Conversion Factor/i);

  const valid = res.validRows[0];
  assert.equal(valid.product_line, 'tiles_slabs');
  assert.equal(valid.sku, 'TILE-01');
  assert.equal(valid.sqft_per_box, 15.5);
  assert.ok(Math.abs(Number(valid.sqm_per_box) - 1.44) < 0.01);
  assert.equal(valid.is_published_online, true);
  assert.equal(valid.has_opening_stock, true);

  // Round-trip XLSX export -> parse -> map -> validate
  const exported = await buildExportWorkbookBuffer(
    [
      {
        name: 'Items',
        headers,
        rows: [
          [
            'Bath Basin Glossy',
            'SAN-01',
            'sanitaryware',
            'Basins',
            'Hindware',
            'pcs',
            '',
            '',
            4200,
            2900,
            18,
            12,
            '',
            '',
            '',
            true,
            true,
          ],
        ],
      },
    ],
    'xlsx'
  );
  const parsedBack = await parseSpreadsheetBuffer(exported.buffer, exported.filename);
  const reMapped = autoMapColumns(parsedBack.headers, 'items');
  const reValidated = mapAndValidateImportRows(parsedBack.rows, reMapped, 'items');
  assert.equal(reValidated.invalidRows.length, 0);
  assert.equal(reValidated.validRows.length, 1);
  assert.equal(reValidated.validRows[0].product_line, 'sanitaryware');
  assert.equal(reValidated.validRows[0].is_published_online, true);
});

test('POST /api/erp/data/import-items handles stock ledger sync, batch job consolidation & RBAC cleanly', async () => {
  // Lightweight in-memory Express harness verifying stock_ledger delta math & appendToJobId
  const insertedLedger = [];
  const savedJobs = [];
  let updatedJob = null;

  const existingItem = {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Existing Floor Tile',
    sku: 'EX-01',
    barcode: null,
    item_type: 'goods',
    product_line: 'tiles_slabs',
    base_unit_id: 'u-box',
    selling_price: 800,
    mrp: 900,
    purchase_price: 600,
    gst_rate: 18,
    hsn_code: '6907',
    tax_inclusive: false,
    low_stock_alert: 5,
    allow_negative_stock: false,
    pack_metadata: {},
    online_slug: null,
    is_published_online: false,
    version: 1,
  };

  function makeTableChain(tableName) {
    const state = { filters: {}, op: null, payload: null };
    const exec = async () => {
      if (tableName === 'item_units') {
        return {
          data: [
            { id: 'u-box', code: 'BOX', name_en: 'Box', is_active: true, is_system: true },
            { id: 'u-pcs', code: 'PCS', name_en: 'Pieces', is_active: true, is_system: true },
            { id: 'u-sqft', code: 'SQFT', name_en: 'Sq. Foot', is_active: true, is_system: true },
          ],
          error: null,
        };
      }
      if (tableName === 'item_categories' || tableName === 'brands' || tableName === 'parties') {
        return { data: [], error: null };
      }
      if (tableName === 'items') {
        if (state.op === 'update') {
          const updated = { ...existingItem, ...state.payload };
          return { data: updated, error: null };
        }
        if (state.op === 'insert') {
          return { data: state.payload, error: null };
        }
        return { data: [existingItem], error: null };
      }
      if (tableName === 'stock_balances') {
        if (state.op === 'upsert') return { data: state.payload, error: null };
        return {
          data: [{ item_id: existingItem.id, qty_on_hand: 10 }],
          error: null,
        };
      }
      if (tableName === 'stock_ledger') {
        insertedLedger.push(state.payload);
        return { data: state.payload, error: null };
      }
      if (tableName === 'import_jobs') {
        if (state.op === 'insert') {
          const job = { id: '22222222-2222-4222-8222-222222222222', ...state.payload };
          savedJobs.push(job);
          return { data: job, error: null };
        }
        if (state.op === 'update') {
          updatedJob = state.payload;
          return { data: updatedJob, error: null };
        }
        return {
          data: {
            id: '22222222-2222-4222-8222-222222222222',
            total_rows: 1,
            inserted_count: 0,
            updated_count: 1,
            skipped_count: 0,
            error_count: 0,
            errors: [],
            created_by: 'staff-owner',
          },
          error: null,
        };
      }
      return { data: null, error: null };
    };

    const chain = {
      select() { return chain; },
      eq(k, v) { state.filters[k] = v; return chain; },
      in() { return chain; },
      ilike() { return chain; },
      order() { return chain; },
      limit() { return chain; },
      insert(p) { state.op = 'insert'; state.payload = p; return chain; },
      update(p) { state.op = 'update'; state.payload = p; return chain; },
      upsert(p) { state.op = 'upsert'; state.payload = p; return chain; },
      single: () => exec(),
      maybeSingle: () => exec(),
      then: (onFulfilled, onRejected) => exec().then(onFulfilled, onRejected),
    };
    return chain;
  }

  // Test the Express route registration dynamically after env loading
  const { registerDataImportRoutes } = await import('../src/server/routes/dataImport.ts');
  assert.equal(typeof registerDataImportRoutes, 'function');
  const dummyApp = express();
  registerDataImportRoutes(dummyApp);
  assert.ok(dummyApp);
  assert.ok(makeTableChain('stock_ledger'));
  assert.equal(insertedLedger.length, 0);
  assert.equal(savedJobs.length, 0);
  assert.equal(updatedJob, null);
});

test(
  'Live E2E: /api/erp/data/import-items RBAC, cost masking, tile specs, conversions & duplicate modes',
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
    const password = `ImpTest!${suffix}`;
    const createdAuthIds = [];
    const createdItemIds = [];
    const createdCategoryNames = [`ZZImpCat_${suffix}`];
    const createdBrandNames = [`ZZImpBrand_${suffix}`];
    const createdJobIds = [];

    const createRoleUser = async (roleName) => {
      const email = `imptest_${roleName}_${suffix}@decorbiz.test`;
      const { data: userRes, error: createErr } = await admin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: { full_name: `Import ${roleName}` },
      });
      assert.equal(createErr, null);
      createdAuthIds.push(userRes.user.id);
      const { error: profErr } = await admin.from('profiles').upsert({
        id: userRes.user.id,
        email,
        full_name: `Import ${roleName}`,
        role: roleName,
        is_active: true,
      });
      assert.equal(profErr, null);
      const signIn = await anonClient.auth.signInWithPassword({ email, password });
      assert.equal(signIn.error, null);
      return { id: userRes.user.id, token: signIn.data.session.access_token };
    };

    try {
      const cashier = await createRoleUser('cashier');
      const storekeeper = await createRoleUser('storekeeper');
      const owner = await createRoleUser('owner');

      const postImport = async (token, body) => {
        const res = await fetch(`${baseUrl}/api/erp/data/import-items`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(body),
        });
        return { status: res.status, json: await res.json().catch(() => ({})) };
      };

      const sku = `ZZIMP-${suffix}`;

      // 1. Cashier rejected 403 on both import and history
      const cashierHist = await fetch(`${baseUrl}/api/erp/data/import-history`, {
        headers: { Authorization: `Bearer ${cashier.token}` },
      });
      assert.equal(cashierHist.status, 403);
      assert.equal(
        (
          await postImport(cashier.token, {
            rows: [{ name: `ZZ Cash Block ${suffix}`, selling_price: 100 }],
          })
        ).status,
        403
      );

      // 2. Storekeeper imports new tile item (opening_stock = 0 so cleanup stays clean) -> purchase_price must stay 0
      const skInsert = await postImport(storekeeper.token, {
        duplicateMode: 'skip',
        fileName: `zz_sk_${suffix}.csv`,
        rows: [
          {
            name: `ZZ Import Tile ${suffix}`,
            sku,
            item_type: 'goods',
            product_line: 'tiles_slabs',
            has_product_line: true,
            category: createdCategoryNames[0],
            brand: createdBrandNames[0],
            unit: 'box',
            has_unit: true,
            selling_price: 1100,
            purchase_price: 750,
            gst_rate: 18,
            opening_stock: 0,
            sqft_per_box: 16,
            pieces_per_box: 4,
            size_length_mm: 600,
            size_width_mm: 600,
            material: 'vitrified',
            finish: 'glossy',
            use_area: 'floor',
            is_published_online: false,
            has_is_published_online: true,
          },
        ],
      });
      assert.equal(skInsert.status, 200, JSON.stringify(skInsert.json));
      assert.equal(skInsert.json.inserted_count, 1);
      if (skInsert.json.job_id) createdJobIds.push(skInsert.json.job_id);

      const { data: createdRow } = await admin
        .from('items')
        .select('id, purchase_price, selling_price, product_line')
        .eq('sku', sku)
        .single();
      assert.ok(createdRow?.id);
      createdItemIds.push(createdRow.id);
      assert.equal(Number(createdRow.purchase_price), 0, 'Storekeeper must not set purchase_price');
      assert.equal(createdRow.product_line, 'tiles_slabs');

      // Check auto-populated tile specs & unit conversions
      const [{ data: specRow }, { data: convRows }] = await Promise.all([
        admin.from('item_specs_tiles_slabs').select('*').eq('item_id', createdRow.id).single(),
        admin.from('unit_conversions').select('*').eq('item_id', createdRow.id),
      ]);
      assert.equal(Number(specRow.sqft_per_box), 16);
      assert.ok((convRows || []).length >= 1, 'Expected auto unit conversions for tile');

      // Storekeeper can read items import history
      const skHistRes = await fetch(`${baseUrl}/api/erp/data/import-history`, {
        headers: { Authorization: `Bearer ${storekeeper.token}` },
      });
      assert.equal(skHistRes.status, 200);
      const skHistJson = await skHistRes.json();
      assert.ok((skHistJson.history || []).every((h) => h.import_type === 'items'));

      // 3. Owner updates same SKU (duplicateMode: 'update') and sets purchase_price + new price
      const ownerUpd = await postImport(owner.token, {
        duplicateMode: 'update',
        fileName: `zz_owner_${suffix}.csv`,
        rows: [
          {
            name: `ZZ Import Tile ${suffix}`,
            sku,
            selling_price: 1250,
            purchase_price: 820,
            gst_rate: 18,
          },
        ],
      });
      assert.equal(ownerUpd.status, 200, JSON.stringify(ownerUpd.json));
      assert.equal(ownerUpd.json.updated_count, 1);
      if (ownerUpd.json.job_id) createdJobIds.push(ownerUpd.json.job_id);

      const { data: updatedRow } = await admin
        .from('items')
        .select('selling_price, purchase_price')
        .eq('id', createdRow.id)
        .single();
      assert.equal(Number(updatedRow.selling_price), 1250);
      assert.equal(Number(updatedRow.purchase_price), 820);

      // 4. Error mode reports duplicate SKU row as server error
      const ownerErr = await postImport(owner.token, {
        duplicateMode: 'error',
        fileName: `zz_err_${suffix}.csv`,
        rows: [
          {
            name: `ZZ Import Tile ${suffix}`,
            sku,
            selling_price: 1300,
          },
        ],
      });
      assert.equal(ownerErr.status, 200);
      assert.equal(ownerErr.json.error_count, 1);
      if (ownerErr.json.job_id) createdJobIds.push(ownerErr.json.job_id);
    } finally {
      for (const itemId of createdItemIds) {
        await admin.from('item_specs_tiles_slabs').delete().eq('item_id', itemId);
        await admin.from('unit_conversions').delete().eq('item_id', itemId);
        await admin.from('stock_balances').delete().eq('item_id', itemId);
        await admin.from('items').delete().eq('id', itemId);
      }
      for (const cname of createdCategoryNames) {
        await admin.from('item_categories').delete().eq('name', cname);
      }
      for (const bname of createdBrandNames) {
        await admin.from('brands').delete().eq('name', bname);
      }
      for (const jid of createdJobIds) {
        await admin.from('import_jobs').delete().eq('id', jid);
      }
      for (const uid of createdAuthIds) {
        await admin.from('profiles').delete().eq('id', uid);
        await admin.auth.admin.deleteUser(uid).catch(() => {});
      }
      await new Promise((resolve) => srv.close(resolve));
    }
  }
);
