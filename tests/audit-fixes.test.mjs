import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { buildSignedBackupBlob, verifyBackupEnvelope } from '../src/core/backup.ts';
import { escapeCsvCell } from '../src/core/format.ts';
import { buildErrorCsvText, buildExportWorkbookBuffer, parseSpreadsheetBuffer } from '../src/core/spreadsheet.ts';
import { resolveSafeStorePath } from '../src/core/storeCatalog.ts';
import { isSupabaseConfigured, supabase } from '../src/core/supabase.ts';
import { IndiaGstTaxEngine } from '../src/core/taxEngine.ts';
import { evaluateIpAccess, isErpRequestPath } from '../src/server/ipAllowlist.ts';

function walkDir(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkDir(full));
    } else {
      out.push(full);
    }
  }
  return out;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

test('Audit Fix: verifyBackupEnvelope accepts p5-v1, p6-v1, and p7-v1 and rejects invalid schemas or tampered data', async () => {
  for (const version of ['p5-v1', 'p6-v1', 'p7-v1']) {
    const blob = await buildSignedBackupBlob({
      app: 'DecorBiz',
      schema_version: version,
      exported_at: new Date().toISOString(),
      record_counts: { parties: 1 },
      data: {
        business: { id: 'biz-1', name: 'Test Store' },
        parties: [{ id: 'p-1', name: 'Cash' }],
      },
    });
    const verified = await verifyBackupEnvelope(blob.jsonText);
    assert.equal(verified.checksumVerified, true);
    assert.equal(verified.envelope.schema_version, version);
  }

  const badVersionBlob = await buildSignedBackupBlob({
    app: 'DecorBiz',
    schema_version: 'p99-v1',
    exported_at: new Date().toISOString(),
    record_counts: {},
    data: { business: { id: 'biz-1' } },
  });
  await assert.rejects(
    () => verifyBackupEnvelope(badVersionBlob.jsonText),
    /Unsupported backup schema version/
  );

  const p7Blob = await buildSignedBackupBlob({
    app: 'DecorBiz',
    schema_version: 'p7-v1',
    exported_at: new Date().toISOString(),
    record_counts: {},
    data: { business: { id: 'biz-1', name: 'Original' } },
  });
  const tampered = p7Blob.jsonText.replace('Original', 'Tampered');
  await assert.rejects(
    () => verifyBackupEnvelope(tampered),
    /checksum mismatch/i
  );
});

test('Audit Fix: escapeCsvCell and spreadsheet CSV exporters neutralize formula injection payloads', async () => {
  assert.equal(escapeCsvCell('=CMD|"/C calc"!A0'), '"\'=CMD|""/C calc""!A0"');
  assert.equal(escapeCsvCell('+SUM(A1:A2)'), "'+SUM(A1:A2)");
  assert.equal(escapeCsvCell('-1+1'), "'-1+1");
  assert.equal(escapeCsvCell('@SUM(1,2)'), '"\'@SUM(1,2)"');
  assert.equal(escapeCsvCell('Normal Item'), 'Normal Item');

  const csvExport = await buildExportWorkbookBuffer(
    [
      {
        name: 'Parties',
        headers: ['Name', 'Balance'],
        rows: [
          ['=HYPERLINK("http://evil.example","Click")', 100],
          ['+2+3', 50],
        ],
      },
    ],
    'csv'
  );
  const csvStr = new TextDecoder('utf-8', { ignoreBOM: true }).decode(csvExport.buffer);
  assert.ok(csvStr.startsWith('\uFEFF'), 'CSV export includes UTF-8 BOM');
  assert.ok(csvStr.includes("'=HYPERLINK"), 'CSV export neutralizes leading =');
  assert.ok(csvStr.includes("'+2+3"), 'CSV export neutralizes leading +');

  const errCsv = buildErrorCsvText([
    { row: 2, name: '@EvilParty', error: '=1+1' },
  ]);
  assert.ok(errCsv.includes("'@EvilParty"));
  assert.ok(errCsv.includes("'=1+1"));

  // XLSX keeps raw string values (no spurious quote prefix in workbook sheet objects)
  const xlsxExport = await buildExportWorkbookBuffer(
    [{ name: 'Sheet1', headers: ['Col'], rows: [['+91 9876543210']] }],
    'xlsx'
  );
  const parsed = await parseSpreadsheetBuffer(xlsxExport.buffer, 'export.xlsx');
  assert.equal(parsed.rows[0].Col, '+91 9876543210');
});

test('Audit Fix: IndiaGstTaxEngine uses decimal-safe roundHalfUp without 1.005 IEEE-754 drift', () => {
  const engine = new IndiaGstTaxEngine();
  const res = engine.computeLineTax({
    itemName: 'Precision Item',
    hsnCode: '1001',
    qty: 1,
    unitPrice: 1.005,
    discountPct: 0,
    gstRate: 0,
    taxInclusive: false,
    isInterstate: false,
    gstRegistered: true,
  });
  assert.equal(res.grossAmount, 1.01);
  assert.equal(res.lineTotal, 1.01);
});

test('Audit Fix: src/core/supabase.ts imports safely in Node without import.meta.env crash', () => {
  assert.equal(typeof isSupabaseConfigured, 'boolean');
  assert.ok(supabase && typeof supabase.from === 'function');
});

test('Audit Fix: all .rpc() and .from() calls in src/ and server.ts exist in SQL migrations', () => {
  const sqlFiles = walkDir(path.resolve(process.cwd(), 'supabase/migrations')).filter((f) =>
    f.endsWith('.sql')
  );
  const sqlFns = new Set();
  const sqlRelations = new Set();

  for (const file of sqlFiles) {
    const sql = fs.readFileSync(file, 'utf8');
    for (const m of sql.matchAll(/CREATE OR REPLACE FUNCTION public\.([a-zA-Z0-9_]+)/g)) {
      sqlFns.add(m[1]);
    }
    for (const m of sql.matchAll(/CREATE TABLE(?: IF NOT EXISTS)? public\.([a-zA-Z0-9_]+)/g)) {
      sqlRelations.add(m[1]);
    }
    for (const m of sql.matchAll(/CREATE(?: OR REPLACE)? VIEW public\.([a-zA-Z0-9_]+)/g)) {
      sqlRelations.add(m[1]);
    }
  }

  const codeFiles = [
    ...walkDir(path.resolve(process.cwd(), 'src')),
    path.resolve(process.cwd(), 'server.ts'),
  ].filter((f) => /\.(ts|tsx)$/.test(f));

  const missingRpcs = [];
  const missingRelations = [];

  for (const file of codeFiles) {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, idx) => {
      for (const m of line.matchAll(/\.rpc\(\s*'([a-zA-Z0-9_]+)'/g)) {
        if (!sqlFns.has(m[1])) {
          missingRpcs.push(`${path.relative(process.cwd(), file)}:${idx + 1} -> ${m[1]}`);
        }
      }
      for (const m of line.matchAll(/\.from\(\s*'([a-zA-Z0-9_]+)'/g)) {
        if (!sqlRelations.has(m[1])) {
          missingRelations.push(`${path.relative(process.cwd(), file)}:${idx + 1} -> ${m[1]}`);
        }
      }
    });
  }

  assert.deepEqual(missingRpcs, []);
  assert.deepEqual(missingRelations, []);
});

test('Audit Fix: node server.ts boots in production mode and serves /api/health cleanly', async () => {
  const port = await getFreePort();
  const child = spawn(process.execPath, ['server.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString();
  });

  try {
    const deadline = Date.now() + 8000;
    let health = null;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`server.ts exited prematurely (${child.exitCode}): ${stderr}`);
      }
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/health`);
        if (res.ok) {
          health = await res.json();
          break;
        }
      } catch {
        // retry until listening
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    assert.ok(health, `Expected /api/health response within 8s. stderr=${stderr}`);
    assert.equal(typeof health.ok, 'boolean');
    assert.equal('supabaseConfigured' in health, true);
  } finally {
    child.kill('SIGTERM');
    await new Promise((r) => {
      child.once('exit', r);
      setTimeout(r, 1000);
    });
  }
});

test('Audit Fix: resolveSafeStorePath neutralizes external/ERP/protocol URLs while allowing safe store routes', () => {
  assert.equal(resolveSafeStorePath('/catalogue?line=tiles_slabs'), '/catalogue?line=tiles_slabs');
  assert.equal(resolveSafeStorePath('/product/statuario-marble'), '/product/statuario-marble');
  assert.equal(resolveSafeStorePath('https://evil.example/phish'), '/catalogue');
  assert.equal(resolveSafeStorePath('//evil.example/redirect'), '/catalogue');
  assert.equal(resolveSafeStorePath('javascript:alert(1)'), '/catalogue');
  assert.equal(resolveSafeStorePath('/ERP/settings'), '/catalogue');
  assert.equal(resolveSafeStorePath('/api/admin/users'), '/catalogue');
});

test('Audit Fix: isErpRequestPath, evaluateIpAccess, STORAGE_BUCKET, Drive callback escaping & TOTP fail-closed guards hold', () => {
  assert.equal(isErpRequestPath('/api/admin/users'), true);
  assert.equal(isErpRequestPath('/api/integrations/google-drive/callback'), false);
  assert.equal(isErpRequestPath('/api/store/catalogue'), false);

  const blocked = evaluateIpAccess({
    path: '/api/erp/admin/users',
    clientIp: '203.0.113.9',
    allowedIps: ['198.51.100.10'],
    breakGlassTokenEnv: 'secret-token-123',
  });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.reason, 'blocked');

  const recovered = evaluateIpAccess({
    path: '/api/erp/admin/users',
    clientIp: '203.0.113.9',
    allowedIps: ['198.51.100.10'],
    breakGlassTokenEnv: 'secret-token-123',
    breakGlassTokenHeader: 'secret-token-123',
  });
  assert.equal(recovered.allowed, true);
  assert.equal(recovered.reason, 'break_glass_token');

  const configSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/server/config.ts'), 'utf8');
  assert.match(configSrc, /SUPABASE_STORAGE_BUCKET/);

  const allowlistSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/server/ipAllowlist.ts'), 'utf8');
  assert.match(allowlistSrc, /if \(bizErr\)/);
  assert.match(allowlistSrc, /res\.status\(503\)/);

  const middlewareSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/server/middleware.ts'), 'utf8');
  assert.match(middlewareSrc, /replace\(\/\\\/\+\$\/,\s*''\)/);
  assert.match(middlewareSrc, /if \(totpErr\)/);

  const driveSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/server/routes/googleDrive.ts'), 'utf8');
  assert.match(driveSrc, /serializeForInlineScript/);
  assert.match(driveSrc, /verifyMagicBytes\(buf,\s*mimeType\)/);
  assert.match(driveSrc, /sanitizeStorageRelativePath/);

  const appProviderSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/app/AppProvider.tsx'), 'utf8');
  assert.match(appProviderSrc, /setTotpCheckError/);
  assert.match(appProviderSrc, /setIpBlockedError/);
});

test('Audit Fix: 0021/0025 SQL migrations restore khata_totals_summary and grant authenticated SELECT on item_lot_balances, plus UI fallbacks hold', () => {
  const m0021 = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/0021_decorbiz_step2_variants_lots.sql'),
    'utf8'
  );
  assert.match(m0021, /GRANT SELECT ON public\.item_lot_balances TO authenticated/);
  assert.match(m0021, /REVOKE ALL ON public\.item_lot_balances FROM anon/);

  const m0025 = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/0025_decorbiz_fix_views_and_grants.sql'),
    'utf8'
  );
  assert.match(m0025, /CREATE OR REPLACE VIEW public\.khata_totals_summary/);
  assert.match(m0025, /GRANT SELECT ON public\.khata_totals_summary TO authenticated/);
  assert.match(m0025, /GRANT SELECT ON public\.item_lot_balances TO authenticated/);
  assert.match(m0025, /GRANT SELECT ON public\.item_variants_view TO authenticated/);
  assert.match(m0025, /GRANT SELECT ON public\.party_balances TO authenticated/);
  assert.match(m0025, /NOTIFY pgrst,\s*'reload schema'/);

  const partiesSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/modules/parties/PartiesScreen.tsx'),
    'utf8'
  );
  assert.doesNotMatch(partiesSrc, /if \(sumRes\.error\) throw sumRes\.error/);

  const paymentsSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/modules/payments/PaymentsScreen.tsx'),
    'utf8'
  );
  assert.doesNotMatch(paymentsSrc, /if \(sumRes\.error\) throw sumRes\.error/);

  const itemDetailSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/modules/items/ItemDetailView.tsx'),
    'utf8'
  );
  assert.doesNotMatch(itemDetailSrc, /if \(lotRes\.error\) throw lotRes\.error/);

  const newBillSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/modules/bills/NewBillScreen.tsx'),
    'utf8'
  );
  assert.doesNotMatch(newBillSrc, /if \(lotRes\.error\) throw lotRes\.error/);
});

test('Audit Fix: 0016 and 0026 reset_workspace_data and restore_workspace_backup include WHERE clauses on every DELETE statement', () => {
  const m0016 = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/0016_decorbiz_step1_pack_cleanup.sql'),
    'utf8'
  );
  const m0026 = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/0026_decorbiz_fix_reset_and_restore.sql'),
    'utf8'
  );

  for (const [name, sql] of [
    ['0016', m0016],
    ['0026', m0026],
  ]) {
    const bareDeletes = sql
      .split('\n')
      .filter((line) => /\bDELETE\s+FROM\s+public\./i.test(line) && !/\bWHERE\b/i.test(line));
    assert.deepEqual(
      bareDeletes,
      [],
      `${name} contains bare DELETE FROM without WHERE: ${bareDeletes.join(' | ')}`
    );
  }

  assert.match(m0026, /CREATE OR REPLACE FUNCTION public\.reset_workspace_data/);
  assert.match(m0026, /CREATE OR REPLACE FUNCTION public\.restore_workspace_backup/);
  assert.match(m0026, /store_order_lines/);
  assert.match(m0026, /breakage_returns/);
  assert.match(m0026, /sample_issues/);
});

test('Audit Fix: evaluateIpAccess enforces exact RFC1918/CGNAT ranges, CIDR matching, and blocks customer Bearer bypass', () => {
  const allowlist = ['203.0.113.0/24'];

  // Public IPs that start with 172.2 / 172.3 / 100. outside RFC1918/CGNAT MUST be blocked
  for (const publicIp of ['172.200.1.1', '172.32.0.1', '172.15.255.254', '100.63.255.254', '100.128.0.1', '203.0.114.42']) {
    const res = evaluateIpAccess({
      path: '/api/erp/items',
      clientIp: publicIp,
      allowedIps: allowlist,
    });
    assert.equal(res.allowed, false, `Public IP ${publicIp} must be blocked when allowlist is set`);
    assert.equal(res.reason, 'blocked');
  }

  // Genuine RFC1918 / CGNAT / IPv4-mapped loopback IPs MUST be recognized
  for (const privIp of ['172.16.5.4', '172.31.255.254', '100.64.0.1', '100.127.255.254', '::ffff:192.168.1.10']) {
    const res = evaluateIpAccess({
      path: '/api/erp/items',
      clientIp: privIp,
      allowedIps: allowlist,
    });
    assert.equal(res.allowed, true, `Private/CGNAT IP ${privIp} should be permitted`);
    assert.equal(res.reason, 'loopback');
  }

  // CIDR match works for allowlisted subnet
  const cidrMatch = evaluateIpAccess({
    path: '/api/erp/items',
    clientIp: '::ffff:203.0.113.42',
    allowedIps: allowlist,
  });
  assert.equal(cidrMatch.allowed, true);
  assert.equal(cidrMatch.reason, 'allowlist_match');

  const allowlistSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/server/ipAllowlist.ts'), 'utf8');
  assert.match(allowlistSrc, /isCustomerToken/);
});

test('Audit Fix: 0034 SQL, quotation route/UI, AI suggest-item upload check, messaging, StorefrontApp, and 401 token refresh hold', () => {
  const m0034 = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/0034_quotation_security_and_restore_fixes.sql'),
    'utf8'
  );
  assert.match(m0034, /ADD COLUMN IF NOT EXISTS admin_notes text/);
  assert.match(m0034, /REVOKE ALL ON public\.store_quotation_requests FROM PUBLIC, anon/);
  assert.match(m0034, /INSERT INTO public\.item_categories \([^)]*product_line/);
  assert.match(m0034, /INSERT INTO public\.brands \([^)]*product_line/);
  assert.match(m0034, /r\.customer_id IS NOT NULL\s+AND EXISTS/);
  for (const tbl of [
    'breakage_returns',
    'sample_issues',
    'contractor_rate_cards',
    'commission_entries',
    'supplier_price_lists',
    'erp_delivery_trips',
    'customer_wishlists',
    'product_reviews',
    'store_quotation_requests',
  ]) {
    assert.match(m0034, new RegExp(`INSERT INTO public\\.${tbl}`), `Expected restore block for ${tbl} in 0034`);
  }

  const storefrontSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/server/routes/storefront.ts'), 'utf8');
  const qtBlock = storefrontSrc.slice(storefrontSrc.indexOf("app.post('/api/store/quotations'"));
  assert.match(qtBlock, /from\('published_store_items_view'\)/);
  assert.match(qtBlock, /computeTileOrderQty/);
  assert.doesNotMatch(qtBlock, /item_catalog_view/);

  const aiSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/server/routes/ai.ts'), 'utf8');
  const suggestIdx = aiSrc.indexOf("'/api/ai/suggest-item'");
  const suggestSlice = aiSrc.slice(suggestIdx, suggestIdx + 1800);
  assert.match(suggestSlice, /verifyMagicBytes\(fileBuffer, mimeType\)/);

  const msgSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/server/routes/messaging.ts'), 'utf8');
  assert.match(msgSrc, /Enter a valid recipient email address/);
  assert.match(msgSrc, /Enter a valid recipient phone number/);

  const sfAppSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/StorefrontApp.tsx'), 'utf8');
  assert.match(sfAppSrc, /tile_adhesive:\s*0/);
  assert.match(sfAppSrc, /other_general:\s*0/);

  const drawerSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/modules/storefront/StoreCheckoutDrawer.tsx'), 'utf8');
  assert.doesNotMatch(drawerSrc, /9999999999/);
  assert.match(drawerSrc, /qtPhone/);

  const erpFetchSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/core/erpFetch.ts'), 'utf8');
  assert.match(erpFetchSrc, /refreshSessionTokenOnce\(accessToken\)/);

  const appProvSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/app/AppProvider.tsx'), 'utf8');
  assert.match(appProvSrc, /curSession\.access_token !== failedToken/);
});
