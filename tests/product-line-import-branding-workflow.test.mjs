import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  getAllowedNextOrderStatuses,
  getOrderStatusLabel,
  getOrderTimelineSteps,
  getPrimaryNextOrderAction,
  isValidOrderTransition,
  matchesOrderPipelineFilter,
} from '../src/core/orderWorkflow.ts';
import { PRODUCT_LINES } from '../src/core/productLines.ts';
import {
  autoMapColumns,
  buildItemsExportSheet,
  buildTemplateWorkbookBuffer,
  getItemFieldSpecsForLine,
  getProductLineSheetName,
  mapAndValidateImportRows,
  parseSpreadsheetBuffer,
} from '../src/core/spreadsheet.ts';

test('Product-line-wise Items template, auto-mapping, validation, and export sheets', async () => {
  // 1. Mixed 'all' XLSX includes 'Items' plus per-product-line sheets
  const allTpl = await buildTemplateWorkbookBuffer('items', 'xlsx', 'all');
  const parsedAll = await parseSpreadsheetBuffer(allTpl.buffer, allTpl.filename);
  assert.equal(parsedAll.selectedSheet, 'Items');
  assert.equal(parsedAll.rows.length, 1);
  assert.ok(parsedAll.sheetNames.length >= 6);
  for (const line of PRODUCT_LINES) {
    const expectedSheet = getProductLineSheetName(line.key);
    assert.ok(
      parsedAll.sheetNames.includes(expectedSheet),
      `Expected sheet "${expectedSheet}" in multi-line template`
    );
  }

  // 2. Per-line template & defaultProductLine auto-assignment when product_line column is omitted
  for (const line of PRODUCT_LINES) {
    const lineTpl = await buildTemplateWorkbookBuffer('items', 'csv', line.key);
    assert.ok(lineTpl.filename.includes(line.key));
    const parsedLine = await parseSpreadsheetBuffer(lineTpl.buffer, lineTpl.filename);
    assert.equal(parsedLine.rows.length, 1);

    const specs = getItemFieldSpecsForLine(line.key);
    const mapping = autoMapColumns(parsedLine.headers, 'items', line.key);
    assert.ok(mapping.name);
    assert.ok(mapping.selling_price);
    assert.ok(
      specs.some((s) => !s.core),
      `Expected line-specific specs for ${line.key}`
    );

    // Strip product_line header from mapping to verify defaultProductLine applies cleanly
    const strippedMapping = { ...mapping };
    delete strippedMapping.product_line;
    const validated = mapAndValidateImportRows(parsedLine.rows, strippedMapping, 'items', {
      defaultProductLine: line.key,
    });
    assert.equal(validated.invalidRows.length, 0, JSON.stringify(validated.invalidRows));
    assert.equal(validated.validRows.length, 1);
    assert.equal(validated.validRows[0].product_line, line.key);
  }

  // 3. Export sheets filter & expose line-specific columns
  const sampleItems = [
    {
      id: 'item-1',
      name: 'Vitrified Tile 600x600',
      sku: 'TL-01',
      product_line: 'tiles_slabs',
      base_unit_code: 'BOX',
      selling_price: 850,
      purchase_price: 620,
      gst_rate: 18,
      qty_on_hand: 20,
      is_active: true,
      specs: { sqft_per_box: 15.5, size_length_mm: 600, size_width_mm: 600 },
    },
    {
      id: 'item-2',
      name: 'Wall Hung WC',
      sku: 'SN-01',
      product_line: 'sanitaryware',
      base_unit_code: 'PCS',
      selling_price: 9200,
      purchase_price: 6800,
      gst_rate: 18,
      qty_on_hand: 5,
      is_active: true,
      specs: { product_type: 'WC', mounting: 'wall-hung', trap_type: 'P' },
    },
  ];
  const convMap = new Map([['item-1', { code: 'SQFT', factor: 0.064516 }]]);
  const sanSheet = buildItemsExportSheet(sampleItems, convMap, {
    productLine: 'sanitaryware',
    canViewCost: false,
  });
  assert.equal(sanSheet.rows.length, 1);
  assert.ok(!sanSheet.headers.includes('purchase_price'));
  assert.ok(sanSheet.headers.includes('trap_type'));
  assert.ok(!sanSheet.headers.includes('sqft_per_box'));
});

test('Sequential e-commerce order workflow state machine & timeline', () => {
  // Delivery sequence: pending -> confirmed -> packing -> out_for_delivery -> delivered
  assert.deepEqual(getAllowedNextOrderStatuses('pending', 'delivery'), ['confirmed', 'cancelled']);
  assert.deepEqual(getAllowedNextOrderStatuses('confirmed', 'delivery'), ['packing', 'cancelled']);
  assert.deepEqual(getAllowedNextOrderStatuses('packing', 'delivery'), [
    'out_for_delivery',
    'cancelled',
  ]);
  assert.deepEqual(getAllowedNextOrderStatuses('out_for_delivery', 'delivery'), [
    'delivered',
    'cancelled',
  ]);
  assert.deepEqual(getAllowedNextOrderStatuses('delivered', 'delivery'), []);

  // Pickup sequence: pending -> confirmed -> packing -> ready_for_pickup -> picked_up
  assert.deepEqual(getAllowedNextOrderStatuses('packing', 'pickup'), [
    'ready_for_pickup',
    'cancelled',
  ]);
  assert.deepEqual(getAllowedNextOrderStatuses('ready_for_pickup', 'pickup'), [
    'picked_up',
    'cancelled',
  ]);
  assert.deepEqual(getAllowedNextOrderStatuses('picked_up', 'pickup'), []);

  // Out-of-sequence jumps must fail cleanly
  assert.equal(isValidOrderTransition('pending', 'delivered', 'delivery'), false);
  assert.equal(isValidOrderTransition('confirmed', 'out_for_delivery', 'delivery'), false);
  assert.equal(isValidOrderTransition('packing', 'ready_for_pickup', 'delivery'), false);
  assert.equal(isValidOrderTransition('delivered', 'cancelled', 'delivery'), false);
  assert.equal(isValidOrderTransition('pending', 'confirmed', 'delivery'), true);

  // Primary next action & pipeline filters
  assert.equal(getPrimaryNextOrderAction('pending', 'delivery')?.targetStatus, 'confirmed');
  assert.equal(getPrimaryNextOrderAction('confirmed', 'delivery')?.targetStatus, 'packing');
  assert.equal(getPrimaryNextOrderAction('packing', 'delivery')?.targetStatus, 'out_for_delivery');
  assert.equal(getPrimaryNextOrderAction('packing', 'pickup')?.targetStatus, 'ready_for_pickup');
  assert.equal(getPrimaryNextOrderAction('delivered', 'delivery'), null);

  assert.equal(matchesOrderPipelineFilter('out_for_delivery', 'dispatched'), true);
  assert.equal(matchesOrderPipelineFilter('ready_for_pickup', 'dispatched'), true);
  assert.equal(matchesOrderPipelineFilter('delivered', 'completed'), true);
  assert.equal(matchesOrderPipelineFilter('picked_up', 'completed'), true);
  assert.equal(getOrderStatusLabel('packing'), 'Packed');

  // Timeline stepper computation
  const tlPacking = getOrderTimelineSteps({
    status: 'packing',
    fulfillment_type: 'delivery',
    created_at: '2026-12-01T08:00:00Z',
    confirmed_at: '2026-12-01T08:10:00Z',
    packed_at: '2026-12-01T08:30:00Z',
  });
  assert.equal(tlPacking.isCancelled, false);
  assert.equal(tlPacking.steps[0].state, 'done');
  assert.equal(tlPacking.steps[1].state, 'done');
  assert.equal(tlPacking.steps[2].state, 'current');
  assert.equal(tlPacking.steps[3].label, 'Out for Delivery');
  assert.equal(tlPacking.steps[4].state, 'upcoming');

  const sql0035 = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/0035_sequential_order_workflow_and_demo_cleanup.sql'),
    'utf8'
  );
  assert.match(sql0035, /Invalid sequential order transition/);
  assert.match(sql0035, /DROP FUNCTION IF EXISTS public\.seed_pack_demo_data/);
});

test('Brand logo, favicon, PWA icons, and demo-free codebase checks', () => {
  const requiredIcons = [
    'public/logo.png',
    'public/favicon.png',
    'public/apple-touch-icon.png',
    'public/pwa-192x192.png',
    'public/pwa-512x512.png',
    'public/pwa-maskable-512x512.png',
  ];
  for (const rel of requiredIcons) {
    const abs = path.resolve(process.cwd(), rel);
    assert.ok(fs.existsSync(abs), `Missing brand/PWA asset ${rel}`);
    assert.ok(fs.statSync(abs).size > 500, `Asset ${rel} appears empty`);
  }

  const indexHtml = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
  const erpHtml = fs.readFileSync(path.resolve(process.cwd(), 'erp.html'), 'utf8');
  assert.match(indexHtml, /href="\/favicon\.png"/);
  assert.match(erpHtml, /href="\/ERP\/favicon\.png"/);

  const authSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/modules/auth/AuthScreens.tsx'), 'utf8');
  assert.doesNotMatch(authSrc, /demo.*staff|seed_pack_demo_data|@demo\./i);
  assert.match(authSrc, /logo\.png/);
});
