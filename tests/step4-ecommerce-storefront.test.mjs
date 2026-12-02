import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  computeStockPoolTransition,
  computeStoreOrderTotals,
  computeTileAdhesiveEstimate,
  computeTileOrderQty,
  filterStoreProducts,
  matchDeliveryZone,
  mergeStoreCartItems,
  normalizeStoreCustomization,
  parseStorePath,
  TILE_ROOM_PRESETS,
  updateStoreCartTileLine,
} from '../src/core/storeCatalog.ts';
import {
  computeRazorpaySignature,
  verifyRazorpaySignature,
} from '../src/server/storePayments.ts';

test('Step 4: Migration 0023 enforces customer isolation, unpublished item filtering & stock reservations', () => {
  const sql = fs.readFileSync(
    path.resolve('supabase/migrations/0023_decorbiz_step4_ecommerce.sql'),
    'utf8'
  );

  // Customer table separate from profiles with self-only RLS
  assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.customers/);
  assert.match(sql, /customer_id = public\.current_customer_id\(\)/);

  // Published view excludes unpublished / inactive items and excludes cost fields
  assert.match(sql, /CREATE OR REPLACE VIEW public\.published_store_items_view/);
  assert.match(sql, /i\.is_active = true\s+AND i\.is_published_online = true/);
  const viewStart = sql.indexOf('CREATE OR REPLACE VIEW public.published_store_items_view');
  const viewEnd = sql.indexOf('GRANT SELECT ON public.published_store_items_view');
  assert.ok(viewStart !== -1 && viewEnd > viewStart, 'published_store_items_view DDL bounds found');
  assert.doesNotMatch(
    sql.slice(viewStart, viewEnd),
    /purchase_price/
  );

  // Stock reservation column & transactional RPC exist
  assert.match(sql, /ADD COLUMN IF NOT EXISTS reserved_qty numeric\(15,3\)/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.store_transition_order_stock/);
});

test('Step 4: Storefront bundle & source never link or expose /ERP', () => {
  const storefrontFiles = [
    'src/StorefrontApp.tsx',
    'src/modules/storefront/storeTypes.ts',
    'src/modules/storefront/StoreHeroCarousel.tsx',
    'src/modules/storefront/StoreAuthModal.tsx',
    'src/modules/storefront/StoreProductDetail.tsx',
    'src/modules/storefront/StoreCheckoutDrawer.tsx',
    'src/modules/storefront/StoreAccountViews.tsx',
    'src/modules/storefront/StoreAiAssistant.tsx',
    'src/modules/storefront/StoreBrandsDirectoryView.tsx',
    'src/modules/storefront/StoreRoomCalculatorView.tsx',
    'src/modules/storefront/StoreOrderDetailView.tsx',
    'src/modules/storefront/StoreCompareView.tsx',
    'src/modules/storefront/StoreNotificationsDrawer.tsx',
  ];

  for (const rel of storefrontFiles) {
    const src = fs.readFileSync(path.resolve(rel), 'utf8');
    assert.doesNotMatch(src, /\/ERP/i, `${rel} must not contain links to /ERP`);
    assert.doesNotMatch(src, /item_catalog_view|issue_bill|save_item/, `${rel} must not use ERP RPCs`);
    assert.doesNotMatch(src, /window\.(open|alert|confirm)\s*\(/, `${rel} must not use window.open/alert/confirm`);
  }
});

test('Step 4: Unpublished item isolation & customer order isolation enforced in server routes', () => {
  const storefrontRoute = fs.readFileSync(path.resolve('src/server/routes/storefront.ts'), 'utf8');

  // Product detail & catalogue only read from published_store_items_view
  assert.match(storefrontRoute, /from\('published_store_items_view'\)/);
  // Media proxy verifies is_published_online = true before serving file bytes
  assert.match(storefrontRoute, /eq\('is_published_online',\s*true\)/);
  // Orders strictly filter by customer_id = req.customer.id
  assert.match(storefrontRoute, /eq\('customer_id',\s*req\.customer!\.id\)/);
});

test('Step 4: Stock pool lifecycle reserves on confirm, blocks oversell, releases on cancel, and deducts on dispatch', () => {
  // Start with 10 boxes on hand, 2 already reserved -> 8 available
  const confirmed = computeStockPoolTransition({
    qtyOnHand: 10,
    reservedQty: 2,
    orderBaseQty: 5,
    allowNegativeStock: false,
    currentStockState: 'none',
    targetStatus: 'confirmed',
  });
  assert.equal(confirmed.nextQtyOnHand, 10);
  assert.equal(confirmed.nextReservedQty, 7);
  assert.equal(confirmed.nextStockState, 'reserved');

  // Overselling available pool throws cleanly
  assert.throws(
    () =>
      computeStockPoolTransition({
        qtyOnHand: 10,
        reservedQty: 7,
        orderBaseQty: 4,
        allowNegativeStock: false,
        currentStockState: 'none',
        targetStatus: 'confirmed',
      }),
    /Insufficient available stock to reserve/
  );

  // Cancellation releases reservation without touching physical qty_on_hand
  const cancelled = computeStockPoolTransition({
    qtyOnHand: confirmed.nextQtyOnHand,
    reservedQty: confirmed.nextReservedQty,
    orderBaseQty: 5,
    allowNegativeStock: false,
    currentStockState: confirmed.nextStockState,
    targetStatus: 'cancelled',
  });
  assert.equal(cancelled.nextQtyOnHand, 10);
  assert.equal(cancelled.nextReservedQty, 2);
  assert.equal(cancelled.nextStockState, 'released');

  // Delivery deducts physical stock and releases that order's reservation
  const delivered = computeStockPoolTransition({
    qtyOnHand: confirmed.nextQtyOnHand,
    reservedQty: confirmed.nextReservedQty,
    orderBaseQty: 5,
    allowNegativeStock: false,
    currentStockState: confirmed.nextStockState,
    targetStatus: 'delivered',
  });
  assert.equal(delivered.nextQtyOnHand, 5);
  assert.equal(delivered.nextReservedQty, 2);
  assert.equal(delivered.nextStockState, 'deducted');
});

test('Step 4: Tile sq.ft <-> box converter, filter engine, delivery zone & coupon calculations', () => {
  // 100 sq.ft at 16 sq.ft/box + 10% wastage = 110 sq.ft -> ceil(110 / 16) = 7 boxes
  const calc = computeTileOrderQty({
    mode: 'sqft',
    inputQty: 100,
    sqftPerBox: 16,
    wastagePct: 10,
  });
  assert.equal(calc.orderedUnit, 'sqft');
  assert.equal(calc.baseQty, 7);
  assert.equal(calc.sqftCovered, 112);

  const zones = [
    {
      id: 'z-1',
      zone_name: 'City Zone A',
      pincodes: ['302001', '302002'],
      area_keywords: ['malviya nagar'],
      delivery_charge: 450,
      min_order_amount: 1000,
      estimated_days: 1,
      is_active: true,
      created_at: '',
      updated_at: '',
    },
  ];
  const matched = matchDeliveryZone(zones, { pincode: '302001' });
  assert.equal(matched?.id, 'z-1');

  const pricing = computeStoreOrderTotals({
    lines: [{ unitPrice: 1200, baseQty: 2 }], // Rs 2400 subtotal
    fulfillmentType: 'delivery',
    zone: matched,
    coupon: {
      id: 'c-1',
      code: 'SAVE10',
      description: '10% off',
      discount_type: 'pct',
      discount_value: 10,
      min_order_amount: 1000,
      max_discount: 200,
      valid_until: '2099-12-31',
      usage_limit: 100,
      used_count: 0,
      is_active: true,
      created_at: '',
      updated_at: '',
    },
  });
  assert.equal(pricing.subtotal, 2400);
  assert.equal(pricing.discountAmount, 200); // capped at 200
  assert.equal(pricing.deliveryCharge, 450);
  assert.equal(pricing.grandTotal, 2650);
  assert.deepEqual(pricing.errors, []);

  // Pickup waives delivery charge even without a matched zone
  const pickupPricing = computeStoreOrderTotals({
    lines: [{ unitPrice: 1200, baseQty: 2 }],
    fulfillmentType: 'pickup',
    zone: null,
    coupon: null,
  });
  assert.equal(pickupPricing.deliveryCharge, 0);
  assert.equal(pickupPricing.grandTotal, 2400);
  assert.deepEqual(pickupPricing.errors, []);

  // Filter test
  const sampleItems = [
    {
      id: 'i-1',
      name: 'Statuario Matte Slab',
      sku: 'TILE-1',
      item_type: 'goods',
      product_line: 'tiles_slabs',
      category_id: null,
      category_name: 'Floor Tiles',
      brand_id: null,
      brand_name: 'Kajaria',
      base_unit_code: 'BOX',
      base_unit_name_en: 'Box',
      selling_price: 1500,
      online_price: 1400,
      effective_price: 1400,
      mrp: 1800,
      gst_rate: 18,
      tax_inclusive: true,
      allow_negative_stock: false,
      primary_image_file_id: null,
      warranty_months: null,
      video_url: null,
      description: null,
      online_description: null,
      online_slug: 'statuario-matte',
      specs: { size_length_mm: 600, size_width_mm: 1200, finish: 'matte', shade: 'White' },
      qty_on_hand: 20,
      reserved_qty: 0,
      available_qty: 20,
      in_stock: true,
      image_file_ids: [],
      variants: [],
      created_at: '',
      updated_at: '',
    },
  ];
  assert.equal(
    filterStoreProducts(sampleItems, { finish: 'matte', shade: 'white', inStockOnly: true }).length,
    1
  );
  assert.equal(filterStoreProducts(sampleItems, { finish: 'glossy' }).length, 0);
});

test('Step 4: Razorpay server-side HMAC-SHA256 signature verification rejects tampered payloads & disabled toggle', () => {
  const orderId = 'order_Test123456';
  const paymentId = 'pay_Valid987654';
  const secret = 'rzp_test_super_secret_key';

  const validSig = computeRazorpaySignature(orderId, paymentId, secret);
  assert.equal(
    verifyRazorpaySignature({ orderId, paymentId, signature: validSig, keySecret: secret }),
    true
  );

  // Tampered payment ID fails
  assert.equal(
    verifyRazorpaySignature({
      orderId,
      paymentId: 'pay_Tampered000',
      signature: validSig,
      keySecret: secret,
    }),
    false
  );

  // Forged signature fails
  assert.equal(
    verifyRazorpaySignature({
      orderId,
      paymentId,
      signature: '0'.repeat(validSig.length),
      keySecret: secret,
    }),
    false
  );

  // Wrong secret fails
  assert.equal(
    verifyRazorpaySignature({
      orderId,
      paymentId,
      signature: validSig,
      keySecret: 'wrong_secret',
    }),
    false
  );

  // Empty inputs fail
  assert.equal(
    verifyRazorpaySignature({ orderId, paymentId, signature: '', keySecret: secret }),
    false
  );

  // Verify storefront route checks razorpayCfg.enabled & never trusts client paid state
  const storefrontRoute = fs.readFileSync(path.resolve('src/server/routes/storefront.ts'), 'utf8');
  assert.match(storefrontRoute, /verifyRazorpaySignature\(/);
  assert.match(storefrontRoute, /payment_status:\s*'failed'/);
  assert.match(storefrontRoute, /if\s*\(input\.paymentMethod === 'razorpay' && !razorpayCfg\.enabled\)/);
});

test('Step 4: Express app isolates /api/store/* and /api/erp/store-admin/* without unauthenticated access', async () => {
  process.env.DECORBIZ_NO_LISTEN = '1';
  const { app } = await import('../server.ts');

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // Store orders endpoint must reject unauthenticated callers
    const orderRes = await fetch(`${baseUrl}/api/store/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: [] }),
    });
    assert.ok(
      [401, 403, 503].includes(orderRes.status),
      `POST /api/store/orders must not allow unauthenticated order creation (got ${orderRes.status})`
    );

    // ERP Store Admin endpoint must reject unauthenticated callers
    const adminRes = await fetch(`${baseUrl}/api/erp/store-admin/overview`);
    assert.ok(
      [401, 403, 503].includes(adminRes.status),
      `GET /api/erp/store-admin/overview must reject unauthenticated access (got ${adminRes.status})`
    );

    // Public catalogue & config endpoints respond gracefully (never 500)
    const cfgRes = await fetch(`${baseUrl}/api/store/config`);
    assert.equal(cfgRes.status, 200);
    assert.match(cfgRes.headers.get('cache-control') || '', /max-age=/);
    const cfgEtag = cfgRes.headers.get('etag');
    assert.ok(cfgEtag, 'GET /api/store/config must include an ETag header');

    const cfgNotModified = await fetch(`${baseUrl}/api/store/config`, {
      headers: { 'If-None-Match': cfgEtag },
    });
    assert.equal(cfgNotModified.status, 304);

    const catRes = await fetch(`${baseUrl}/api/store/catalogue`);
    assert.ok([200, 403, 503].includes(catRes.status));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Step 4 Completion: Password reset recovery, strict email verification, safe video player, real SMTP relay & /api/erp/* hygiene', () => {
  const storeAppSrc = fs.readFileSync(path.resolve('src/StorefrontApp.tsx'), 'utf8');
  assert.match(storeAppSrc, /type.*recovery|recoveryToken/);
  assert.match(storeAppSrc, /document\.title\s*=/);

  const storeAuthSrc = fs.readFileSync(path.resolve('src/modules/storefront/StoreAuthModal.tsx'), 'utf8');
  assert.match(storeAuthSrc, /\/api\/store\/auth\/update-password/);

  const custAuthSrc = fs.readFileSync(path.resolve('src/server/customerAuth.ts'), 'utf8');
  assert.match(custAuthSrc, /EMAIL_NOT_VERIFIED/);

  const pdpSrc = fs.readFileSync(path.resolve('src/modules/storefront/StoreProductDetail.tsx'), 'utf8');
  assert.match(pdpSrc, /resolveSafeVideoPlayer/);
  assert.match(pdpSrc, /youtube-nocookie\.com\/embed/);

  const storefrontRoute = fs.readFileSync(path.resolve('src/server/routes/storefront.ts'), 'utf8');
  const storeAdminRoute = fs.readFileSync(path.resolve('src/server/routes/storeAdmin.ts'), 'utf8');
  assert.match(storefrontRoute, /sendSmtpOrWebhookEmail/);
  assert.match(storeAdminRoute, /sendSmtpOrWebhookEmail/);

  const storeAdminScreen = fs.readFileSync(path.resolve('src/modules/store/OnlineStoreAdminScreen.tsx'), 'utf8');
  assert.match(storeAdminScreen, /purpose="store_banner"/);
  assert.match(storeAdminScreen, /\/api\/erp\/store-admin\//);
  assert.doesNotMatch(storeAdminScreen, /['"]\/api\/store-admin\//);
});

test('Step 4 Hardening: CQ-01 asyncHandler, COM-02 coupon filtering, COM-04 atomic increment & PERF-05 pagination/caching', () => {
  const storefrontRoute = fs.readFileSync(path.resolve('src/server/routes/storefront.ts'), 'utf8');
  const storeAdminRoute = fs.readFileSync(path.resolve('src/server/routes/storeAdmin.ts'), 'utf8');
  const googleDriveRoute = fs.readFileSync(path.resolve('src/server/routes/googleDrive.ts'), 'utf8');

  // CQ-01: asyncHandler wrapper used across all three route modules with no raw async route callbacks
  for (const [name, src] of [
    ['storefront.ts', storefrontRoute],
    ['storeAdmin.ts', storeAdminRoute],
    ['googleDrive.ts', googleDriveRoute],
  ]) {
    assert.match(src, /function asyncHandler/, `${name} must define asyncHandler`);
    assert.doesNotMatch(
      src,
      /app\.(get|post|patch|put|delete)\([^;]*,\s*async\s*\(/,
      `${name} must wrap all async route handlers with asyncHandler`
    );
  }

  // COM-02: /api/store/config filters expired and exhausted coupons
  assert.match(storefrontRoute, /c\.valid_until && String\(c\.valid_until\) < todayStr/);
  assert.match(storefrontRoute, /Number\(c\.used_count \|\| 0\) >= Number\(c\.usage_limit\)/);

  // COM-04: verify-razorpay enforces atomic used_count < usage_limit increment
  const verifyIdx = storefrontRoute.indexOf('/api/store/orders/:id/verify-razorpay');
  assert.ok(verifyIdx !== -1);
  const verifySlice = storefrontRoute.slice(verifyIdx, verifyIdx + 4000);
  assert.match(verifySlice, /usageLimit === null \|\| currentCount < usageLimit/);
  assert.match(verifySlice, /\.eq\('used_count',\s*currentCount\)/);

  // PERF-05: catalogue supports optional limit/offset pagination & ETag/Cache-Control
  assert.match(storefrontRoute, /req\.query\.limit/);
  assert.match(storefrontRoute, /req\.query\.offset/);
  assert.match(storefrontRoute, /sendWithEtag/);
});

test('Step 4 Enhancements: Multi-banner Hero Carousel, Store Customisation, Category Filtering & Customer Profile Hub', () => {
  // Storefront customization normalization & category filter
  const defaults = normalizeStoreCustomization({});
  assert.equal(defaults.hero_autoplay, true);
  assert.equal(defaults.hero_interval_ms, 5000);
  assert.equal(defaults.custom_categories.length, 3);

  const customCatId = '11111111-1111-4111-8111-111111111111';
  const customFileId = '22222222-2222-4222-8222-222222222222';
  const normalized = normalizeStoreCustomization({
    hero_autoplay: false,
    hero_interval_ms: 8000,
    announcement_enabled: true,
    announcement_text: 'Free showroom delivery over Rs 5000',
    category_section_title: 'Signature Surfaces',
    custom_categories: [
      {
        id: 'card-1',
        title: 'Italian Slabs',
        subtitle: 'Bookmatched porcelain',
        product_line: 'tiles_slabs',
        category_id: customCatId,
        image_file_id: customFileId,
        sort_order: 0,
        is_active: true,
      },
    ],
    category_images: { [customCatId]: customFileId },
  });
  assert.equal(normalized.hero_autoplay, false);
  assert.equal(normalized.hero_interval_ms, 8000);
  assert.equal(normalized.announcement_enabled, true);
  assert.equal(normalized.category_section_title, 'Signature Surfaces');
  assert.equal(normalized.custom_categories.length, 1);
  assert.equal(normalized.custom_categories[0].category_id, customCatId);
  assert.equal(normalized.category_images[customCatId], customFileId);

  const catItems = [
    {
      id: 'i-cat-1',
      name: 'Slabs',
      sku: 'S1',
      item_type: 'goods',
      product_line: 'tiles_slabs',
      category_id: customCatId,
      category_name: 'Italian Slabs',
      brand_id: null,
      brand_name: null,
      base_unit_code: 'BOX',
      base_unit_name_en: 'Box',
      selling_price: 2500,
      online_price: null,
      effective_price: 2500,
      mrp: null,
      gst_rate: 18,
      tax_inclusive: true,
      allow_negative_stock: false,
      primary_image_file_id: null,
      warranty_months: null,
      video_url: null,
      description: null,
      online_description: null,
      online_slug: 'slabs',
      specs: null,
      qty_on_hand: 10,
      reserved_qty: 0,
      available_qty: 10,
      in_stock: true,
      image_file_ids: [],
      variants: [],
      created_at: '',
      updated_at: '',
    },
  ];
  assert.equal(filterStoreProducts(catItems, { categoryId: customCatId }).length, 1);
  assert.equal(
    filterStoreProducts(catItems, { categoryId: '33333333-3333-4333-8333-333333333333' }).length,
    0
  );

  // /profile routing works cleanly
  assert.deepEqual(parseStorePath('/profile'), { view: 'profile' });
  assert.deepEqual(parseStorePath('/orders'), { view: 'orders' });

  // Server routes cover customization, category CRUD, password change, razorpay retry & quotations
  const storefrontRoute = fs.readFileSync(path.resolve('src/server/routes/storefront.ts'), 'utf8');
  const storeAdminRoute = fs.readFileSync(path.resolve('src/server/routes/storeAdmin.ts'), 'utf8');
  const filesRoute = fs.readFileSync(path.resolve('src/server/routes/files.ts'), 'utf8');

  assert.match(storeAdminRoute, /app\.put\('\/api\/store-admin\/customization'/);
  assert.match(storeAdminRoute, /app\.post\('\/api\/store-admin\/categories'/);
  assert.match(storefrontRoute, /app\.post\('\/api\/store\/auth\/change-password'/);
  assert.match(storefrontRoute, /app\.post\('\/api\/store\/orders\/:id\/retry-razorpay'/);
  assert.match(storefrontRoute, /app\.get\('\/api\/store\/quotations'/);
  assert.match(storefrontRoute, /custom_categories/);
  assert.match(storefrontRoute, /category_images/);
  assert.match(filesRoute, /store_category/);

  // ERP admin screen uses /api/erp/store-admin/* for customization & categories
  const storeAdminScreen = fs.readFileSync(path.resolve('src/modules/store/OnlineStoreAdminScreen.tsx'), 'utf8');
  assert.match(storeAdminScreen, /\/api\/erp\/store-admin\/customization/);
  assert.match(storeAdminScreen, /\/api\/erp\/store-admin\/categories/);
  assert.doesNotMatch(storeAdminScreen, /['"]\/api\/store-admin\//);

  // Carousel & reconstructed customer hub assertions
  const carouselSrc = fs.readFileSync(path.resolve('src/modules/storefront/StoreHeroCarousel.tsx'), 'utf8');
  assert.match(carouselSrc, /aria-roledescription="carousel"/);
  assert.match(carouselSrc, /Previous hero banner/);
  assert.match(carouselSrc, /Next hero banner/);
  assert.match(carouselSrc, /onTouchStart/);

  const accountSrc = fs.readFileSync(path.resolve('src/modules/storefront/StoreAccountViews.tsx'), 'utf8');
  assert.match(accountSrc, /Confirm Cancel/);
  assert.doesNotMatch(accountSrc, /window\.confirm/);
  assert.match(accountSrc, /retry-razorpay/);
  assert.match(accountSrc, /change-password/);
  assert.match(accountSrc, /Saved Delivery Addresses/);
});

test('Step 4 Storefront Flows: Checkout sq.ft/wastage mode, AI cart key, Wishlist stock/CTA, Pagination & Verified Buyer Histogram', () => {
  // 1. Checkout quantity mode preservation + inline sq.ft & +10% wastage editing
  const tileItem = {
    id: 'tile-flow-1',
    name: 'Italian Carrara Porcelain Slab',
    sku: 'CAR-6012',
    item_type: 'goods',
    product_line: 'tiles_slabs',
    category_id: null,
    category_name: 'Floor Tiles',
    brand_id: null,
    brand_name: 'Kajaria',
    base_unit_code: 'BOX',
    base_unit_name_en: 'Box',
    selling_price: 1800,
    online_price: 1650,
    effective_price: 1650,
    mrp: 2000,
    gst_rate: 18,
    tax_inclusive: true,
    allow_negative_stock: false,
    primary_image_file_id: null,
    warranty_months: null,
    video_url: null,
    description: null,
    online_description: null,
    online_slug: 'italian-carrara-slab',
    specs: { sqft_per_box: 16 },
    qty_on_hand: 50,
    reserved_qty: 0,
    available_qty: 50,
    in_stock: true,
    image_file_ids: [],
    variants: [],
    created_at: '',
    updated_at: '',
  };

  let cart = mergeStoreCartItems([], {
    key: `${tileItem.id}:default`,
    item: tileItem,
    variantId: null,
    variantName: null,
    unitPrice: 1650,
    mode: 'sqft',
    qty: 100,
    baseQty: 7,
    wastagePct: 10,
    sqftCovered: 112,
  });

  // Merging another sqft add preserves sqft mode
  cart = mergeStoreCartItems(cart, {
    key: `${tileItem.id}:default`,
    item: tileItem,
    variantId: null,
    variantName: null,
    unitPrice: 1650,
    mode: 'sqft',
    qty: 50,
    baseQty: 4,
    wastagePct: 10,
    sqftCovered: 64,
  });
  assert.equal(cart[0].mode, 'sqft');
  assert.equal(cart[0].qty, 150);
  assert.equal(cart[0].wastagePct, 10);
  assert.equal(cart[0].baseQty, 11); // ceil((150 * 1.1) / 16) = 11

  // Inline editing room sq.ft and toggling wastage off keeps mode === 'sqft'
  cart = updateStoreCartTileLine(cart, cart[0].key, {
    mode: 'sqft',
    qty: 120,
    wastagePct: 0,
  });
  assert.equal(cart[0].mode, 'sqft');
  assert.equal(cart[0].qty, 120);
  assert.equal(cart[0].wastagePct, 0);
  assert.equal(cart[0].baseQty, 8); // ceil(120 / 16) = 8
  assert.equal(cart[0].sqftCovered, 128);

  // Toggling +10% wastage back on inline recalculates boxes cleanly
  cart = updateStoreCartTileLine(cart, cart[0].key, {
    mode: 'sqft',
    qty: 120,
    wastagePct: 10,
  });
  assert.equal(cart[0].mode, 'sqft');
  assert.equal(cart[0].wastagePct, 10);
  assert.equal(cart[0].baseQty, 9); // ceil(132 / 16) = 9
  assert.equal(cart[0].sqftCovered, 144);

  // Explicit mode switch to boxes works cleanly
  cart = updateStoreCartTileLine(cart, cart[0].key, {
    mode: 'boxes',
    qty: 9,
    wastagePct: 0,
  });
  assert.equal(cart[0].mode, 'boxes');
  assert.equal(cart[0].baseQty, 9);

  const drawerSrc = fs.readFileSync(path.resolve('src/modules/storefront/StoreCheckoutDrawer.tsx'), 'utf8');
  assert.match(drawerSrc, /\+10% wastage/);
  assert.match(drawerSrc, /Room Sq\.ft/);
  assert.match(drawerSrc, /onUpdateLine/);

  // 2. AI Assistant cart key consistency
  const aiSrc = fs.readFileSync(path.resolve('src/modules/storefront/StoreAiAssistant.tsx'), 'utf8');
  assert.match(aiSrc, /key:\s*`\$\{fullItem\.id\}:default`/);
  assert.doesNotMatch(aiSrc, /:default:base/);

  // 3. Wishlist stock status & empty-state Browse Catalogue CTA
  const accountSrc = fs.readFileSync(path.resolve('src/modules/storefront/StoreAccountViews.tsx'), 'utf8');
  assert.match(accountSrc, /Browse Catalogue/);
  assert.match(accountSrc, /Out of Stock — View Details/);
  assert.match(accountSrc, /item\.in_stock \? 'In Stock' : 'Out of Stock'/);

  // 4. Catalogue pagination controls & server batching
  const storefrontAppSrc = fs.readFileSync(path.resolve('src/StorefrontApp.tsx'), 'utf8');
  assert.match(storefrontAppSrc, /\/api\/store\/catalogue\?limit=/);
  assert.match(storefrontAppSrc, /Load More Products/);
  assert.match(storefrontAppSrc, /onBrowseCatalogue/);
  assert.match(storefrontAppSrc, /updateStoreCartTileLine/);

  // 5. Verified Showroom Buyer & 5-star Rating Histogram
  const storefrontRouteSrc = fs.readFileSync(path.resolve('src/server/routes/storefront.ts'), 'utf8');
  assert.match(storefrontRouteSrc, /verified_buyer/);
  assert.match(storefrontRouteSrc, /store_order_lines!inner\(item_id\)/);

  const pdpSrc = fs.readFileSync(path.resolve('src/modules/storefront/StoreProductDetail.tsx'), 'utf8');
  assert.match(pdpSrc, /Rating summary/);
  assert.match(pdpSrc, /Verified Showroom Buyer/);
});

test('Step 4 High-Impact Features & New Screens: Presets/Adhesive Estimator, Tax Invoice, Stock Alerts, Pincode Pre-Checker, Brands, Calculator, Order Detail & Compare', () => {
  // 1. Tile room presets & adhesive/grout bag calculation
  assert.ok(Array.isArray(TILE_ROOM_PRESETS) && TILE_ROOM_PRESETS.length >= 3);
  const adhesiveEst = computeTileAdhesiveEstimate(192); // e.g., Living Room 12x16 ft = 192 sq.ft
  assert.equal(adhesiveEst.totalSqft, 192);
  assert.equal(adhesiveEst.recommendedAdhesiveBags, 6); // ceil(192 / 35) = 6
  assert.equal(adhesiveEst.recommendedGroutKg, 4); // ceil(192 / 60) = 4

  // Zero / negative sq.ft returns zero safely
  assert.deepEqual(computeTileAdhesiveEstimate(0), {
    totalSqft: 0,
    coveragePerBagSqft: 35,
    recommendedAdhesiveBags: 0,
    recommendedGroutKg: 0,
  });

  // 2. Store routing covers Brands, Calculator, Compare & dedicated Order Detail
  assert.deepEqual(parseStorePath('/brands'), { view: 'brands' });
  assert.deepEqual(parseStorePath('/collections'), { view: 'brands' });
  assert.deepEqual(parseStorePath('/calculator'), { view: 'calculator' });
  assert.deepEqual(parseStorePath('/compare'), { view: 'compare' });
  assert.deepEqual(parseStorePath('/orders/ORD-2026-0042'), {
    view: 'orderDetail',
    orderNumber: 'ORD-2026-0042',
  });

  // 3. Brand filtering in filterStoreProducts
  const brandIdA = '44444444-4444-4444-8444-444444444444';
  const brandIdB = '55555555-5555-4555-8555-555555555555';
  const baseBrandMock = {
    sku: 'BR1',
    item_type: 'goods',
    product_line: 'tiles_slabs',
    category_id: null,
    category_name: null,
    base_unit_code: 'BOX',
    base_unit_name_en: 'Box',
    selling_price: 1200,
    online_price: 1100,
    effective_price: 1100,
    mrp: null,
    gst_rate: 18,
    tax_inclusive: true,
    allow_negative_stock: false,
    primary_image_file_id: null,
    warranty_months: null,
    video_url: null,
    description: null,
    online_description: null,
    online_slug: 'brand-tile',
    specs: null,
    qty_on_hand: 20,
    reserved_qty: 0,
    available_qty: 20,
    in_stock: true,
    image_file_ids: [],
    variants: [],
    created_at: '',
    updated_at: '',
  };
  const brandFiltered = filterStoreProducts(
    [
      { ...baseBrandMock, id: 'b1', name: 'Kajaria Tile', brand_id: brandIdA, brand_name: 'Kajaria' },
      { ...baseBrandMock, id: 'b2', name: 'Jaquar Basin', brand_id: brandIdB, brand_name: 'Jaquar' },
    ],
    { brandId: brandIdA }
  );
  assert.equal(brandFiltered.length, 1);
  assert.equal(brandFiltered[0].id, 'b1');

  // 4. Migration 0036_store_stock_alerts.sql enforces RLS & partial active uniqueness
  const stockAlertSql = fs.readFileSync(
    path.resolve('supabase/migrations/0036_store_stock_alerts.sql'),
    'utf8'
  );
  assert.match(stockAlertSql, /CREATE TABLE IF NOT EXISTS public\.store_stock_alerts/);
  assert.match(stockAlertSql, /ENABLE ROW LEVEL SECURITY/);
  assert.match(stockAlertSql, /idx_store_stock_alerts_active_unique/);
  assert.match(stockAlertSql, /customer_id = public\.current_customer_id\(\)/);

  // 5. Server routes: stock alerts, customer-safe invoice & ERP replenishment dispatch
  const storefrontRouteSrc = fs.readFileSync(path.resolve('src/server/routes/storefront.ts'), 'utf8');
  assert.match(storefrontRouteSrc, /app\.get\('\/api\/store\/stock-alerts'/);
  assert.match(storefrontRouteSrc, /app\.post\('\/api\/store\/stock-alerts'/);
  assert.match(storefrontRouteSrc, /app\.delete\('\/api\/store\/stock-alerts\/:itemId'/);
  assert.match(storefrontRouteSrc, /app\.get\('\/api\/store\/orders\/:id\/invoice'/);
  assert.match(storefrontRouteSrc, /escapeInvoiceHtml/);

  const storeAdminRouteSrc = fs.readFileSync(path.resolve('src/server/routes/storeAdmin.ts'), 'utf8');
  assert.match(storeAdminRouteSrc, /app\.post\('\/api\/store-admin\/stock-alerts\/dispatch'/);
  assert.match(storeAdminRouteSrc, /store_stock_alerts/);

  // 6. ERP replenishment triggers invoke stock-alerts/dispatch non-blockingly
  const stockModalSrc = fs.readFileSync(path.resolve('src/modules/items/StockAdjustmentModal.tsx'), 'utf8');
  const purchaseSrc = fs.readFileSync(path.resolve('src/modules/purchases/NewPurchaseScreen.tsx'), 'utf8');
  assert.match(stockModalSrc, /\/api\/erp\/store-admin\/stock-alerts\/dispatch/);
  assert.match(purchaseSrc, /\/api\/erp\/store-admin\/stock-alerts\/dispatch/);

  // 7. Storefront PDP, Account & App wiring checks
  const pdpSrc = fs.readFileSync(path.resolve('src/modules/storefront/StoreProductDetail.tsx'), 'utf8');
  assert.match(pdpSrc, /TILE_ROOM_PRESETS/);
  assert.match(pdpSrc, /computeTileAdhesiveEstimate/);
  assert.match(pdpSrc, /\/api\/store\/stock-alerts/);
  assert.match(pdpSrc, /matchDeliveryZone/);

  const accountSrc = fs.readFileSync(path.resolve('src/modules/storefront/StoreAccountViews.tsx'), 'utf8');
  assert.match(accountSrc, /\/invoice\?format=html/);
  assert.match(accountSrc, /Tax Invoice/);

  const appSrc = fs.readFileSync(path.resolve('src/StorefrontApp.tsx'), 'utf8');
  assert.match(appSrc, /StoreBrandsDirectoryView/);
  assert.match(appSrc, /StoreRoomCalculatorView/);
  assert.match(appSrc, /StoreOrderDetailView/);
  assert.match(appSrc, /StoreCompareView/);
  assert.match(appSrc, /Check Delivery Pin Code/);
  assert.match(appSrc, /filter-brand/);
});

test('Step 4 Mobile Navigation & Clean Header: 5-Tab Bottom Bar, Logo/Search/Notification Header, More Sheet & Profile Bookmarks', async () => {
  const { buildPublicStoreNotifications } = await import('../src/core/storeCatalog.ts');

  // Public notifications aggregate announcement & coupon offers cleanly
  const pubNotifs = buildPublicStoreNotifications({
    onlineStoreEnabled: true,
    aiAssistantEnabled: false,
    storeName: 'RV Tiles & Decor',
    phone: null,
    email: null,
    address: null,
    logoUrl: null,
    gstRegistered: true,
    pickupEnabled: true,
    codEnabled: true,
    razorpayEnabled: false,
    razorpayKeyId: null,
    banners: [],
    pages: [],
    zones: [],
    coupons: [
      {
        code: 'TILE10',
        description: 'Flat 10% off ceramic slabs',
        discount_type: 'percentage',
        discount_value: 10,
        min_order_amount: 5000,
      },
    ],
    announcementEnabled: true,
    announcementText: 'Weekend Showroom Clearance Live',
  });
  assert.equal(pubNotifs.length, 2);
  assert.equal(pubNotifs[0].category, 'announcement');
  assert.equal(pubNotifs[1].couponCode, 'TILE10');

  const appSrc = fs.readFileSync(path.resolve('src/StorefrontApp.tsx'), 'utf8');
  assert.match(appSrc, /aria-label="Mobile bottom navigation"/);
  assert.match(appSrc, /grid-cols-5/);
  assert.match(appSrc, /aria-label="More storefront options"/);
  assert.match(appSrc, /StoreNotificationsDrawer/);
  assert.match(appSrc, /QUICK_SEARCH_CHIPS/);
  assert.doesNotMatch(appSrc, /IconMenu2/);
  assert.match(appSrc, /hidden md:flex bg-stone-900/);

  const accountSrc = fs.readFileSync(path.resolve('src/modules/storefront/StoreAccountViews.tsx'), 'utf8');
  assert.match(accountSrc, /'saved'/);
  assert.match(accountSrc, /Saved Bookmarks/);
  assert.match(accountSrc, /activeTab === 'saved'/);

  const aiSrc = fs.readFileSync(path.resolve('src/modules/storefront/StoreAiAssistant.tsx'), 'utf8');
  assert.match(aiSrc, /bottom-20 right-4 md:bottom-5/);
});


