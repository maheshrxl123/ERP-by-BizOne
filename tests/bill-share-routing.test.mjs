import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { buildBillShareUrl, extractBillShareTokenFromUrl } from '../src/core/billShare.ts';

test('Bill Share Routing: extractBillShareTokenFromUrl and buildBillShareUrl handle query and /share paths', () => {
  const token = 'abcDEF1234567890_xyz-987654';
  assert.equal(buildBillShareUrl('https://shop.example.com/', token), `https://shop.example.com/?share=${token}`);

  assert.equal(extractBillShareTokenFromUrl('/', `?share=${token}`), token);
  assert.equal(extractBillShareTokenFromUrl('/index.html', `?foo=1&share=${token}`), token);
  assert.equal(extractBillShareTokenFromUrl(`/share/${token}`, ''), token);
  assert.equal(extractBillShareTokenFromUrl(`/share/${token}/`, ''), token);
  assert.equal(extractBillShareTokenFromUrl('/ERP/', `?share=${token}`), token);
  assert.equal(extractBillShareTokenFromUrl(`/ERP/share/${token}`, ''), token);

  assert.equal(extractBillShareTokenFromUrl('/', ''), '');
  assert.equal(extractBillShareTokenFromUrl('/catalogue', '?line=tiles_slabs'), '');
  assert.equal(extractBillShareTokenFromUrl('/product/statuario-slab', ''), '');
});

test('Bill Share Routing: root main.tsx intercepts bill share links before StorefrontApp and isolates PublicBillShareView', () => {
  const mainSrc = fs.readFileSync(path.resolve('src/main.tsx'), 'utf8');
  assert.match(mainSrc, /extractBillShareTokenFromUrl/);
  assert.match(mainSrc, /PublicBillShareView/);
  assert.ok(
    mainSrc.indexOf('if (shareToken)') < mainSrc.indexOf('<StorefrontApp'),
    'src/main.tsx must render PublicBillShareView before falling through to StorefrontApp'
  );

  const shareViewSrc = fs.readFileSync(path.resolve('src/modules/bills/PublicBillShareView.tsx'), 'utf8');
  assert.doesNotMatch(shareViewSrc, /\/i18n\/(?:en|hi)\.json/);
  assert.doesNotMatch(shareViewSrc, /\/ERP/i);
  assert.match(shareViewSrc, /\/api\/share\/bill\//);
});

test('Bill Share Routing: server bypasses disabled storefront gate for share links while keeping / gated', async () => {
  process.env.DECORBIZ_NO_LISTEN = '1';
  const { isBillShareRequest, isStorefrontPageRequest } = await import('../server.ts');

  assert.equal(isBillShareRequest('/', { share: 'abcDEF1234567890_xyz-987654' }), true);
  assert.equal(isBillShareRequest('/share/abcDEF1234567890_xyz-987654', {}), true);
  assert.equal(isBillShareRequest('/', {}), false);
  assert.equal(isBillShareRequest('/catalogue', { line: 'tiles_slabs' }), false);

  assert.equal(isStorefrontPageRequest('/'), true);
  assert.equal(isStorefrontPageRequest('/catalogue'), true);

  const serverSrc = fs.readFileSync(path.resolve('server.ts'), 'utf8');
  assert.match(serverSrc, /if\s*\(isBillShareRequest\(req\.path/);
});
