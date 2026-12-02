import type {
  PublishedStoreItemRecord,
  StoreCouponRecord,
  StoreDeliveryZoneRecord,
  StorefrontCustomizationRecord,
  StoreOrderStatus,
  StoreShowcaseCategoryRecord,
} from '../types/decorbiz';
import { roundHalfUp } from './money.ts';

export interface TileQtyInput {
  mode: 'boxes' | 'sqft' | 'base';
  inputQty: number;
  sqftPerBox?: number | null;
  wastagePct?: number;
}

export interface TileQtyResult {
  orderedUnit: 'box' | 'sqft' | 'base';
  orderedQty: number;
  baseQty: number;
  sqftCovered: number | null;
  suggestedBoxesWithWastage: number;
}

export function computeTileOrderQty(input: TileQtyInput): TileQtyResult {
  const qty = Number(input.inputQty);
  if (!Number.isFinite(qty) || qty <= 0) {
    throw new Error('Order quantity must be greater than zero.');
  }
  const sqftPerBox =
    typeof input.sqftPerBox === 'number' && Number.isFinite(input.sqftPerBox) && input.sqftPerBox > 0
      ? input.sqftPerBox
      : null;
  const wastagePct =
    typeof input.wastagePct === 'number' && Number.isFinite(input.wastagePct) && input.wastagePct >= 0
      ? Math.min(50, input.wastagePct)
      : 0;

  if (input.mode === 'sqft' && sqftPerBox) {
    const adjustedSqft = qty * (1 + wastagePct / 100);
    const boxes = Math.max(1, Math.ceil(adjustedSqft / sqftPerBox));
    return {
      orderedUnit: 'sqft',
      orderedQty: roundHalfUp(qty, 2),
      baseQty: boxes,
      sqftCovered: roundHalfUp(boxes * sqftPerBox, 2),
      suggestedBoxesWithWastage: Math.max(boxes, Math.ceil((qty * 1.1) / sqftPerBox)),
    };
  }

  if (input.mode === 'boxes') {
    const boxes = Math.max(1, Math.ceil(qty));
    return {
      orderedUnit: 'box',
      orderedQty: boxes,
      baseQty: boxes,
      sqftCovered: sqftPerBox ? roundHalfUp(boxes * sqftPerBox, 2) : null,
      suggestedBoxesWithWastage: Math.max(boxes, Math.ceil(boxes * 1.1)),
    };
  }

  return {
    orderedUnit: 'base',
    orderedQty: roundHalfUp(qty, 3),
    baseQty: roundHalfUp(qty, 3),
    sqftCovered: sqftPerBox ? roundHalfUp(qty * sqftPerBox, 2) : null,
    suggestedBoxesWithWastage: Math.max(1, Math.ceil(qty)),
  };
}

export interface TileRoomPreset {
  id: string;
  label: string;
  shortLabel: string;
  lengthFt: number;
  widthFt: number;
  sqft: number;
}

export const TILE_ROOM_PRESETS: TileRoomPreset[] = [
  { id: 'bathroom', label: 'Bathroom Floor (6×8 ft)', shortLabel: 'Bathroom 6×8 ft', lengthFt: 6, widthFt: 8, sqft: 48 },
  { id: 'kitchen-wall', label: 'Kitchen Backsplash (10×4 ft)', shortLabel: 'Backsplash 10×4 ft', lengthFt: 10, widthFt: 4, sqft: 40 },
  { id: 'bedroom', label: 'Bedroom (10×12 ft)', shortLabel: 'Bedroom 10×12 ft', lengthFt: 10, widthFt: 12, sqft: 120 },
  { id: 'living', label: 'Living Room (12×16 ft)', shortLabel: 'Living 12×16 ft', lengthFt: 12, widthFt: 16, sqft: 192 },
  { id: 'terrace', label: 'Balcony / Terrace (10×20 ft)', shortLabel: 'Terrace 10×20 ft', lengthFt: 10, widthFt: 20, sqft: 200 },
];

export interface TileAdhesiveEstimate {
  totalSqft: number;
  coveragePerBagSqft: number;
  recommendedAdhesiveBags: number;
  recommendedGroutKg: number;
}

export function computeTileAdhesiveEstimate(
  totalSqft: number,
  coveragePerBagSqft = 35
): TileAdhesiveEstimate {
  const safeSqft = Math.max(0, Number(totalSqft) || 0);
  const safeCoverage = Math.max(10, Number(coveragePerBagSqft) || 35);
  if (safeSqft <= 0) {
    return {
      totalSqft: 0,
      coveragePerBagSqft: safeCoverage,
      recommendedAdhesiveBags: 0,
      recommendedGroutKg: 0,
    };
  }
  return {
    totalSqft: roundHalfUp(safeSqft, 2),
    coveragePerBagSqft: safeCoverage,
    recommendedAdhesiveBags: Math.max(1, Math.ceil(safeSqft / safeCoverage)),
    recommendedGroutKg: Math.max(1, Math.ceil(safeSqft / 60)),
  };
}

export function matchDeliveryZone(
  zones: StoreDeliveryZoneRecord[],
  location: { pincode?: string | null; area?: string | null }
): StoreDeliveryZoneRecord | null {
  const activeZones = zones.filter((z) => z.is_active);
  const cleanPin = (location.pincode || '').replace(/\s+/g, '').trim();
  if (cleanPin) {
    const pinHit = activeZones.find((z) =>
      (z.pincodes || []).some((p) => p.replace(/\s+/g, '').trim() === cleanPin)
    );
    if (pinHit) return pinHit;
  }

  const cleanArea = (location.area || '').trim().toLowerCase();
  if (cleanArea) {
    const areaHit = activeZones.find((z) =>
      (z.area_keywords || []).some((kw) => {
        const cleanKw = kw.trim().toLowerCase();
        return cleanKw.length > 0 && cleanArea.includes(cleanKw);
      })
    );
    if (areaHit) return areaHit;
  }

  return null;
}

export interface OrderPricingLineInput {
  unitPrice: number;
  baseQty: number;
  gstRate?: number;
  taxInclusive?: boolean;
}

export interface OrderPricingResult {
  subtotal: number;
  discountAmount: number;
  taxAmount: number;
  deliveryCharge: number;
  grandTotal: number;
  couponApplied: string | null;
  errors: string[];
}

export function computeStoreOrderTotals(params: {
  lines: OrderPricingLineInput[];
  fulfillmentType: 'delivery' | 'pickup';
  zone: StoreDeliveryZoneRecord | null;
  coupon: StoreCouponRecord | null;
  gstRegistered?: boolean;
  nowIso?: string;
}): OrderPricingResult {
  const errors: string[] = [];
  const lineTotals = params.lines.map((l) => roundHalfUp(l.unitPrice * l.baseQty, 2));
  const subtotal = roundHalfUp(
    lineTotals.reduce((sum, lt) => sum + lt, 0),
    2
  );

  let discountAmount = 0;
  let couponApplied: string | null = null;
  const todayStr = (params.nowIso || new Date().toISOString()).slice(0, 10);

  if (params.coupon) {
    const c = params.coupon;
    if (!c.is_active) {
      errors.push(`Coupon "${c.code}" is inactive.`);
    } else if (c.valid_until && c.valid_until < todayStr) {
      errors.push(`Coupon "${c.code}" has expired.`);
    } else if (c.usage_limit !== null && c.usage_limit !== undefined && c.used_count >= c.usage_limit) {
      errors.push(`Coupon "${c.code}" usage limit has been reached.`);
    } else if (subtotal < Number(c.min_order_amount || 0)) {
      errors.push(
        `Minimum order of Rs ${Number(c.min_order_amount).toFixed(2)} required for coupon "${c.code}".`
      );
    } else {
      const rawDiscount =
        c.discount_type === 'pct'
          ? roundHalfUp((subtotal * Number(c.discount_value)) / 100, 2)
          : roundHalfUp(Number(c.discount_value), 2);
      const capped =
        c.max_discount !== null && c.max_discount !== undefined
          ? Math.min(rawDiscount, Number(c.max_discount))
          : rawDiscount;
      discountAmount = Math.min(subtotal, Math.max(0, roundHalfUp(capped, 2)));
      couponApplied = c.code;
    }
  }

  let taxAmount = 0;
  if (params.gstRegistered !== false && subtotal > 0) {
    const netFactor = Math.max(0, (subtotal - discountAmount) / subtotal);
    taxAmount = roundHalfUp(
      params.lines.reduce((sum, l, idx) => {
        const rate = Number(l.gstRate ?? 0);
        if (!Number.isFinite(rate) || rate <= 0) return sum;
        const netLine = lineTotals[idx] * netFactor;
        const gstPart = (netLine * rate) / (100 + rate);
        return sum + roundHalfUp(gstPart, 2);
      }, 0),
      2
    );
  }

  let deliveryCharge = 0;
  if (params.fulfillmentType === 'delivery') {
    if (!params.zone) {
      errors.push('Delivery is not available for the entered pincode or area. Choose Shop Pickup or enter a serviceable area.');
    } else {
      const netAfterDiscount = Math.max(0, roundHalfUp(subtotal - discountAmount, 2));
      if (netAfterDiscount < Number(params.zone.min_order_amount || 0)) {
        errors.push(
          `Minimum order amount for ${params.zone.zone_name} delivery is Rs ${Number(params.zone.min_order_amount).toFixed(2)}.`
        );
      }
      deliveryCharge = roundHalfUp(Number(params.zone.delivery_charge || 0), 2);
    }
  }

  const grandTotal = Math.max(0, roundHalfUp(subtotal - discountAmount + deliveryCharge, 2));
  return {
    subtotal,
    discountAmount,
    taxAmount,
    deliveryCharge,
    grandTotal,
    couponApplied,
    errors,
  };
}

export interface StoreCartLineLike {
  key: string;
  item: PublishedStoreItemRecord;
  variantId: string | null;
  variantName: string | null;
  unitPrice: number;
  mode: 'boxes' | 'sqft' | 'base';
  qty: number;
  baseQty: number;
  wastagePct: number;
  sqftCovered: number | null;
}

export function resolveItemSqftPerBox(
  specs: unknown,
  fallbackSqftCovered?: number | null,
  fallbackBaseQty?: number
): number | null {
  if (specs && typeof specs === 'object') {
    const raw = Number((specs as Record<string, unknown>).sqft_per_box ?? 0);
    if (Number.isFinite(raw) && raw > 0) {
      return raw;
    }
  }
  if (
    typeof fallbackSqftCovered === 'number' &&
    Number.isFinite(fallbackSqftCovered) &&
    fallbackSqftCovered > 0 &&
    typeof fallbackBaseQty === 'number' &&
    fallbackBaseQty > 0
  ) {
    return fallbackSqftCovered / fallbackBaseQty;
  }
  return null;
}

export function mergeStoreCartItems<T extends StoreCartLineLike>(cart: T[], incoming: T): T[] {
  const incomingIdentity = `${incoming.item.id}:${incoming.variantId || 'default'}`;
  const idx = cart.findIndex(
    (x) =>
      x.key === incoming.key ||
      `${x.item.id}:${x.variantId || 'default'}` === incomingIdentity
  );
  if (idx < 0) {
    const sqftPerBox = resolveItemSqftPerBox(
      incoming.item.specs,
      incoming.sqftCovered,
      incoming.baseQty
    );
    const normalizedSqft = sqftPerBox
      ? roundHalfUp(incoming.baseQty * sqftPerBox, 2)
      : incoming.sqftCovered;
    return [
      ...cart,
      {
        ...incoming,
        sqftCovered: normalizedSqft,
      },
    ];
  }

  const next = [...cart];
  const existing = next[idx];
  const sqftPerBox =
    resolveItemSqftPerBox(incoming.item.specs, incoming.sqftCovered, incoming.baseQty) ??
    resolveItemSqftPerBox(existing.item.specs, existing.sqftCovered, existing.baseQty);

  if (existing.mode === 'sqft' && incoming.mode === 'sqft' && sqftPerBox) {
    const nextSqftInput = roundHalfUp(Number(existing.qty || 0) + Number(incoming.qty || 0), 2);
    const nextWastage = Math.max(Number(existing.wastagePct || 0), Number(incoming.wastagePct || 0));
    const calc = computeTileOrderQty({
      mode: 'sqft',
      inputQty: nextSqftInput,
      sqftPerBox,
      wastagePct: nextWastage,
    });
    next[idx] = {
      ...existing,
      item: incoming.item,
      unitPrice: incoming.unitPrice,
      mode: 'sqft',
      qty: calc.orderedQty,
      baseQty: calc.baseQty,
      wastagePct: nextWastage,
      sqftCovered: calc.sqftCovered,
    };
    return next;
  }

  const nextBaseQty = roundHalfUp(existing.baseQty + incoming.baseQty, 3);
  const nextSqftCovered = sqftPerBox
    ? roundHalfUp(nextBaseQty * sqftPerBox, 2)
    : existing.sqftCovered !== null && incoming.sqftCovered !== null
      ? roundHalfUp(existing.sqftCovered + incoming.sqftCovered, 2)
      : existing.sqftCovered ?? incoming.sqftCovered;

  const isTileMode =
    existing.mode === 'boxes' ||
    existing.mode === 'sqft' ||
    incoming.mode === 'boxes' ||
    incoming.mode === 'sqft' ||
    incoming.item.product_line === 'tiles_slabs';

  next[idx] = {
    ...existing,
    item: incoming.item,
    unitPrice: incoming.unitPrice,
    mode: isTileMode ? 'boxes' : 'base',
    baseQty: nextBaseQty,
    qty: nextBaseQty,
    wastagePct: 0,
    sqftCovered: nextSqftCovered,
  };
  return next;
}

export function updateStoreCartItemQty<T extends StoreCartLineLike>(
  cart: T[],
  key: string,
  nextBaseQty: number
): T[] {
  const safeBaseQty = Math.max(1, roundHalfUp(nextBaseQty, 3));
  return cart.map((c) => {
    if (c.key !== key) return c;
    const sqftPerBox = resolveItemSqftPerBox(c.item.specs, c.sqftCovered, c.baseQty);
    const nextSqftCovered = sqftPerBox
      ? roundHalfUp(safeBaseQty * sqftPerBox, 2)
      : c.sqftCovered;
    return {
      ...c,
      mode: c.mode === 'sqft' ? 'boxes' : c.mode,
      baseQty: safeBaseQty,
      qty: safeBaseQty,
      wastagePct: 0,
      sqftCovered: nextSqftCovered,
    };
  });
}

export function updateStoreCartTileLine<T extends StoreCartLineLike>(
  cart: T[],
  key: string,
  next: { mode: 'boxes' | 'sqft' | 'base'; qty: number; wastagePct?: number }
): T[] {
  return cart.map((c) => {
    if (c.key !== key) return c;
    const sqftPerBox = resolveItemSqftPerBox(c.item.specs, c.sqftCovered, c.baseQty);
    if (next.mode === 'sqft' && sqftPerBox) {
      const safeSqft = Math.max(1, roundHalfUp(Number(next.qty) || 1, 2));
      const safeWastage = Math.min(50, Math.max(0, Number(next.wastagePct ?? c.wastagePct ?? 0)));
      const calc = computeTileOrderQty({
        mode: 'sqft',
        inputQty: safeSqft,
        sqftPerBox,
        wastagePct: safeWastage,
      });
      return {
        ...c,
        mode: 'sqft',
        qty: calc.orderedQty,
        baseQty: calc.baseQty,
        wastagePct: safeWastage,
        sqftCovered: calc.sqftCovered,
      };
    }

    if (next.mode === 'boxes' || c.item.product_line === 'tiles_slabs') {
      const safeBoxes = Math.max(1, Math.ceil(Number(next.qty) || 1));
      const calc = computeTileOrderQty({
        mode: 'boxes',
        inputQty: safeBoxes,
        sqftPerBox,
        wastagePct: 0,
      });
      return {
        ...c,
        mode: 'boxes',
        qty: calc.orderedQty,
        baseQty: calc.baseQty,
        wastagePct: 0,
        sqftCovered: calc.sqftCovered,
      };
    }

    const safeBase = Math.max(1, roundHalfUp(Number(next.qty) || 1, 3));
    return {
      ...c,
      mode: 'base',
      qty: safeBase,
      baseQty: safeBase,
      wastagePct: 0,
      sqftCovered: sqftPerBox ? roundHalfUp(safeBase * sqftPerBox, 2) : c.sqftCovered,
    };
  });
}

export interface StoreProductFilters {
  productLine?: string;
  categoryId?: string;
  brandId?: string;
  size?: string;
  finish?: string;
  shade?: string;
  minPrice?: number | null;
  maxPrice?: number | null;
  inStockOnly?: boolean;
  query?: string;
  sort?: 'featured' | 'price_asc' | 'price_desc' | 'newest';
}

export function getItemSizeLabel(item: PublishedStoreItemRecord): string | null {
  const s = item.specs as Record<string, unknown> | null;
  if (!s) return null;
  if (s.size_length_mm && s.size_width_mm) {
    return `${String(s.size_length_mm)}x${String(s.size_width_mm)} mm`;
  }
  if (typeof s.dimensions === 'string' && s.dimensions.trim()) return s.dimensions.trim();
  if (typeof s.size_and_connection === 'string' && s.size_and_connection.trim()) {
    return s.size_and_connection.trim();
  }
  if (typeof s.pack_size_and_unit === 'string' && s.pack_size_and_unit.trim()) {
    return s.pack_size_and_unit.trim();
  }
  if (typeof s.size_or_description === 'string' && s.size_or_description.trim()) {
    return s.size_or_description.trim();
  }
  return null;
}

export function getItemFinishes(item: PublishedStoreItemRecord): string[] {
  const out = new Set<string>();
  const s = item.specs as Record<string, unknown> | null;
  if (s && typeof s.finish === 'string' && s.finish.trim()) out.add(s.finish.trim());
  for (const v of item.variants || []) {
    if (v.finish && v.finish.trim()) out.add(v.finish.trim());
  }
  return Array.from(out);
}

export function getItemShades(item: PublishedStoreItemRecord): string[] {
  const out = new Set<string>();
  const s = item.specs as Record<string, unknown> | null;
  if (s && typeof s.shade === 'string' && s.shade.trim()) out.add(s.shade.trim());
  if (s && typeof s.colour === 'string' && s.colour.trim()) out.add(s.colour.trim());
  for (const v of item.variants || []) {
    if (v.shade && v.shade.trim()) out.add(v.shade.trim());
  }
  return Array.from(out);
}

export function extractStoreFilterFacets(items: PublishedStoreItemRecord[]): {
  sizes: string[];
  finishes: string[];
  shades: string[];
} {
  const sizes = new Set<string>();
  const finishes = new Set<string>();
  const shades = new Set<string>();

  for (const item of items) {
    const size = getItemSizeLabel(item);
    if (size) sizes.add(size);
    for (const v of item.variants || []) {
      if (v.size_label && v.size_label.trim()) sizes.add(v.size_label.trim());
    }
    for (const f of getItemFinishes(item)) finishes.add(f);
    for (const sh of getItemShades(item)) shades.add(sh);
  }

  return {
    sizes: Array.from(sizes).sort(),
    finishes: Array.from(finishes).sort(),
    shades: Array.from(shades).sort(),
  };
}

export function filterStoreProducts(
  items: PublishedStoreItemRecord[],
  filters: StoreProductFilters
): PublishedStoreItemRecord[] {
  const q = (filters.query || '').trim().toLowerCase();
  const minP =
    typeof filters.minPrice === 'number' && Number.isFinite(filters.minPrice)
      ? filters.minPrice
      : null;
  const maxP =
    typeof filters.maxPrice === 'number' && Number.isFinite(filters.maxPrice)
      ? filters.maxPrice
      : null;

  const filtered = items.filter((item) => {
    if (filters.productLine && filters.productLine !== 'all') {
      if (filters.productLine === 'bathware') {
        if (item.product_line !== 'sanitaryware' && item.product_line !== 'faucets_cp') {
          return false;
        }
      } else if (item.product_line !== filters.productLine) {
        return false;
      }
    }
    if (filters.categoryId && filters.categoryId !== 'all') {
      if (item.category_id !== filters.categoryId) {
        return false;
      }
    }
    if (filters.brandId && filters.brandId !== 'all') {
      if (item.brand_id !== filters.brandId) {
        return false;
      }
    }
    if (filters.inStockOnly && !item.in_stock) {
      return false;
    }
    if (minP !== null && item.effective_price < minP) {
      return false;
    }
    if (maxP !== null && item.effective_price > maxP) {
      return false;
    }
    if (filters.size && filters.size !== 'all') {
      const itemSize = getItemSizeLabel(item);
      const varSizes = (item.variants || []).map((v) => v.size_label || '');
      if (itemSize !== filters.size && !varSizes.includes(filters.size)) {
        return false;
      }
    }
    if (filters.finish && filters.finish !== 'all') {
      const finishes = getItemFinishes(item).map((x) => x.toLowerCase());
      if (!finishes.includes(filters.finish.toLowerCase())) {
        return false;
      }
    }
    if (filters.shade && filters.shade !== 'all') {
      const shades = getItemShades(item).map((x) => x.toLowerCase());
      if (!shades.includes(filters.shade.toLowerCase())) {
        return false;
      }
    }
    if (q) {
      const specsStr = item.specs ? JSON.stringify(item.specs).toLowerCase() : '';
      const haystack = [
        item.name,
        item.sku || '',
        item.brand_name || '',
        item.category_name || '',
        item.online_description || '',
        item.description || '',
        specsStr,
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });

  if (filters.sort === 'price_asc') {
    return [...filtered].sort((a, b) => a.effective_price - b.effective_price);
  }
  if (filters.sort === 'price_desc') {
    return [...filtered].sort((a, b) => b.effective_price - a.effective_price);
  }
  if (filters.sort === 'newest') {
    return [...filtered].sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  }
  return filtered;
}

export type StockState = 'none' | 'reserved' | 'deducted' | 'released';

export function computeStockPoolTransition(params: {
  qtyOnHand: number;
  reservedQty: number;
  orderBaseQty: number;
  allowNegativeStock: boolean;
  currentStockState: StockState;
  targetStatus: StoreOrderStatus;
}): {
  nextQtyOnHand: number;
  nextReservedQty: number;
  nextStockState: StockState;
} {
  let onHand = roundHalfUp(params.qtyOnHand, 3);
  let reserved = roundHalfUp(params.reservedQty, 3);
  const qty = roundHalfUp(params.orderBaseQty, 3);
  let stockState = params.currentStockState;

  if (['confirmed', 'packing', 'out_for_delivery', 'ready_for_pickup'].includes(params.targetStatus)) {
    if (stockState === 'none' || stockState === 'released') {
      const available = roundHalfUp(onHand - reserved, 3);
      if (!params.allowNegativeStock && available < qty) {
        throw new Error(`Insufficient available stock to reserve. Available: ${available}, Needed: ${qty}.`);
      }
      reserved = roundHalfUp(reserved + qty, 3);
      stockState = 'reserved';
    }
  } else if (['delivered', 'picked_up'].includes(params.targetStatus)) {
    if (stockState !== 'deducted') {
      if (stockState === 'none' || stockState === 'released') {
        const available = roundHalfUp(onHand - reserved, 3);
        if (!params.allowNegativeStock && available < qty) {
          throw new Error(`Insufficient unreserved stock to fulfill. Available: ${available}, Needed: ${qty}.`);
        }
      } else {
        reserved = Math.max(0, roundHalfUp(reserved - qty, 3));
      }
      const nextHand = roundHalfUp(onHand - qty, 3);
      if (!params.allowNegativeStock && nextHand < 0) {
        throw new Error(`Insufficient physical stock on hand. Available: ${onHand}, Needed: ${qty}.`);
      }
      onHand = nextHand;
      stockState = 'deducted';
    }
  } else if (params.targetStatus === 'cancelled') {
    if (stockState === 'reserved') {
      reserved = Math.max(0, roundHalfUp(reserved - qty, 3));
      stockState = 'released';
    } else if (stockState === 'deducted') {
      onHand = roundHalfUp(onHand + qty, 3);
      stockState = 'released';
    }
  }

  return {
    nextQtyOnHand: onHand,
    nextReservedQty: reserved,
    nextStockState: stockState,
  };
}

export function resolveSafeStorePath(rawPath?: string | null, fallback = '/catalogue'): string {
  const trimmed = String(rawPath || '').trim();
  if (!trimmed) return fallback;
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return fallback;
  }
  const lower = trimmed.toLowerCase();
  if (
    lower === '/erp' ||
    lower.startsWith('/erp/') ||
    lower === '/erp.html' ||
    lower.startsWith('/api/')
  ) {
    return fallback;
  }
  return trimmed;
}

export type StoreRoute =
  | { view: 'home' }
  | { view: 'catalogue'; line?: string }
  | { view: 'brands' }
  | { view: 'calculator' }
  | { view: 'compare' }
  | { view: 'product'; slug: string }
  | { view: 'page'; slug: string }
  | { view: 'wishlist' }
  | { view: 'orders' }
  | { view: 'orderDetail'; orderNumber: string }
  | { view: 'profile' };

export function parseStorePath(pathname: string): StoreRoute {
  const clean = pathname.replace(/\/+$/, '') || '/';
  if (clean === '/' || clean === '') return { view: 'home' };
  if (clean === '/catalogue') return { view: 'catalogue' };
  if (clean === '/brands' || clean === '/collections') return { view: 'brands' };
  if (clean === '/calculator') return { view: 'calculator' };
  if (clean === '/compare') return { view: 'compare' };
  if (clean === '/wishlist') return { view: 'wishlist' };
  if (clean === '/orders') return { view: 'orders' };
  if (clean.startsWith('/orders/')) {
    const orderNum = decodeURIComponent(clean.slice('/orders/'.length)).trim();
    if (orderNum) return { view: 'orderDetail', orderNumber: orderNum };
    return { view: 'orders' };
  }
  if (clean === '/profile') return { view: 'profile' };
  if (clean.startsWith('/product/')) {
    return { view: 'product', slug: decodeURIComponent(clean.slice('/product/'.length)) };
  }
  if (clean.startsWith('/page/')) {
    return { view: 'page', slug: decodeURIComponent(clean.slice('/page/'.length)) };
  }
  return { view: 'home' };
}

export const DEFAULT_SHOWCASE_CATEGORIES: StoreShowcaseCategoryRecord[] = [
  {
    id: 'default-tiles-slabs',
    title: 'Tiles & Marble Slabs',
    subtitle: 'Order by box or room area sq.ft',
    product_line: 'tiles_slabs',
    category_id: null,
    cta_link: null,
    image_file_id: null,
    sort_order: 0,
    is_active: true,
  },
  {
    id: 'default-sanitaryware',
    title: 'Sanitaryware & Basins',
    subtitle: 'Rimless wall-hung & counter pieces',
    product_line: 'sanitaryware',
    category_id: null,
    cta_link: null,
    image_file_id: null,
    sort_order: 1,
    is_active: true,
  },
  {
    id: 'default-faucets-cp',
    title: 'Solid Brass Faucets',
    subtitle: 'PVD brushed gold, matte & chrome',
    product_line: 'faucets_cp',
    category_id: null,
    cta_link: null,
    image_file_id: null,
    sort_order: 2,
    is_active: true,
  },
];

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function normalizeStoreCustomization(
  rawPub: Record<string, unknown> | null | undefined
): StorefrontCustomizationRecord {
  const pub = rawPub || {};
  const intervalRaw = Number(pub.hero_interval_ms ?? 5000);
  const intervalMs =
    Number.isFinite(intervalRaw) && intervalRaw >= 2500
      ? Math.min(15000, Math.round(intervalRaw))
      : 5000;

  const customCatsProvided = Array.isArray(pub.custom_categories);
  const rawCats = customCatsProvided
    ? (pub.custom_categories as Array<Record<string, unknown>>)
    : null;

  const parsedCats: StoreShowcaseCategoryRecord[] = rawCats
    ? rawCats
        .filter((c) => c && typeof c === 'object' && typeof c.title === 'string' && c.title.trim())
        .map((c, idx) => ({
          id: typeof c.id === 'string' && c.id.trim() ? c.id.trim().slice(0, 64) : `cat-${idx + 1}`,
          title: String(c.title).trim().slice(0, 80),
          subtitle: typeof c.subtitle === 'string' ? c.subtitle.trim().slice(0, 140) : '',
          product_line:
            typeof c.product_line === 'string' && c.product_line.trim()
              ? c.product_line.trim().slice(0, 40)
              : 'all',
          category_id:
            typeof c.category_id === 'string' && UUID_PATTERN.test(c.category_id.trim())
              ? c.category_id.trim()
              : null,
          cta_link:
            typeof c.cta_link === 'string' && c.cta_link.trim()
              ? resolveSafeStorePath(c.cta_link, '/catalogue')
              : null,
          image_file_id:
            typeof c.image_file_id === 'string' && UUID_PATTERN.test(c.image_file_id.trim())
              ? c.image_file_id.trim()
              : null,
          sort_order: Number.isFinite(Number(c.sort_order)) ? Math.max(0, Number(c.sort_order)) : idx,
          is_active: c.is_active !== false,
        }))
        .sort((a, b) => a.sort_order - b.sort_order)
    : DEFAULT_SHOWCASE_CATEGORIES;

  const rawCatImages =
    pub.category_images && typeof pub.category_images === 'object' && !Array.isArray(pub.category_images)
      ? (pub.category_images as Record<string, unknown>)
      : {};
  const categoryImages: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawCatImages)) {
    if (UUID_PATTERN.test(k) && typeof v === 'string' && UUID_PATTERN.test(v.trim())) {
      categoryImages[k] = v.trim();
    }
  }

  return {
    pickup_enabled: pub.pickup_enabled !== false && pub.pickup_enabled !== 'false',
    cod_enabled: pub.cod_enabled !== false && pub.cod_enabled !== 'false',
    hero_autoplay: pub.hero_autoplay !== false && pub.hero_autoplay !== 'false',
    hero_interval_ms: intervalMs,
    hero_eyebrow:
      typeof pub.hero_eyebrow === 'string' && pub.hero_eyebrow.trim()
        ? pub.hero_eyebrow.trim().slice(0, 80)
        : 'Showroom Direct · Live Inventory',
    announcement_enabled: pub.announcement_enabled === true || pub.announcement_enabled === 'true',
    announcement_text:
      typeof pub.announcement_text === 'string' ? pub.announcement_text.trim().slice(0, 180) : '',
    category_section_title:
      typeof pub.category_section_title === 'string' && pub.category_section_title.trim()
        ? pub.category_section_title.trim().slice(0, 100)
        : 'Curated Collections',
    category_section_subtitle:
      typeof pub.category_section_subtitle === 'string'
        ? pub.category_section_subtitle.trim().slice(0, 200)
        : '',
    custom_categories: parsedCats,
    category_images: categoryImages,
  };
}

export interface StoreNotificationEntry {
  id: string;
  category: 'announcement' | 'offer' | 'order' | 'quote' | 'stock';
  title: string;
  body: string;
  timestampLabel?: string;
  actionLabel?: string;
  actionPath?: string;
  couponCode?: string;
}

function formatInrPlain(val: number): string {
  const num = Number(val || 0);
  return `₹${num.toLocaleString('en-IN', {
    minimumFractionDigits: num % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

export function buildPublicStoreNotifications(config: {
  announcementEnabled?: boolean;
  announcementText?: string;
  coupons?: Array<{
    code: string;
    description?: string | null;
    discount_type: 'percentage' | 'fixed' | string;
    discount_value: number;
    min_order_amount?: number | null;
  }>;
}): StoreNotificationEntry[] {
  const list: StoreNotificationEntry[] = [];

  if (config.announcementEnabled && config.announcementText?.trim()) {
    list.push({
      id: `announcement:${config.announcementText.trim()}`,
      category: 'announcement',
      title: 'Showroom Announcement',
      body: config.announcementText.trim(),
      actionLabel: 'Browse Catalogue',
      actionPath: '/catalogue',
    });
  }

  for (const coupon of (config.coupons || []).slice(0, 4)) {
    const valueText =
      coupon.discount_type === 'percentage'
        ? `${coupon.discount_value}% off`
        : `${formatInrPlain(coupon.discount_value)} off`;
    const minText =
      Number(coupon.min_order_amount || 0) > 0
        ? ` on orders above ${formatInrPlain(Number(coupon.min_order_amount))}`
        : '';
    list.push({
      id: `coupon:${coupon.code}:${coupon.discount_value}`,
      category: 'offer',
      title: `Offer Code ${coupon.code} — ${valueText}`,
      body: `${coupon.description?.trim() || `Save ${valueText}${minText}. Apply at bag checkout.`}`,
      couponCode: coupon.code,
      actionLabel: 'Shop Offer',
      actionPath: '/catalogue',
    });
  }

  return list;
}



