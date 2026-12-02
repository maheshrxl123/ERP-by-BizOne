import type {
  CustomerRecord,
  PublishedStoreItemRecord,
  StoreBannerRecord,
  StoreCouponRecord,
  StoreDeliveryZoneRecord,
  StorePageRecord,
  StoreShowcaseCategoryRecord,
} from '../../types/decorbiz';
import faucetsShowcaseImg from '../../assets/images/faucets_category_showcase_1795591930878.jpg';
import heroBannerImg from '../../assets/images/showroom_hero_banner_1795591930771.jpg';
import sanitarywareShowcaseImg from '../../assets/images/sanitaryware_category_showcase_1795591931474.jpg';
import tilesShowcaseImg from '../../assets/images/tiles_category_showcase_1795591929558.jpg';

export const STORE_HERO_DEFAULT_IMAGE = heroBannerImg;

export const LINE_FALLBACK_IMAGES: Record<string, string> = {
  tiles_slabs: tilesShowcaseImg,
  sanitaryware: sanitarywareShowcaseImg,
  faucets_cp: faucetsShowcaseImg,
  tile_adhesive: tilesShowcaseImg,
  other_general: heroBannerImg,
};

export const STORE_PRODUCT_LINE_LABELS: Record<string, string> = {
  all: 'All Collections',
  tiles_slabs: 'Tiles & Slabs',
  bathware: 'Bathware & Faucets',
  sanitaryware: 'Sanitaryware',
  faucets_cp: 'Faucets & CP',
  tile_adhesive: 'Tile Adhesives',
  other_general: 'Bath & Building Accents',
};

export interface StorePublicCategoryRecord {
  id: string;
  name: string;
  description: string | null;
  image_file_id: string | null;
}

export interface StorePublicBrandRecord {
  id: string;
  name: string;
  product_line: string | null;
}

export interface StoreStockAlertRecord {
  id: string;
  item_id: string;
  variant_id: string | null;
  status: 'active' | 'notified' | 'cancelled';
  created_at: string;
  notified_at?: string | null;
}

export interface StoreOrderInvoiceLine {
  id: string;
  item_name: string;
  variant_name: string | null;
  sku: string | null;
  hsn_code: string | null;
  ordered_unit: string;
  ordered_qty: number;
  base_qty: number;
  unit_price: number;
  gst_rate: number;
  taxable_amount: number;
  tax_amount: number;
  line_total: number;
}

export interface StoreOrderInvoicePayload {
  orderNumber: string;
  orderDate: string;
  status: string;
  fulfillmentType: 'delivery' | 'pickup';
  paymentMethod: string;
  paymentStatus: string;
  seller: {
    name: string;
    gstin: string | null;
    gstRegistered: boolean;
    address: string | null;
    phone: string | null;
    email: string | null;
    stateCode: string | null;
  };
  buyer: {
    name: string;
    companyName: string | null;
    gstin: string | null;
    phone: string | null;
    email: string;
    deliveryAddress: string | null;
    deliveryPincode: string | null;
  };
  subtotal: number;
  discountAmount: number;
  deliveryCharge: number;
  taxableTotal: number;
  cgstTotal: number;
  sgstTotal: number;
  taxTotal: number;
  grandTotal: number;
  lines: StoreOrderInvoiceLine[];
}

export interface StoreConfigPayload {
  onlineStoreEnabled: boolean;
  aiAssistantEnabled?: boolean;
  gstRegistered?: boolean;
  storeName: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  logoUrl: string | null;
  pickupEnabled: boolean;
  codEnabled: boolean;
  heroAutoplay?: boolean;
  heroIntervalMs?: number;
  heroEyebrow?: string;
  announcementEnabled?: boolean;
  announcementText?: string;
  categorySectionTitle?: string;
  categorySectionSubtitle?: string;
  customCategories?: StoreShowcaseCategoryRecord[];
  categories?: StorePublicCategoryRecord[];
  brands?: StorePublicBrandRecord[];
  razorpayEnabled: boolean;
  razorpayKeyId: string | null;
  banners: StoreBannerRecord[];
  pages: StorePageRecord[];
  zones: StoreDeliveryZoneRecord[];
  coupons: StoreCouponRecord[];
}

export interface StoreCustomerSession {
  access_token: string;
  refresh_token?: string;
  customer: CustomerRecord;
}

export interface StoreCartItem {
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

export { parseStorePath, type StoreRoute } from '../../core/storeCatalog';

export function getProductImageSrc(
  item: Pick<PublishedStoreItemRecord, 'primary_image_file_id' | 'product_line'>,
  fileIdOverride?: string | null
): string {
  const fid = fileIdOverride ?? item.primary_image_file_id;
  if (fid) return `/api/store/files/${fid}`;
  return LINE_FALLBACK_IMAGES[item.product_line] || STORE_HERO_DEFAULT_IMAGE;
}

export function formatInr(val: number): string {
  return `₹${Number(val || 0).toLocaleString('en-IN', {
    minimumFractionDigits: Number(val || 0) % 1 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}
