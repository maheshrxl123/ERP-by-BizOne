import {
  IconBell,
  IconCalculator,
  IconDots,
  IconFilter,
  IconHeart,
  IconHeartFilled,
  IconHome,
  IconLayoutGrid,
  IconMail,
  IconMapPin,
  IconPhone,
  IconScale,
  IconSearch,
  IconShoppingBag,
  IconStarFilled,
  IconUser,
  IconX,
} from '@tabler/icons-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  DEFAULT_SHOWCASE_CATEGORIES,
  extractStoreFilterFacets,
  filterStoreProducts,
  getItemSizeLabel,
  matchDeliveryZone,
  mergeStoreCartItems,
  resolveSafeStorePath,
  updateStoreCartItemQty,
  updateStoreCartTileLine,
} from './core/storeCatalog';
import { StoreOrdersView, StoreWishlistView } from './modules/storefront/StoreAccountViews';
import { StoreAiAssistant } from './modules/storefront/StoreAiAssistant';
import { StoreAuthModal } from './modules/storefront/StoreAuthModal';
import { StoreBrandsDirectoryView } from './modules/storefront/StoreBrandsDirectoryView';
import { StoreCheckoutDrawer } from './modules/storefront/StoreCheckoutDrawer';
import { StoreCompareView } from './modules/storefront/StoreCompareView';
import { StoreHeroCarousel } from './modules/storefront/StoreHeroCarousel';
import { StoreImage } from './modules/storefront/StoreImage';
import { StoreNotificationsDrawer } from './modules/storefront/StoreNotificationsDrawer';
import { StoreOrderDetailView } from './modules/storefront/StoreOrderDetailView';
import { StoreProductDetail } from './modules/storefront/StoreProductDetail';
import { StoreRoomCalculatorView } from './modules/storefront/StoreRoomCalculatorView';
import {
  formatInr,
  getProductImageSrc,
  LINE_FALLBACK_IMAGES,
  parseStorePath,
  STORE_HERO_DEFAULT_IMAGE,
  STORE_PRODUCT_LINE_LABELS,
  type StoreCartItem,
  type StoreConfigPayload,
  type StoreCustomerSession,
  type StoreRoute,
} from './modules/storefront/storeTypes';
import type { PublishedStoreItemRecord, StoreOrderRecord } from './types/decorbiz';

const CUSTOMER_STORAGE_KEY = 'decorbiz_store_customer_session';
const CART_STORAGE_KEY = 'decorbiz_store_cart_v1';
const STORE_BRANDING_CACHE_KEY = 'decorbiz_store_branding_v1';
const STORE_PINCODE_STORAGE_KEY = 'decorbiz_store_pincode_v1';
const STORE_COMPARE_STORAGE_KEY = 'decorbiz_store_compare_v1';
const CATALOGUE_API_PAGE_SIZE = 100;
const CATALOGUE_DISPLAY_STEP = 48;
const QUICK_SEARCH_CHIPS = ['600x1200', 'Matte', 'Polished', 'Brass', 'Basin'];

const DEFAULT_CONFIG: StoreConfigPayload = {
  onlineStoreEnabled: true,
  aiAssistantEnabled: false,
  storeName: '',
  phone: null,
  email: null,
  address: null,
  logoUrl: null,
  gstRegistered: false,
  pickupEnabled: true,
  codEnabled: true,
  razorpayEnabled: false,
  razorpayKeyId: null,
  banners: [],
  pages: [],
  zones: [],
  coupons: [],
  brands: [],
};

function loadInitialStoreConfig(): StoreConfigPayload {
  if (typeof window === 'undefined') return DEFAULT_CONFIG;
  try {
    const raw = window.localStorage.getItem(STORE_BRANDING_CACHE_KEY);
    if (!raw) return DEFAULT_CONFIG;
    const cached = JSON.parse(raw) as Partial<StoreConfigPayload>;
    return {
      ...DEFAULT_CONFIG,
      storeName: typeof cached.storeName === 'string' ? cached.storeName : '',
      phone: typeof cached.phone === 'string' ? cached.phone : null,
      email: typeof cached.email === 'string' ? cached.email : null,
      address: typeof cached.address === 'string' ? cached.address : null,
      logoUrl: typeof cached.logoUrl === 'string' ? cached.logoUrl : null,
      gstRegistered: Boolean(cached.gstRegistered),
    };
  } catch {
    return DEFAULT_CONFIG;
  }
}

export default function StorefrontApp() {
  const [route, setRoute] = useState<StoreRoute>(() =>
    typeof window !== 'undefined' ? parseStorePath(window.location.pathname) : { view: 'home' }
  );
  const [config, setConfig] = useState<StoreConfigPayload>(loadInitialStoreConfig);
  const [configLoaded, setConfigLoaded] = useState(false);
  const [items, setItems] = useState<PublishedStoreItemRecord[]>([]);
  const [catalogueTotal, setCatalogueTotal] = useState<number>(0);
  const [visibleLimit, setVisibleLimit] = useState<number>(CATALOGUE_DISPLAY_STEP);
  const [loadingMoreCatalogue, setLoadingMoreCatalogue] = useState<boolean>(false);
  const [loadingCatalogue, setLoadingCatalogue] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [moreSheetOpen, setMoreSheetOpen] = useState(false);
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [unreadNotifications, setUnreadNotifications] = useState(0);
  const [mobileSearchFocused, setMobileSearchFocused] = useState(false);

  // Filters & search
  const [lineFilter, setLineFilter] = useState<string>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [brandFilter, setBrandFilter] = useState<string>('all');
  const [sizeFilter, setSizeFilter] = useState<string>('all');
  const [finishFilter, setFinishFilter] = useState<string>('all');
  const [shadeFilter, setShadeFilter] = useState<string>('all');
  const [minPrice, setMinPrice] = useState<string>('');
  const [maxPrice, setMaxPrice] = useState<string>('');
  const [inStockOnly, setInStockOnly] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [sortBy, setSortBy] = useState<'featured' | 'price_asc' | 'price_desc' | 'newest'>('featured');
  const [showFiltersMobile, setShowFiltersMobile] = useState(false);

  // Customer session, wishlist, cart, compare, pincode & modals
  const [customerSession, setCustomerSession] = useState<StoreCustomerSession | null>(() => {
    try {
      const raw = window.localStorage.getItem(CUSTOMER_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as StoreCustomerSession) : null;
    } catch {
      return null;
    }
  });
  const [wishlistIds, setWishlistIds] = useState<string[]>([]);
  const [compareIds, setCompareIds] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem(STORE_COMPARE_STORAGE_KEY);
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(parsed)
        ? parsed.filter((x): x is string => typeof x === 'string').slice(0, 4)
        : [];
    } catch {
      return [];
    }
  });
  const [savedPincode, setSavedPincode] = useState<string>(() => {
    try {
      const stored = window.localStorage.getItem(STORE_PINCODE_STORAGE_KEY);
      if (stored && /^\d{6}$/.test(stored.trim())) return stored.trim();
      const rawSess = window.localStorage.getItem(CUSTOMER_STORAGE_KEY);
      if (rawSess) {
        const parsed = JSON.parse(rawSess) as StoreCustomerSession;
        const custPin = parsed?.customer?.default_pincode?.trim() || '';
        if (/^\d{6}$/.test(custPin)) return custPin;
      }
      return '';
    } catch {
      return '';
    }
  });
  const [pincodeDraft, setPincodeDraft] = useState<string>(savedPincode);
  const [pincodePopoverOpen, setPincodePopoverOpen] = useState<boolean>(false);
  const [cart, setCart] = useState<StoreCartItem[]>(() => {
    try {
      const raw = window.localStorage.getItem(CART_STORAGE_KEY);
      return raw ? (JSON.parse(raw) as StoreCartItem[]) : [];
    } catch {
      return [];
    }
  });
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [recoveryToken, setRecoveryToken] = useState<string | null>(null);
  const [cartOpen, setCartOpen] = useState(false);
  const [bannerMessage, setBannerMessage] = useState<string | null>(null);
  const [announcementDismissed, setAnnouncementDismissed] = useState(false);

  const [profileTabQuery, setProfileTabQuery] = useState<'overview' | 'saved' | 'orders' | 'quotations' | 'profile' | 'security'>('overview');

  const applyQueryFiltersFromLocation = useCallback((rawPathWithSearch: string) => {
    try {
      const url = new URL(rawPathWithSearch, 'https://decorbiz.local');
      const cleanPath = url.pathname.replace(/\/+$/, '') || '/';
      if (cleanPath === '/catalogue') {
        const qLine = url.searchParams.get('line');
        const qCat = url.searchParams.get('category');
        const qBrand = url.searchParams.get('brand');
        const qSearch = url.searchParams.get('q');
        if (qLine !== null) {
          setLineFilter(qLine || 'all');
        }
        if (qCat !== null) {
          setCategoryFilter(qCat || 'all');
        }
        if (qBrand !== null) {
          setBrandFilter(qBrand || 'all');
        }
        if (qSearch !== null) {
          setSearchQuery(qSearch);
        }
      } else if (cleanPath === '/profile') {
        const qTab = url.searchParams.get('tab');
        if (
          qTab === 'saved' ||
          qTab === 'orders' ||
          qTab === 'quotations' ||
          qTab === 'profile' ||
          qTab === 'security' ||
          qTab === 'overview'
        ) {
          setProfileTabQuery(qTab);
        } else {
          setProfileTabQuery('overview');
        }
      }
      setRoute(parseStorePath(url.pathname));
    } catch {
      setRoute(parseStorePath(rawPathWithSearch));
    }
  }, []);

  const navigate = useCallback(
    (path: string) => {
      setMoreSheetOpen(false);
      setNotificationsOpen(false);
      setMobileSearchFocused(false);
      if (typeof window !== 'undefined') {
        window.history.pushState({}, '', path);
        applyQueryFiltersFromLocation(path);
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    },
    [applyQueryFiltersFromLocation]
  );

  useEffect(() => {
    if (typeof window !== 'undefined' && window.location.search) {
      applyQueryFiltersFromLocation(`${window.location.pathname}${window.location.search}`);
    }
    const onPop = () => {
      applyQueryFiltersFromLocation(`${window.location.pathname}${window.location.search}`);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [applyQueryFiltersFromLocation]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const checkRecovery = () => {
      const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
      const queryParams = new URLSearchParams(window.location.search);
      const token = hashParams.get('access_token') || queryParams.get('access_token');
      const linkType = hashParams.get('type') || queryParams.get('type');
      if (token && linkType === 'recovery') {
        setRecoveryToken(token);
        setAuthModalOpen(true);
      }
    };
    checkRecovery();
    window.addEventListener('hashchange', checkRecovery);
    return () => window.removeEventListener('hashchange', checkRecovery);
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(cart));
    } catch {
      // ignore storage quota errors
    }
  }, [cart]);

  useEffect(() => {
    try {
      if (customerSession) {
        window.localStorage.setItem(CUSTOMER_STORAGE_KEY, JSON.stringify(customerSession));
      } else {
        window.localStorage.removeItem(CUSTOMER_STORAGE_KEY);
      }
    } catch {
      // ignore
    }
  }, [customerSession]);

  useEffect(() => {
    setPincodeDraft(savedPincode);
    try {
      if (savedPincode) {
        window.localStorage.setItem(STORE_PINCODE_STORAGE_KEY, savedPincode);
      } else {
        window.localStorage.removeItem(STORE_PINCODE_STORAGE_KEY);
      }
    } catch {
      // ignore
    }
  }, [savedPincode]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORE_COMPARE_STORAGE_KEY, JSON.stringify(compareIds));
    } catch {
      // ignore
    }
  }, [compareIds]);

  const loadStoreData = useCallback(async () => {
    setLoadingCatalogue(true);
    setLoadError(null);
    try {
      const [cfgRes, catRes] = await Promise.all([
        fetch('/api/store/config'),
        fetch(`/api/store/catalogue?limit=${CATALOGUE_API_PAGE_SIZE}&offset=0`),
      ]);
      if (cfgRes.ok) {
        const cfgData = (await cfgRes.json()) as StoreConfigPayload;
        setConfig(cfgData);
        try {
          window.localStorage.setItem(
            STORE_BRANDING_CACHE_KEY,
            JSON.stringify({
              storeName: cfgData.storeName || '',
              phone: cfgData.phone || null,
              email: cfgData.email || null,
              address: cfgData.address || null,
              logoUrl: cfgData.logoUrl || null,
              gstRegistered: Boolean(cfgData.gstRegistered),
            })
          );
        } catch {
          // ignore storage quota errors
        }
        if (typeof document !== 'undefined' && cfgData.storeName) {
          document.title = `${cfgData.storeName} — Tiles, Sanitaryware & Bath Fittings`;
        }
      } else {
        setConfig((prev) => ({ ...prev, storeName: prev.storeName || 'RV Tiles & Decor' }));
      }
      if (!catRes.ok) {
        throw new Error(`Catalogue request failed (${catRes.status})`);
      }
      const catData = (await catRes.json()) as {
        enabled: boolean;
        items: PublishedStoreItemRecord[];
        total?: number;
      };
      const initialItems = catData.items || [];
      setItems(initialItems);
      setCatalogueTotal(
        typeof catData.total === 'number' && Number.isFinite(catData.total)
          ? catData.total
          : initialItems.length
      );
      setVisibleLimit(CATALOGUE_DISPLAY_STEP);
    } catch (err) {
      console.warn('Failed to load storefront data:', err);
      setConfig((prev) => ({ ...prev, storeName: prev.storeName || 'RV Tiles & Decor' }));
      setLoadError('Unable to load the showroom catalogue right now. Please try again.');
    } finally {
      setConfigLoaded(true);
      setLoadingCatalogue(false);
    }
  }, []);

  useEffect(() => {
    void loadStoreData();
  }, [loadStoreData]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (!configLoaded && !config.storeName) return;
    const baseName = config.storeName || 'RV Tiles & Decor';
    let pageTitle = `${baseName} — Tiles, Sanitaryware & Bath Fittings`;
    let pageDesc = `Shop curated architectural tiles, slabs, sanitaryware, and solid brass faucets from ${baseName}.`;

    if (route.view === 'catalogue') {
      pageTitle = `Catalogue — ${baseName}`;
    } else if (route.view === 'brands') {
      pageTitle = `Brands & Collections — ${baseName}`;
    } else if (route.view === 'calculator') {
      pageTitle = `Room Tile Calculator & Project BOQ — ${baseName}`;
    } else if (route.view === 'compare') {
      pageTitle = `Compare Products — ${baseName}`;
    } else if (route.view === 'wishlist') {
      pageTitle = `Saved Wishlist — ${baseName}`;
    } else if (route.view === 'orders') {
      pageTitle = `My Orders — ${baseName}`;
    } else if (route.view === 'orderDetail') {
      pageTitle = `Order ${route.orderNumber} — ${baseName}`;
    } else if (route.view === 'profile') {
      pageTitle = `My Profile & Account — ${baseName}`;
    } else if (route.view === 'page') {
      const pg = (config.pages || []).find((p) => p.slug === route.slug);
      if (pg) {
        pageTitle = `${pg.title} — ${baseName}`;
        pageDesc = pg.content.slice(0, 160);
      }
    }
    if (route.view !== 'product') {
      document.title = pageTitle;
      const metaDesc = document.querySelector('meta[name="description"]');
      if (metaDesc) metaDesc.setAttribute('content', pageDesc);
    }
  }, [route, configLoaded, config.storeName, config.pages]);

  useEffect(() => {
    if (!customerSession?.access_token) {
      setWishlistIds([]);
      return;
    }
    fetch('/api/store/wishlist', {
      headers: { Authorization: `Bearer ${customerSession.access_token}` },
    })
      .then((res) => (res.ok ? res.json() : { wishlist: [] }))
      .then((data: { wishlist?: Array<{ item_id: string }> }) => {
        setWishlistIds((data.wishlist || []).map((w) => w.item_id));
      })
      .catch((err) => {
        console.warn('Failed to load wishlist:', err);
        setWishlistIds([]);
      });
  }, [customerSession?.access_token]);

  const facets = useMemo(() => extractStoreFilterFacets(items), [items]);
  const lineCounts = useMemo(() => {
    const counts: Record<string, number> = {
      all: items.length,
      tiles_slabs: 0,
      sanitaryware: 0,
      faucets_cp: 0,
      bathware: 0,
      tile_adhesive: 0,
      other_general: 0,
    };
    for (const item of items) {
      counts[item.product_line] = (counts[item.product_line] || 0) + 1;
      if (item.product_line === 'sanitaryware' || item.product_line === 'faucets_cp') {
        counts.bathware += 1;
      }
    }
    return counts;
  }, [items]);

  const filteredItems = useMemo(
    () =>
      filterStoreProducts(items, {
        productLine: lineFilter,
        categoryId: categoryFilter,
        brandId: brandFilter,
        size: sizeFilter,
        finish: finishFilter,
        shade: shadeFilter,
        minPrice: minPrice ? Number(minPrice) : null,
        maxPrice: maxPrice ? Number(maxPrice) : null,
        inStockOnly,
        query: searchQuery,
        sort: sortBy,
      }),
    [items, lineFilter, categoryFilter, brandFilter, sizeFilter, finishFilter, shadeFilter, minPrice, maxPrice, inStockOnly, searchQuery, sortBy]
  );

  const allCollectionsSearchCount = useMemo(
    () => (searchQuery.trim() ? filterStoreProducts(items, { query: searchQuery }).length : items.length),
    [items, searchQuery]
  );

  useEffect(() => {
    setVisibleLimit(CATALOGUE_DISPLAY_STEP);
  }, [lineFilter, categoryFilter, brandFilter, sizeFilter, finishFilter, shadeFilter, minPrice, maxPrice, inStockOnly, searchQuery, sortBy]);

  const visibleItems = useMemo(
    () => filteredItems.slice(0, visibleLimit),
    [filteredItems, visibleLimit]
  );

  const handleLoadMoreCatalogue = useCallback(async () => {
    const nextLimit = visibleLimit + CATALOGUE_DISPLAY_STEP;
    setVisibleLimit(nextLimit);
    if (items.length < catalogueTotal && nextLimit >= items.length && !loadingMoreCatalogue) {
      setLoadingMoreCatalogue(true);
      try {
        const res = await fetch(
          `/api/store/catalogue?limit=${CATALOGUE_API_PAGE_SIZE}&offset=${items.length}`
        );
        if (res.ok) {
          const data = (await res.json()) as {
            items?: PublishedStoreItemRecord[];
            total?: number;
          };
          const incoming = data.items || [];
          setItems((prev) => {
            const seen = new Set(prev.map((x) => x.id));
            const uniqueNew = incoming.filter((x) => !seen.has(x.id));
            return [...prev, ...uniqueNew];
          });
          if (typeof data.total === 'number' && Number.isFinite(data.total)) {
            setCatalogueTotal(data.total);
          }
        }
      } catch (err) {
        console.warn('Failed to load more catalogue items:', err);
      } finally {
        setLoadingMoreCatalogue(false);
      }
    }
  }, [visibleLimit, items.length, catalogueTotal, loadingMoreCatalogue]);

  const handleToggleWishlist = async (itemId: string) => {
    if (!customerSession) {
      setAuthModalOpen(true);
      return;
    }
    const exists = wishlistIds.includes(itemId);
    const revert = () =>
      setWishlistIds((prev) =>
        exists ? (prev.includes(itemId) ? prev : [...prev, itemId]) : prev.filter((id) => id !== itemId)
      );
    setWishlistIds((prev) => (exists ? prev.filter((id) => id !== itemId) : [...prev, itemId]));
    try {
      const res = exists
        ? await fetch(`/api/store/wishlist/${itemId}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${customerSession.access_token}` },
          })
        : await fetch('/api/store/wishlist', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${customerSession.access_token}`,
            },
            body: JSON.stringify({ itemId }),
          });
      if (res.status === 401 || res.status === 403) {
        revert();
        setCustomerSession(null);
        setAuthModalOpen(true);
        setBannerMessage('Please sign in again to update your wishlist.');
        return;
      }
      if (!res.ok) {
        revert();
        console.warn('Wishlist update failed:', res.status);
      }
    } catch (err) {
      revert();
      console.warn('Wishlist update failed:', err);
    }
  };

  const handleAddToCart = (line: StoreCartItem) => {
    setCart((prev) => mergeStoreCartItems(prev, line));
  };

  const handleToggleCompare = (itemId: string) => {
    setCompareIds((prev) => {
      if (prev.includes(itemId)) {
        return prev.filter((id) => id !== itemId);
      }
      if (prev.length >= 4) {
        setBannerMessage('You can compare up to 4 products at a time. Open Compare to remove one first.');
        return prev;
      }
      return [...prev, itemId];
    });
  };

  const handleOrderComplete = (order: StoreOrderRecord) => {
    setCartOpen(false);
    setBannerMessage(`Order ${order.order_number} confirmed! Track status updates below.`);
    navigate('/orders');
    void loadStoreData();
  };

  const showcaseCards = useMemo(() => {
    const raw =
      config.customCategories && config.customCategories.length > 0
        ? config.customCategories
        : DEFAULT_SHOWCASE_CATEGORIES;
    return raw.filter((c) => c.is_active !== false);
  }, [config.customCategories]);

  const brandFilterOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const b of config.brands || []) {
      map.set(b.id, b.name);
    }
    for (const it of items) {
      if (it.brand_id && it.brand_name && !map.has(it.brand_id)) {
        map.set(it.brand_id, it.brand_name);
      }
    }
    return Array.from(map.entries())
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [config.brands, items]);

  const activeCategoryName = useMemo(() => {
    if (categoryFilter === 'all') return null;
    return (config.categories || []).find((c) => c.id === categoryFilter)?.name || null;
  }, [categoryFilter, config.categories]);

  const activeBrandName = useMemo(() => {
    if (brandFilter === 'all') return null;
    return brandFilterOptions.find((b) => b.id === brandFilter)?.name || null;
  }, [brandFilter, brandFilterOptions]);

  const headerMatchedZone = useMemo(
    () => (savedPincode.length === 6 ? matchDeliveryZone(config.zones || [], { pincode: savedPincode }) : null),
    [savedPincode, config.zones]
  );

  const bagCount = cart.length;
  const cartSubtotalEstimate = useMemo(
    () => cart.reduce((sum, line) => sum + Number(line.unitPrice || 0) * Number(line.baseQty || 0), 0),
    [cart]
  );

  return (
    <div className="min-h-screen bg-[#FAF9F6] text-stone-900 flex flex-col">
      {config.announcementEnabled && config.announcementText && !announcementDismissed && (
        <div className="hidden md:flex bg-stone-900 text-stone-100 text-xs py-2 px-4 items-center justify-center gap-3">
          <span className="truncate">{config.announcementText}</span>
          <button
            type="button"
            onClick={() => setAnnouncementDismissed(true)}
            aria-label="Dismiss announcement"
            className="text-stone-300 hover:text-white shrink-0"
          >
            <IconX size={14} />
          </button>
        </div>
      )}

      {/* Top Header Bar: Clean 3-Slot Mobile Header (Logo, Search, Notification) & Desktop 3-Zone Header */}
      <header className="sticky top-0 z-40 border-b border-stone-200/80 bg-[#FAF9F6]/95 backdrop-blur-md">
        {/* Mobile & Smaller Devices Header (< md): ONLY Logo (branding), Search & Notification */}
        <div className="md:hidden relative">
          <div className="h-14 px-3 flex items-center justify-between gap-2.5">
            <button
              type="button"
              onClick={() => navigate('/')}
              className="flex items-center gap-2 text-left min-w-0 shrink-0 max-w-[132px]"
            >
              <img
                src={config.logoUrl || `${import.meta.env.BASE_URL}logo.png`}
                alt={config.storeName || 'DecorBiz'}
                width={32}
                height={32}
                decoding="async"
                referrerPolicy="no-referrer"
                className="h-8 w-8 rounded-lg object-cover border border-stone-200 bg-white shrink-0"
              />
              {config.storeName ? (
                <span className="text-sm font-bold tracking-tight text-stone-900 truncate">
                  {config.storeName}
                </span>
              ) : !configLoaded ? (
                <span className="h-4 w-20 rounded bg-stone-200 animate-pulse inline-block" aria-label="Loading showroom" />
              ) : (
                <span className="text-sm font-bold tracking-tight text-stone-900 truncate">
                  RV Tiles &amp; Decor
                </span>
              )}
            </button>

            <div className="flex-1 min-w-0 relative">
              <IconSearch size={14} className="absolute left-2.5 top-2.5 text-stone-400 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onFocus={() => setMobileSearchFocused(true)}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  if (route.view !== 'home' && route.view !== 'catalogue') navigate('/catalogue');
                }}
                placeholder="Search tiles, brass..."
                aria-label="Search showroom products"
                className="w-full h-9 pl-8 pr-2.5 rounded-lg border border-stone-300 bg-white text-xs text-stone-900 focus:outline-none focus:ring-2 focus:ring-stone-800"
              />
            </div>

            <button
              type="button"
              onClick={() => {
                setMoreSheetOpen(false);
                setMobileSearchFocused(false);
                setNotificationsOpen(true);
              }}
              aria-label={
                unreadNotifications > 0
                  ? `Notifications (${unreadNotifications} unread)`
                  : 'Notifications and offers'
              }
              className="relative min-h-11 min-w-11 rounded-lg border border-stone-200 bg-white hover:bg-stone-100 text-stone-800 inline-flex items-center justify-center shrink-0"
            >
              <IconBell size={18} />
              {unreadNotifications > 0 && (
                <span className="absolute top-1.5 right-1.5 min-w-4 h-4 px-1 rounded-full bg-stone-900 text-white text-[10px] font-bold leading-4 text-center tabular-nums">
                  {unreadNotifications > 9 ? '9+' : unreadNotifications}
                </span>
              )}
            </button>
          </div>

          {/* Mobile Quick Search Suggestions Popover */}
          {mobileSearchFocused && (
            <div className="border-t border-stone-200 bg-white px-3 py-2.5 space-y-2 shadow-sm">
              <div className="flex items-center justify-between gap-2 text-[11px] text-stone-500">
                <span className="font-medium">Quick search &amp; filters</span>
                <button
                  type="button"
                  onClick={() => setMobileSearchFocused(false)}
                  className="text-stone-700 font-semibold"
                >
                  Done
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {QUICK_SEARCH_CHIPS.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => {
                      setSearchQuery(chip);
                      setMobileSearchFocused(false);
                      navigate('/catalogue');
                    }}
                    className="h-8 px-2.5 rounded-lg border border-stone-200 bg-stone-50 hover:bg-stone-100 text-xs font-medium text-stone-800"
                  >
                    {chip}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    setInStockOnly((v) => !v);
                    setMobileSearchFocused(false);
                    navigate('/catalogue');
                  }}
                  className={`h-8 px-2.5 rounded-lg border text-xs font-medium ${
                    inStockOnly
                      ? 'border-stone-900 bg-stone-900 text-white'
                      : 'border-stone-200 bg-stone-50 text-stone-800'
                  }`}
                >
                  In Stock Only
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Desktop Header (>= md) */}
        <div className="hidden md:flex max-w-7xl mx-auto h-16 px-6 lg:px-8 items-center justify-between gap-4">
          <div className="flex items-center gap-6 min-w-0">
            <button
              type="button"
              onClick={() => navigate('/')}
              className="flex items-center gap-2 text-left min-w-0 min-h-10 py-1"
            >
              <img
                src={config.logoUrl || `${import.meta.env.BASE_URL}logo.png`}
                alt={config.storeName || 'DecorBiz'}
                width={32}
                height={32}
                decoding="async"
                referrerPolicy="no-referrer"
                className="h-8 w-8 rounded-lg object-cover border border-stone-200 bg-white shrink-0"
              />
              {config.storeName ? (
                <span className="text-base font-bold tracking-tight text-stone-900 truncate max-w-[220px] lg:max-w-none">
                  {config.storeName}
                </span>
              ) : !configLoaded ? (
                <span className="h-4 w-32 rounded bg-stone-200 animate-pulse inline-block" aria-label="Loading showroom" />
              ) : (
                <span className="text-base font-bold tracking-tight text-stone-900 truncate">
                  RV Tiles &amp; Decor
                </span>
              )}
            </button>

            <nav aria-label="Primary navigation" className="flex items-center gap-4 text-xs font-medium text-stone-600">
              <button
                type="button"
                onClick={() => {
                  setLineFilter('all');
                  setCategoryFilter('all');
                  setBrandFilter('all');
                  navigate('/catalogue');
                }}
                aria-current={route.view === 'catalogue' ? 'page' : undefined}
                className={`py-2 px-1 inline-flex items-center hover:text-stone-900 transition-colors whitespace-nowrap shrink-0 ${
                  route.view === 'catalogue' ? 'text-stone-900 font-semibold' : ''
                }`}
              >
                Catalogue
              </button>
              <button
                type="button"
                onClick={() => navigate('/brands')}
                aria-current={route.view === 'brands' ? 'page' : undefined}
                className={`py-2 px-1 inline-flex items-center hover:text-stone-900 transition-colors whitespace-nowrap shrink-0 ${
                  route.view === 'brands' ? 'text-stone-900 font-semibold' : ''
                }`}
              >
                Brands
              </button>
              <button
                type="button"
                onClick={() => navigate('/calculator')}
                aria-current={route.view === 'calculator' ? 'page' : undefined}
                className={`py-2 px-1 inline-flex items-center hover:text-stone-900 transition-colors whitespace-nowrap shrink-0 ${
                  route.view === 'calculator' ? 'text-stone-900 font-semibold' : ''
                }`}
              >
                Calculator
              </button>
              <button
                type="button"
                onClick={() => navigate('/orders')}
                aria-current={route.view === 'orders' || route.view === 'orderDetail' ? 'page' : undefined}
                className={`py-2 px-1 inline-flex items-center hover:text-stone-900 transition-colors whitespace-nowrap shrink-0 ${
                  route.view === 'orders' || route.view === 'orderDetail' ? 'text-stone-900 font-semibold' : ''
                }`}
              >
                My Orders
              </button>
            </nav>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="relative w-44 lg:w-52">
              <IconSearch size={14} className="absolute left-3 top-2.5 text-stone-400" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  if (route.view !== 'home' && route.view !== 'catalogue') navigate('/catalogue');
                }}
                placeholder="Search tiles, finishes..."
                aria-label="Search products"
                className="w-full h-9 pl-8 pr-3 rounded-lg border border-stone-300 bg-white text-xs text-stone-900 focus:outline-none focus:ring-2 focus:ring-stone-800"
              />
            </div>

            <button
              type="button"
              onClick={() => setPincodePopoverOpen((v) => !v)}
              aria-label="Delivery pin-code serviceability pre-checker"
              aria-expanded={pincodePopoverOpen}
              className="h-9 px-2.5 rounded-lg border border-stone-200 bg-white hover:bg-stone-100 text-stone-700 inline-flex items-center gap-1.5 text-xs font-medium shrink-0 whitespace-nowrap"
            >
              <IconMapPin size={15} className={headerMatchedZone ? 'text-emerald-700' : 'text-stone-500'} />
              <span className="hidden xl:inline tabular-nums">
                {savedPincode.length === 6
                  ? headerMatchedZone
                    ? `${savedPincode} · ${headerMatchedZone.estimated_days}d`
                    : `${savedPincode} · Check`
                  : 'Pin Code'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setNotificationsOpen(true)}
              aria-label="Notifications and offers"
              className="relative h-9 px-2.5 rounded-lg border border-stone-200 bg-white hover:bg-stone-100 text-stone-700 inline-flex items-center justify-center gap-1 text-xs font-medium shrink-0"
            >
              <IconBell size={15} />
              {unreadNotifications > 0 && (
                <span className="tabular-nums text-[11px] font-bold text-stone-900">{unreadNotifications}</span>
              )}
            </button>

            <button
              type="button"
              onClick={() => navigate('/compare')}
              aria-label="Compare products"
              aria-current={route.view === 'compare' ? 'page' : undefined}
              className="h-9 px-2.5 rounded-lg border border-stone-200 bg-white hover:bg-stone-100 text-stone-700 inline-flex items-center justify-center gap-1 text-xs font-medium shrink-0"
            >
              <IconScale size={15} />
              <span className="hidden lg:inline tabular-nums">{compareIds.length}</span>
            </button>

            <button
              type="button"
              onClick={() => navigate('/wishlist')}
              aria-label="Wishlist"
              aria-current={route.view === 'wishlist' ? 'page' : undefined}
              className="h-9 px-2.5 rounded-lg border border-stone-200 bg-white hover:bg-stone-100 text-stone-700 inline-flex items-center justify-center gap-1 text-xs font-medium shrink-0"
            >
              <IconHeart size={15} />
              <span className="hidden lg:inline tabular-nums">{wishlistIds.length}</span>
            </button>

            <button
              type="button"
              onClick={() => (customerSession ? navigate('/profile') : setAuthModalOpen(true))}
              aria-label={customerSession ? 'Customer profile and account' : 'Sign In'}
              aria-current={route.view === 'profile' ? 'page' : undefined}
              className="h-9 px-3 rounded-lg border border-stone-200 bg-white hover:bg-stone-100 text-stone-800 inline-flex items-center justify-center gap-1.5 text-xs font-medium shrink-0 whitespace-nowrap"
            >
              <IconUser size={15} />
              <span>{customerSession ? customerSession.customer.full_name.split(' ')[0] : 'Sign In'}</span>
            </button>

            <button
              type="button"
              onClick={() => setCartOpen(true)}
              className="h-9 px-3.5 rounded-lg bg-stone-900 hover:bg-stone-800 text-white inline-flex items-center gap-2 text-xs font-semibold whitespace-nowrap shrink-0"
            >
              <IconShoppingBag size={15} />
              <span className="tabular-nums">Bag ({bagCount})</span>
            </button>
          </div>
        </div>

        {/* Inline Header Pin-Code Serviceability Pre-Checker Panel (Desktop) */}
        {pincodePopoverOpen && (
          <div className="hidden md:block border-t border-stone-200 bg-white px-4 py-3">
            <div className="max-w-7xl mx-auto flex flex-row items-center justify-between gap-3 text-xs">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const clean = pincodeDraft.replace(/\D/g, '').slice(0, 6);
                  setPincodeDraft(clean);
                  if (clean.length === 6) {
                    setSavedPincode(clean);
                  }
                }}
                className="flex flex-wrap items-center gap-2"
              >
                <label htmlFor="header-pincode-input" className="font-semibold text-stone-800">
                  Check Delivery Pin Code:
                </label>
                <input
                  id="header-pincode-input"
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={pincodeDraft}
                  onChange={(e) => {
                    const clean = e.target.value.replace(/\D/g, '').slice(0, 6);
                    setPincodeDraft(clean);
                    if (clean.length === 6) setSavedPincode(clean);
                  }}
                  placeholder="6-digit PIN"
                  className="h-8 w-28 px-2.5 rounded-lg border border-stone-300 text-xs tabular-nums"
                />
                <button
                  type="submit"
                  className="h-8 px-3 rounded-lg bg-stone-900 hover:bg-stone-800 text-white font-semibold"
                >
                  Check
                </button>
                {savedPincode && (
                  <button
                    type="button"
                    onClick={() => {
                      setSavedPincode('');
                      setPincodeDraft('');
                    }}
                    className="text-stone-500 hover:text-stone-900 underline"
                  >
                    Clear
                  </button>
                )}
              </form>

              <div className="flex items-center justify-between gap-3">
                {savedPincode.length === 6 ? (
                  headerMatchedZone ? (
                    <span className="text-emerald-800 font-medium tabular-nums">
                      Serviceable · {headerMatchedZone.zone_name} ·{' '}
                      {Number(headerMatchedZone.delivery_charge || 0) === 0
                        ? 'Free Delivery'
                        : `${formatInr(headerMatchedZone.delivery_charge)} delivery`}{' '}
                      · Est. {headerMatchedZone.estimated_days} day(s)
                    </span>
                  ) : (
                    <span className="text-amber-800 font-medium">
                      Pin {savedPincode} is outside own-vehicle dispatch zones.
                      {config.pickupEnabled ? ' Showroom pickup available.' : ''}
                    </span>
                  )
                ) : (
                  <span className="text-stone-500">
                    Enter your 6-digit PIN to see delivery fees and lead time across product pages.
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setPincodePopoverOpen(false)}
                  aria-label="Close pin-code checker"
                  className="text-stone-400 hover:text-stone-800"
                >
                  <IconX size={15} />
                </button>
              </div>
            </div>
          </div>
        )}
      </header>

      {bannerMessage && (
        <div className="bg-emerald-900 text-emerald-50 text-xs py-2.5 px-4 text-center flex items-center justify-center gap-3">
          <span>{bannerMessage}</span>
          <button
            type="button"
            onClick={() => setBannerMessage(null)}
            className="underline text-emerald-200"
          >
            Dismiss
          </button>
        </div>
      )}

      {!config.onlineStoreEnabled ? (
        <main className="flex-1 max-w-2xl mx-auto px-4 py-24 text-center space-y-3">
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-stone-500 tabular-nums">404</p>
          <h1 className="text-3xl font-bold text-stone-900">Page Not Found</h1>
          <p className="text-sm text-stone-600">
            The public storefront is currently disabled and not available at this address.
          </p>
        </main>
      ) : (
        <main className="flex-1">
          {route.view === 'product' ? (
            (() => {
              const pdpItem = items.find((i) => i.online_slug === route.slug || i.id === route.slug) || null;
              return (
                <StoreProductDetail
                  slugOrId={route.slug}
                  initialItem={pdpItem}
                  items={items}
                  zones={config.zones}
                  defaultPincode={savedPincode}
                  onPincodeChange={(pin) => setSavedPincode(pin)}
                  pickupEnabled={config.pickupEnabled}
                  customerSession={customerSession}
                  wishlisted={Boolean(pdpItem && wishlistIds.includes(pdpItem.id))}
                  compared={Boolean(pdpItem && compareIds.includes(pdpItem.id))}
                  onToggleWishlist={handleToggleWishlist}
                  onToggleCompare={handleToggleCompare}
                  onAddToCart={handleAddToCart}
                  onOpenProductSlug={(slug) => navigate(`/product/${encodeURIComponent(slug)}`)}
                  onBack={() => navigate('/catalogue')}
                  onRequireAuth={() => setAuthModalOpen(true)}
                />
              );
            })()
          ) : route.view === 'brands' ? (
            <StoreBrandsDirectoryView
              brands={config.brands || []}
              items={items}
              onSelectBrand={(brandId) => {
                setBrandFilter(brandId);
                setLineFilter('all');
                setCategoryFilter('all');
                navigate('/catalogue');
              }}
              onSelectLine={(line) => {
                setBrandFilter('all');
                setCategoryFilter('all');
                setLineFilter(line);
                navigate('/catalogue');
              }}
              onOpenProduct={(slug) => navigate(`/product/${encodeURIComponent(slug)}`)}
              onBackToCatalogue={() => navigate('/catalogue')}
            />
          ) : route.view === 'calculator' ? (
            <StoreRoomCalculatorView
              items={items}
              customerSession={customerSession}
              onAddMultipleToCart={(lines) => {
                setCart((prev) => lines.reduce((acc, l) => mergeStoreCartItems(acc, l), prev));
                setCartOpen(true);
              }}
              onOpenProduct={(slug) => navigate(`/product/${encodeURIComponent(slug)}`)}
              onRequireAuth={() => setAuthModalOpen(true)}
              onBackToCatalogue={() => navigate('/catalogue')}
            />
          ) : route.view === 'compare' ? (
            <StoreCompareView
              items={items}
              compareIds={compareIds}
              onRemoveCompare={(id) => setCompareIds((prev) => prev.filter((x) => x !== id))}
              onClearCompare={() => setCompareIds([])}
              onAddToCart={(line) => {
                handleAddToCart(line);
                setCartOpen(true);
              }}
              onOpenProduct={(slug) => navigate(`/product/${encodeURIComponent(slug)}`)}
              onBrowseCatalogue={() => navigate('/catalogue')}
            />
          ) : route.view === 'orderDetail' ? (
            <StoreOrderDetailView
              orderNumber={route.orderNumber}
              config={config}
              items={items}
              customerSession={customerSession}
              onBackToOrders={() => navigate('/orders')}
              onOpenProduct={(slug) => navigate(`/product/${encodeURIComponent(slug)}`)}
              onReorderItems={(lines) => {
                setCart((prev) => lines.reduce((acc, l) => mergeStoreCartItems(acc, l), prev));
                setCartOpen(true);
              }}
              onRequireAuth={() => setAuthModalOpen(true)}
            />
          ) : route.view === 'wishlist' ? (
            <StoreWishlistView
              items={items}
              wishlistIds={wishlistIds}
              onRemove={(id) => void handleToggleWishlist(id)}
              onOpenProduct={(slug) => navigate(`/product/${encodeURIComponent(slug)}`)}
              onAddToCart={(line) => {
                handleAddToCart(line);
                setCartOpen(true);
              }}
              onBrowseCatalogue={() => {
                setLineFilter('all');
                setCategoryFilter('all');
                setBrandFilter('all');
                navigate('/catalogue');
              }}
            />
          ) : route.view === 'orders' || route.view === 'profile' ? (
            <StoreOrdersView
              customerSession={customerSession}
              initialTab={route.view === 'profile' ? profileTabQuery : 'orders'}
              config={config}
              items={items}
              wishlistIds={wishlistIds}
              onOpenWishlist={() => navigate('/wishlist')}
              onRemoveWishlist={(id) => void handleToggleWishlist(id)}
              onOpenProduct={(slug) => navigate(`/product/${encodeURIComponent(slug)}`)}
              onAddToCart={(line) => {
                handleAddToCart(line);
                setCartOpen(true);
              }}
              onOpenOrderDetail={(orderNumber) => navigate(`/orders/${encodeURIComponent(orderNumber)}`)}
              onBrowseCatalogue={() => {
                setLineFilter('all');
                setCategoryFilter('all');
                setBrandFilter('all');
                navigate('/catalogue');
              }}
              onReorderItems={(lines) => {
                setCart((prev) => lines.reduce((acc, l) => mergeStoreCartItems(acc, l), prev));
                setCartOpen(true);
              }}
              onRequireAuth={() => setAuthModalOpen(true)}
              onSignOut={() => setCustomerSession(null)}
              onSessionUpdate={(next) => setCustomerSession(next)}
            />
          ) : route.view === 'page' ? (
            (() => {
              const page = (config.pages || []).find((p) => p.slug === route.slug);
              return (
                <div className="max-w-3xl mx-auto px-4 py-12 space-y-4">
                  <h1 className="text-3xl font-bold text-stone-900">{page?.title || 'Showroom Information'}</h1>
                  <div className="prose prose-stone max-w-none text-sm leading-relaxed text-stone-700 whitespace-pre-line">
                    {page?.content || 'Information page not found.'}
                  </div>
                </div>
              );
            })()
          ) : (
            <>
              {/* Hero Multi-Banner Carousel on Home View */}
              {route.view === 'home' && (
                <>
                  <StoreHeroCarousel
                    banners={config.banners || []}
                    heroAutoplay={config.heroAutoplay}
                    heroIntervalMs={config.heroIntervalMs}
                    heroEyebrow={config.heroEyebrow}
                    onNavigate={navigate}
                  />

                  {/* Showcase Categories Bento Strip (Configurable from ERP Online Store) */}
                  {showcaseCards.length > 0 && (
                    <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-5">
                      {(config.categorySectionTitle || config.categorySectionSubtitle) && (
                        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
                          <div>
                            {config.categorySectionTitle && (
                              <h2 className="text-xl sm:text-2xl font-bold text-stone-900">
                                {config.categorySectionTitle}
                              </h2>
                            )}
                            {config.categorySectionSubtitle && (
                              <p className="text-xs sm:text-sm text-stone-600 mt-0.5">
                                {config.categorySectionSubtitle}
                              </p>
                            )}
                          </div>
                        </div>
                      )}

                      {!configLoaded && loadingCatalogue ? (
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-5" aria-label="Loading collections">
                          {[1, 2, 3].map((n) => (
                            <div
                              key={n}
                              className="aspect-[4/3] rounded-2xl border border-stone-200 bg-stone-200 animate-pulse p-5 flex flex-col justify-end gap-2"
                            >
                              <div className="h-5 w-40 rounded bg-stone-300" />
                              <div className="h-3.5 w-52 rounded bg-stone-300" />
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-5">
                          {showcaseCards.map((cat) => {
                            const catImage = cat.image_file_id
                              ? `/api/store/files/${cat.image_file_id}`
                              : LINE_FALLBACK_IMAGES[cat.product_line] || STORE_HERO_DEFAULT_IMAGE;
                            const catCount = cat.category_id
                              ? items.filter((it) => it.category_id === cat.category_id).length
                              : lineCounts[cat.product_line] || 0;
                            return (
                              <button
                                key={cat.id}
                                type="button"
                                onClick={() => {
                                  if (cat.cta_link) {
                                    navigate(resolveSafeStorePath(cat.cta_link, '/catalogue'));
                                  } else if (cat.category_id) {
                                    setCategoryFilter(cat.category_id);
                                    setLineFilter('all');
                                    navigate('/catalogue');
                                  } else {
                                    setCategoryFilter('all');
                                    setLineFilter(cat.product_line || 'all');
                                    navigate('/catalogue');
                                  }
                                }}
                                className="group relative aspect-[4/3] rounded-2xl overflow-hidden border border-stone-200 text-left bg-stone-100"
                              >
                                <StoreImage
                                  src={catImage}
                                  fallbackSrc={LINE_FALLBACK_IMAGES[cat.product_line] || STORE_HERO_DEFAULT_IMAGE}
                                  alt={cat.title}
                                  width={600}
                                  height={450}
                                  className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                                />
                                <div className="absolute inset-0 bg-gradient-to-t from-stone-950/85 via-stone-950/25 to-transparent p-5 flex flex-col justify-end text-white">
                                  <h3 className="text-lg font-bold">{cat.title}</h3>
                                  <div className="flex items-center justify-between gap-2 text-xs text-stone-200 mt-0.5">
                                    <span className="truncate">{cat.subtitle}</span>
                                    {items.length > 0 && (
                                      <span className="text-[11px] font-medium text-stone-300 tabular-nums shrink-0">
                                        {catCount} {catCount === 1 ? 'item' : 'items'}
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </section>
                  )}
                </>
              )}

              {/* Catalogue + Filterable Grid */}
              <section className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-stone-200 pb-4">
                  <div>
                    {route.view === 'catalogue' ? (
                      <h1 className="text-2xl font-bold text-stone-900">
                        {activeBrandName
                          ? `${activeBrandName} Collection`
                          : activeCategoryName || STORE_PRODUCT_LINE_LABELS[lineFilter] || 'Showroom Catalogue'}
                      </h1>
                    ) : (
                      <h2 className="text-2xl font-bold text-stone-900">
                        {activeBrandName
                          ? `${activeBrandName} Collection`
                          : activeCategoryName || STORE_PRODUCT_LINE_LABELS[lineFilter] || 'Showroom Catalogue'}
                      </h2>
                    )}
                    <p className="text-xs text-stone-500 mt-0.5 tabular-nums">
                      {filteredItems.length} published product(s) available
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="inline-flex rounded-lg border border-stone-200 bg-white p-0.5 text-xs font-medium">
                      <button
                        type="button"
                        onClick={() => {
                          setBrandFilter('all');
                          setCategoryFilter('all');
                          setLineFilter('all');
                          navigate('/catalogue');
                        }}
                        className={`h-8 px-2.5 rounded-md transition-colors ${
                          lineFilter === 'all' && brandFilter === 'all' && categoryFilter === 'all'
                            ? 'bg-stone-900 text-white font-semibold'
                            : 'text-stone-600 hover:text-stone-900'
                        }`}
                      >
                        All
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setBrandFilter('all');
                          setCategoryFilter('all');
                          setLineFilter('tiles_slabs');
                          navigate('/catalogue');
                        }}
                        className={`h-8 px-2.5 rounded-md transition-colors ${
                          lineFilter === 'tiles_slabs'
                            ? 'bg-stone-900 text-white font-semibold'
                            : 'text-stone-600 hover:text-stone-900'
                        }`}
                      >
                        Tiles &amp; Slabs
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setBrandFilter('all');
                          setCategoryFilter('all');
                          setLineFilter('bathware');
                          navigate('/catalogue');
                        }}
                        className={`h-8 px-2.5 rounded-md transition-colors ${
                          lineFilter === 'bathware' || lineFilter === 'sanitaryware'
                            ? 'bg-stone-900 text-white font-semibold'
                            : 'text-stone-600 hover:text-stone-900'
                        }`}
                      >
                        Bathware
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={() => setShowFiltersMobile((v) => !v)}
                      className="lg:hidden min-h-11 min-w-11 px-3 rounded-lg border border-stone-300 bg-white text-xs font-medium inline-flex items-center gap-1.5"
                    >
                      <IconFilter size={14} />
                      <span>Filters</span>
                    </button>

                    <select
                      value={sortBy}
                      onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
                      aria-label="Sort products"
                      className="h-11 lg:h-9 px-3 rounded-lg border border-stone-300 bg-white text-xs font-medium text-stone-800"
                    >
                      <option value="featured">Featured Collection</option>
                      <option value="price_asc">Price: Low to High</option>
                      <option value="price_desc">Price: High to Low</option>
                      <option value="newest">Newest Arrivals</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
                  {/* Left Filter Rail */}
                  <aside
                    className={`lg:col-span-3 space-y-5 ${
                      showFiltersMobile ? 'block' : 'hidden lg:block'
                    }`}
                  >
                    <div className="rounded-2xl border border-stone-200 bg-white p-5 space-y-4 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold uppercase tracking-wider text-stone-800">
                          Filter Products
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setLineFilter('all');
                            setCategoryFilter('all');
                            setBrandFilter('all');
                            setSizeFilter('all');
                            setFinishFilter('all');
                            setShadeFilter('all');
                            setMinPrice('');
                            setMaxPrice('');
                            setInStockOnly(false);
                            setSearchQuery('');
                          }}
                          className="text-sky-700 hover:underline font-medium"
                        >
                          Reset
                        </button>
                      </div>

                      <div>
                        <label htmlFor="filter-product-line" className="block font-medium text-stone-600 mb-1">Product Line</label>
                        <select
                          id="filter-product-line"
                          value={lineFilter}
                          onChange={(e) => setLineFilter(e.target.value)}
                          className="w-full h-11 lg:h-9 px-2.5 rounded-lg border border-stone-300 bg-white"
                        >
                          {Object.entries(STORE_PRODUCT_LINE_LABELS).map(([k, lbl]) => (
                            <option key={k} value={k}>
                              {items.length > 0 ? `${lbl} (${lineCounts[k] ?? 0})` : lbl}
                            </option>
                          ))}
                        </select>
                      </div>

                      {(config.categories || []).length > 0 && (
                        <div>
                          <label htmlFor="filter-category" className="block font-medium text-stone-600 mb-1">Category</label>
                          <select
                            id="filter-category"
                            value={categoryFilter}
                            onChange={(e) => setCategoryFilter(e.target.value)}
                            className="w-full h-11 lg:h-9 px-2.5 rounded-lg border border-stone-300 bg-white"
                          >
                            <option value="all">All Categories</option>
                            {(config.categories || []).map((cat) => (
                              <option key={cat.id} value={cat.id}>
                                {cat.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      {brandFilterOptions.length > 0 && (
                        <div>
                          <label htmlFor="filter-brand" className="block font-medium text-stone-600 mb-1">Brand</label>
                          <select
                            id="filter-brand"
                            value={brandFilter}
                            onChange={(e) => setBrandFilter(e.target.value)}
                            className="w-full h-11 lg:h-9 px-2.5 rounded-lg border border-stone-300 bg-white"
                          >
                            <option value="all">All Brands</option>
                            {brandFilterOptions.map((brand) => (
                              <option key={brand.id} value={brand.id}>
                                {brand.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      <div>
                        <label htmlFor="filter-size" className="block font-medium text-stone-600 mb-1">Size / Dimensions</label>
                        <select
                          id="filter-size"
                          value={sizeFilter}
                          onChange={(e) => setSizeFilter(e.target.value)}
                          className="w-full h-11 lg:h-9 px-2.5 rounded-lg border border-stone-300 bg-white"
                        >
                          <option value="all">All Sizes</option>
                          {facets.sizes.map((s) => (
                            <option key={s} value={s}>
                              {s}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label htmlFor="filter-finish" className="block font-medium text-stone-600 mb-1">Finish</label>
                        <select
                          id="filter-finish"
                          value={finishFilter}
                          onChange={(e) => setFinishFilter(e.target.value)}
                          className="w-full h-11 lg:h-9 px-2.5 rounded-lg border border-stone-300 bg-white"
                        >
                          <option value="all">All Finishes</option>
                          {facets.finishes.map((f) => (
                            <option key={f} value={f}>
                              {f}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label htmlFor="filter-shade" className="block font-medium text-stone-600 mb-1">Shade / Colour</label>
                        <select
                          id="filter-shade"
                          value={shadeFilter}
                          onChange={(e) => setShadeFilter(e.target.value)}
                          className="w-full h-11 lg:h-9 px-2.5 rounded-lg border border-stone-300 bg-white"
                        >
                          <option value="all">All Shades</option>
                          {facets.shades.map((sh) => (
                            <option key={sh} value={sh}>
                              {sh}
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label htmlFor="filter-min-price" className="block font-medium text-stone-600 mb-1">Price Range (Rs)</label>
                        <div className="grid grid-cols-2 gap-2">
                          <input
                            id="filter-min-price"
                            type="number"
                            min={0}
                            value={minPrice}
                            onChange={(e) => setMinPrice(e.target.value)}
                            placeholder="Min"
                            aria-label="Minimum price"
                            className="h-11 lg:h-9 px-2.5 rounded-lg border border-stone-300 tabular-nums"
                          />
                          <input
                            id="filter-max-price"
                            type="number"
                            min={0}
                            value={maxPrice}
                            onChange={(e) => setMaxPrice(e.target.value)}
                            placeholder="Max"
                            aria-label="Maximum price"
                            className="h-11 lg:h-9 px-2.5 rounded-lg border border-stone-300 tabular-nums"
                          />
                        </div>
                      </div>

                      <label className="flex items-center gap-2 cursor-pointer pt-1">
                        <input
                          type="checkbox"
                          checked={inStockOnly}
                          onChange={(e) => setInStockOnly(e.target.checked)}
                          className="w-4 h-4 accent-stone-900"
                        />
                        <span className="font-medium text-stone-800">In Stock Only</span>
                      </label>
                    </div>
                  </aside>

                  {/* Product Card Grid */}
                  <div className="lg:col-span-9">
                    {loadingCatalogue ? (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6" aria-label="Loading products">
                        {[1, 2, 3, 4, 5, 6].map((n) => (
                          <div
                            key={n}
                            className="rounded-2xl border border-stone-200 bg-white overflow-hidden animate-pulse flex flex-col"
                          >
                            <div className="aspect-[4/3] bg-stone-200" />
                            <div className="p-4 space-y-3">
                              <div className="flex items-center justify-between gap-2">
                                <div className="h-3 w-20 rounded bg-stone-200" />
                                <div className="h-3 w-14 rounded bg-stone-200" />
                              </div>
                              <div className="h-4 w-4/5 rounded bg-stone-200" />
                              <div className="pt-2.5 border-t border-stone-100 flex items-center justify-between">
                                <div className="space-y-1.5">
                                  <div className="h-4 w-24 rounded bg-stone-200" />
                                  <div className="h-3 w-16 rounded bg-stone-200" />
                                </div>
                                <div className="h-9 w-16 rounded-xl bg-stone-200" />
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : loadError ? (
                      <div className="rounded-2xl border border-red-200 bg-white p-12 text-center space-y-3">
                        <p className="text-sm font-semibold text-stone-900">Unable to load catalogue</p>
                        <p className="text-xs text-stone-600">{loadError}</p>
                        <button
                          type="button"
                          onClick={() => void loadStoreData()}
                          className="min-h-11 px-5 rounded-xl bg-stone-900 hover:bg-stone-800 text-white text-xs font-semibold inline-flex items-center justify-center"
                        >
                          Retry
                        </button>
                      </div>
                    ) : filteredItems.length === 0 ? (
                      (() => {
                        const hasSubFilters =
                          lineFilter !== 'all' ||
                          categoryFilter !== 'all' ||
                          brandFilter !== 'all' ||
                          sizeFilter !== 'all' ||
                          finishFilter !== 'all' ||
                          shadeFilter !== 'all' ||
                          Boolean(minPrice) ||
                          Boolean(maxPrice) ||
                          inStockOnly;
                        const activeLineLabel = STORE_PRODUCT_LINE_LABELS[lineFilter] || 'this collection';
                        return (
                          <div className="rounded-2xl border border-stone-200 bg-white p-10 sm:p-12 text-center space-y-3">
                            <p className="text-sm font-semibold text-stone-900">
                              {lineFilter !== 'all' && !searchQuery.trim()
                                ? `No ${activeLineLabel} published online right now`
                                : 'No matching products found'}
                            </p>
                            <p className="text-xs text-stone-600 max-w-md mx-auto">
                              {searchQuery.trim() && hasSubFilters
                                ? `No matches found for "${searchQuery.trim()}" within your active filters.`
                                : lineFilter !== 'all' && !searchQuery.trim()
                                  ? 'New arrivals for this collection are added regularly. Browse all available showroom items or contact us for catalogue requests.'
                                  : 'Try clearing your search query, size, finish, or price filters to view more showroom pieces.'}
                            </p>
                            <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
                              {searchQuery.trim() && hasSubFilters && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setLineFilter('all');
                                    setCategoryFilter('all');
                                    setBrandFilter('all');
                                    setSizeFilter('all');
                                    setFinishFilter('all');
                                    setShadeFilter('all');
                                    setMinPrice('');
                                    setMaxPrice('');
                                    setInStockOnly(false);
                                  }}
                                  className="h-10 px-4 rounded-xl bg-stone-900 hover:bg-stone-800 text-white text-xs font-semibold"
                                >
                                  Search all collections{allCollectionsSearchCount > 0 ? ` (${allCollectionsSearchCount})` : ''}
                                </button>
                              )}
                              {(hasSubFilters || Boolean(searchQuery.trim())) && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setLineFilter('all');
                                    setCategoryFilter('all');
                                    setBrandFilter('all');
                                    setSizeFilter('all');
                                    setFinishFilter('all');
                                    setShadeFilter('all');
                                    setMinPrice('');
                                    setMaxPrice('');
                                    setInStockOnly(false);
                                    setSearchQuery('');
                                  }}
                                  className="h-10 px-4 rounded-xl border border-stone-300 bg-white hover:bg-stone-50 text-stone-800 text-xs font-semibold"
                                >
                                  View All Published Products ({items.length})
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })()
                    ) : (
                      <div className="space-y-6">
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
                          {visibleItems.map((item) => {
                            const sizeLabel = getItemSizeLabel(item);
                            const wished = wishlistIds.includes(item.id);
                            const compared = compareIds.includes(item.id);
                            const fallbackSrc =
                              LINE_FALLBACK_IMAGES[item.product_line] || LINE_FALLBACK_IMAGES.tiles_slabs;
                            return (
                              <article
                                key={item.id}
                                className="group rounded-2xl border border-stone-200 bg-white overflow-hidden flex flex-col hover:border-stone-400 transition-colors"
                              >
                                <div className="relative aspect-[4/3] bg-stone-100 overflow-hidden">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      navigate(`/product/${encodeURIComponent(item.online_slug)}`)
                                    }
                                    className="w-full h-full block"
                                  >
                                    <StoreImage
                                      src={getProductImageSrc(item)}
                                      fallbackSrc={fallbackSrc}
                                      alt={item.name}
                                      width={600}
                                      height={450}
                                      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                                    />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => handleToggleCompare(item.id)}
                                    aria-label={compared ? 'Remove from comparison' : 'Add to comparison'}
                                    aria-pressed={compared}
                                    title={compared ? 'In comparison' : 'Compare specs'}
                                    className={`absolute top-3 left-3 min-w-11 min-h-11 lg:min-w-0 lg:min-h-0 lg:w-8 lg:h-8 rounded-full border flex items-center justify-center transition-colors ${
                                      compared
                                        ? 'bg-stone-900 border-stone-900 text-white'
                                        : 'bg-white/90 border-stone-200 text-stone-700 hover:bg-white'
                                    }`}
                                  >
                                    <IconScale size={14} />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => void handleToggleWishlist(item.id)}
                                    aria-label="Save to wishlist"
                                    className="absolute top-3 right-3 min-w-11 min-h-11 lg:min-w-0 lg:min-h-0 lg:w-8 lg:h-8 rounded-full bg-white/90 border border-stone-200 flex items-center justify-center text-stone-700 hover:bg-white"
                                  >
                                    {wished ? (
                                      <IconHeartFilled size={15} className="text-rose-600" />
                                    ) : (
                                      <IconHeart size={15} />
                                    )}
                                  </button>
                                </div>

                                <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                                  <div className="space-y-1">
                                    <div className="flex items-center justify-between gap-2 text-[11px] text-stone-500 uppercase">
                                      <span>{item.brand_name || STORE_PRODUCT_LINE_LABELS[item.product_line]}</span>
                                      {sizeLabel && <span className="truncate">{sizeLabel}</span>}
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        navigate(`/product/${encodeURIComponent(item.online_slug)}`)
                                      }
                                      className="text-sm font-semibold text-stone-900 text-left hover:underline line-clamp-2"
                                    >
                                      {item.name}
                                    </button>
                                    {Number(item.review_count || 0) > 0 && (
                                      <div className="inline-flex items-center gap-1 text-[11px] text-amber-600 font-medium">
                                        <IconStarFilled size={12} />
                                        <span className="tabular-nums">
                                          {item.avg_rating} ({item.review_count})
                                        </span>
                                      </div>
                                    )}
                                  </div>

                                  <div className="flex items-center justify-between pt-2.5 border-t border-stone-100">
                                    <div>
                                      <div className="text-base font-bold text-stone-900 tabular-nums">
                                        {formatInr(item.effective_price)}
                                      </div>
                                      <div className="text-[11px] text-stone-500">
                                        per {item.base_unit_code} ·{' '}
                                        <span className={item.in_stock ? 'text-emerald-700' : 'text-red-600'}>
                                          {item.in_stock ? 'In Stock' : 'Out of Stock'}
                                        </span>
                                      </div>
                                    </div>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        navigate(`/product/${encodeURIComponent(item.online_slug)}`)
                                      }
                                      className="h-9 px-3.5 rounded-xl bg-stone-900 hover:bg-stone-800 text-white text-xs font-semibold"
                                    >
                                      Select
                                    </button>
                                  </div>
                                </div>
                              </article>
                            );
                          })}
                        </div>

                        {(visibleItems.length < filteredItems.length || items.length < catalogueTotal) && (
                          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 rounded-2xl border border-stone-200 bg-white px-5 py-4">
                            <p className="text-xs text-stone-600 tabular-nums">
                              Showing {visibleItems.length} of {filteredItems.length} matching products
                              {catalogueTotal > items.length ? ` (${items.length} of ${catalogueTotal} published SKUs loaded)` : ''}
                            </p>
                            <button
                              type="button"
                              disabled={loadingMoreCatalogue}
                              onClick={() => void handleLoadMoreCatalogue()}
                              className="h-10 px-5 rounded-xl border border-stone-300 bg-stone-900 hover:bg-stone-800 text-white text-xs font-semibold disabled:opacity-60"
                            >
                              {loadingMoreCatalogue ? 'Loading More...' : 'Load More Products'}
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </section>
            </>
          )}
        </main>
      )}

      {/* Clean Customer-Facing Showroom Footer (ZERO links to ERP) */}
      <footer className="border-t border-stone-200 bg-white mt-12 pb-24 md:pb-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 grid grid-cols-1 md:grid-cols-3 gap-8 text-xs text-stone-600">
          <div className="space-y-2">
            {config.storeName ? (
              <p className="text-sm font-bold text-stone-900">{config.storeName}</p>
            ) : !configLoaded ? (
              <span className="h-4 w-32 rounded bg-stone-200 animate-pulse inline-block" aria-hidden="true" />
            ) : (
              <p className="text-sm font-bold text-stone-900">RV Tiles &amp; Decor</p>
            )}
            {config.address && (
              <p className="inline-flex items-start gap-1.5">
                <IconMapPin size={14} className="shrink-0 mt-0.5 text-stone-400" />
                <span>{config.address}</span>
              </p>
            )}
            <div className="flex flex-wrap gap-4 pt-1">
              {config.phone && (
                <a
                  href={`tel:${config.phone}`}
                  className="inline-flex items-center gap-1 min-h-11 lg:min-h-0 py-2.5 lg:py-0 hover:text-stone-900 hover:underline"
                >
                  <IconPhone size={13} className="text-stone-400" />
                  <span>{config.phone}</span>
                </a>
              )}
              {config.email && (
                <a
                  href={`mailto:${config.email}`}
                  className="inline-flex items-center gap-1 min-h-11 lg:min-h-0 py-2.5 lg:py-0 hover:text-stone-900 hover:underline"
                >
                  <IconMail size={13} className="text-stone-400" />
                  <span>{config.email}</span>
                </a>
              )}
            </div>
          </div>

          <div className="space-y-2">
            <p className="font-semibold text-stone-900">Information</p>
            <div className="flex flex-col gap-1.5">
              {(config.pages || []).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => navigate(`/page/${encodeURIComponent(p.slug)}`)}
                  className="text-left min-h-11 lg:min-h-0 py-2.5 lg:py-0.5 hover:text-stone-900 hover:underline"
                >
                  {p.title}
                </button>
              ))}
              <button
                type="button"
                onClick={() => navigate('/brands')}
                className="text-left min-h-11 lg:min-h-0 py-2.5 lg:py-0.5 hover:text-stone-900 hover:underline"
              >
                Brands &amp; Collections
              </button>
              <button
                type="button"
                onClick={() => navigate('/calculator')}
                className="text-left min-h-11 lg:min-h-0 py-2.5 lg:py-0.5 hover:text-stone-900 hover:underline"
              >
                Room Tile Calculator
              </button>
              <button
                type="button"
                onClick={() => navigate('/compare')}
                className="text-left min-h-11 lg:min-h-0 py-2.5 lg:py-0.5 hover:text-stone-900 hover:underline"
              >
                Compare Products
              </button>
              <button
                type="button"
                onClick={() => navigate('/orders')}
                className="text-left min-h-11 lg:min-h-0 py-2.5 lg:py-0.5 hover:text-stone-900 hover:underline"
              >
                Order Status & History
              </button>
              <button
                type="button"
                onClick={() => navigate('/profile')}
                className="text-left min-h-11 lg:min-h-0 py-2.5 lg:py-0.5 hover:text-stone-900 hover:underline"
              >
                My Account &amp; Profile
              </button>
            </div>
          </div>

          <div className="space-y-2">
            <p className="font-semibold text-stone-900">Delivery & Fulfillment</p>
            <p>
              Own-vehicle showroom dispatch across {config.zones.length} serviceable delivery zone(s).
              {config.pickupEnabled ? ' Free in-store pickup available.' : ''}
            </p>
          </div>
        </div>
      </footer>

      {/* Desktop Compare Shortlist Floating Bar (Mobile uses More sheet to keep 5-tab bar uncluttered) */}
      {compareIds.length > 0 && route.view !== 'compare' && !cartOpen && !authModalOpen && !moreSheetOpen && !notificationsOpen && (
        <div className="hidden md:flex fixed bottom-5 left-5 z-30 rounded-2xl border border-stone-300 bg-stone-900 text-white px-4 py-2.5 shadow-lg items-center gap-3 text-xs">
          <IconScale size={15} className="shrink-0" />
          <span className="font-medium tabular-nums">
            {compareIds.length}/4 shortlisted
          </span>
          <button
            type="button"
            onClick={() => navigate('/compare')}
            className="h-8 px-3 rounded-lg bg-white text-stone-900 font-semibold hover:bg-stone-100"
          >
            Compare
          </button>
          <button
            type="button"
            onClick={() => setCompareIds([])}
            aria-label="Clear compare shortlist"
            className="text-stone-300 hover:text-white"
          >
            <IconX size={14} />
          </button>
        </div>
      )}

      {/* Mobile "More" Bottom Sheet Drawer (< md) */}
      {moreSheetOpen && (
        <div
          className="md:hidden fixed inset-0 z-50 flex flex-col justify-end"
          role="dialog"
          aria-modal="true"
          aria-label="More storefront options"
        >
          <button
            type="button"
            onClick={() => setMoreSheetOpen(false)}
            aria-label="Close more menu backdrop"
            className="flex-1 bg-stone-950/45 backdrop-blur-[2px]"
          />
          <div className="rounded-t-3xl bg-[#FAF9F6] border-t border-stone-200 max-h-[82vh] overflow-y-auto px-4 pb-8 pt-2 shadow-2xl space-y-5">
            <div className="w-10 h-1.5 bg-stone-300 rounded-full mx-auto my-1" />

            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-bold text-stone-900">Showroom Menu &amp; Tools</h2>
                <p className="text-[11px] text-stone-500">Collections, delivery pin check, calculator &amp; info</p>
              </div>
              <button
                type="button"
                onClick={() => setMoreSheetOpen(false)}
                aria-label="Close more menu"
                className="min-h-11 min-w-11 rounded-lg border border-stone-200 bg-white text-stone-700 inline-flex items-center justify-center"
              >
                <IconX size={16} />
              </button>
            </div>

            {/* Pin-Code Delivery Pre-Checker inside More sheet */}
            <div className="rounded-2xl border border-stone-200 bg-white p-4 space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-stone-900 inline-flex items-center gap-1.5">
                  <IconMapPin size={15} className={headerMatchedZone ? 'text-emerald-700' : 'text-stone-500'} />
                  <span>Delivery Pin-Code Checker</span>
                </span>
                {savedPincode && (
                  <button
                    type="button"
                    onClick={() => {
                      setSavedPincode('');
                      setPincodeDraft('');
                    }}
                    className="text-stone-500 hover:text-stone-900 underline"
                  >
                    Clear
                  </button>
                )}
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const clean = pincodeDraft.replace(/\D/g, '').slice(0, 6);
                  setPincodeDraft(clean);
                  if (clean.length === 6) setSavedPincode(clean);
                }}
                className="flex items-center gap-2"
              >
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={pincodeDraft}
                  onChange={(e) => {
                    const clean = e.target.value.replace(/\D/g, '').slice(0, 6);
                    setPincodeDraft(clean);
                    if (clean.length === 6) setSavedPincode(clean);
                  }}
                  placeholder="Enter 6-digit PIN"
                  aria-label="Delivery pin code"
                  className="flex-1 h-10 px-3 rounded-lg border border-stone-300 bg-white text-xs tabular-nums"
                />
                <button
                  type="submit"
                  className="h-10 px-4 rounded-lg bg-stone-900 text-white font-semibold"
                >
                  Check
                </button>
              </form>
              {savedPincode.length === 6 && (
                <p className={`text-[11px] font-medium tabular-nums ${headerMatchedZone ? 'text-emerald-800' : 'text-amber-800'}`}>
                  {headerMatchedZone
                    ? `Serviceable · ${headerMatchedZone.zone_name} · ${
                        Number(headerMatchedZone.delivery_charge || 0) === 0
                          ? 'Free Delivery'
                          : `${formatInr(headerMatchedZone.delivery_charge)} delivery`
                      } · Est. ${headerMatchedZone.estimated_days} day(s)`
                    : `Pin ${savedPincode} is outside own-vehicle dispatch zones.${
                        config.pickupEnabled ? ' Showroom pickup available.' : ''
                      }`}
                </p>
              )}
            </div>

            {/* Collections & Tools Grid */}
            <div className="space-y-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-stone-500 px-0.5">
                Collections &amp; Tools
              </p>
              <div className="grid grid-cols-2 gap-2 text-xs font-medium">
                <button
                  type="button"
                  onClick={() => navigate('/brands')}
                  className="min-h-11 px-3 rounded-xl border border-stone-200 bg-white text-left text-stone-800 hover:border-stone-400"
                >
                  Brands &amp; Collections
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/calculator')}
                  className="min-h-11 px-3 rounded-xl border border-stone-200 bg-white text-left text-stone-800 hover:border-stone-400 inline-flex items-center gap-1.5"
                >
                  <IconCalculator size={14} className="text-stone-500 shrink-0" />
                  <span>Tile Calculator</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setBrandFilter('all');
                    setCategoryFilter('all');
                    setLineFilter('tiles_slabs');
                    navigate('/catalogue');
                  }}
                  className="min-h-11 px-3 rounded-xl border border-stone-200 bg-white text-left text-stone-800 hover:border-stone-400"
                >
                  Tiles &amp; Slabs
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setBrandFilter('all');
                    setCategoryFilter('all');
                    setLineFilter('bathware');
                    navigate('/catalogue');
                  }}
                  className="min-h-11 px-3 rounded-xl border border-stone-200 bg-white text-left text-stone-800 hover:border-stone-400"
                >
                  Bathware &amp; Faucets
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/compare')}
                  className="min-h-11 px-3 rounded-xl border border-stone-200 bg-white text-left text-stone-800 hover:border-stone-400 inline-flex items-center justify-between gap-1.5"
                >
                  <span>Compare Specs</span>
                  <span className="tabular-nums text-stone-500">{compareIds.length}/4</span>
                </button>
                <button
                  type="button"
                  onClick={() => navigate('/orders')}
                  className="min-h-11 px-3 rounded-xl border border-stone-200 bg-white text-left text-stone-800 hover:border-stone-400"
                >
                  My Orders &amp; Track
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMoreSheetOpen(false);
                    setNotificationsOpen(true);
                  }}
                  className="min-h-11 px-3 rounded-xl border border-stone-200 bg-white text-left text-stone-800 hover:border-stone-400 inline-flex items-center justify-between gap-1.5"
                >
                  <span>Offers &amp; Alerts</span>
                  {unreadNotifications > 0 && (
                    <span className="tabular-nums font-semibold text-stone-900">{unreadNotifications}</span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => navigate(customerSession ? '/profile?tab=saved' : '/wishlist')}
                  className="min-h-11 px-3 rounded-xl border border-stone-200 bg-white text-left text-stone-800 hover:border-stone-400 inline-flex items-center justify-between gap-1.5"
                >
                  <span>Saved Bookmarks</span>
                  <span className="tabular-nums text-stone-500">{wishlistIds.length}</span>
                </button>
              </div>
            </div>

            {(config.pages || []).length > 0 && (
              <div className="space-y-2">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-stone-500 px-0.5">
                  Showroom Information
                </p>
                <div className="rounded-2xl border border-stone-200 bg-white divide-y divide-stone-100">
                  {(config.pages || []).map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => navigate(`/page/${encodeURIComponent(p.slug)}`)}
                      className="w-full min-h-11 px-4 text-left text-xs font-medium text-stone-800 hover:bg-stone-50"
                    >
                      {p.title}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {(config.phone || config.email || config.address) && (
              <div className="rounded-2xl border border-stone-200 bg-white p-4 space-y-1.5 text-xs text-stone-600">
                <p className="font-semibold text-stone-900">{config.storeName || 'Showroom Contact'}</p>
                {config.address && <p>{config.address}</p>}
                <div className="flex flex-wrap gap-4 pt-1">
                  {config.phone && (
                    <a href={`tel:${config.phone}`} className="font-medium text-stone-900 underline">
                      {config.phone}
                    </a>
                  )}
                  {config.email && (
                    <a href={`mailto:${config.email}`} className="font-medium text-stone-900 underline">
                      {config.email}
                    </a>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* 5-Tab Mobile Bottom Navigation (< md): Home · Catalogue · Bag · Profile · More */}
      {config.onlineStoreEnabled && (
        <nav
          aria-label="Mobile bottom navigation"
          className="md:hidden fixed bottom-0 left-0 right-0 z-40 border-t border-stone-200/90 bg-[#FAF9F6]/95 backdrop-blur-md pb-[env(safe-area-inset-bottom)]"
        >
          <div className="grid grid-cols-5 h-[60px] items-center">
            <button
              type="button"
              onClick={() => navigate('/')}
              aria-current={route.view === 'home' && !moreSheetOpen && !cartOpen ? 'page' : undefined}
              className={`min-h-11 flex flex-col items-center justify-center gap-0.5 text-[11px] transition-colors ${
                route.view === 'home' && !moreSheetOpen && !cartOpen
                  ? 'text-stone-900 font-semibold'
                  : 'text-stone-500 font-medium'
              }`}
            >
              <IconHome size={20} stroke={route.view === 'home' && !moreSheetOpen && !cartOpen ? 2.2 : 1.75} />
              <span className="leading-none">Home</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setLineFilter('all');
                setCategoryFilter('all');
                setBrandFilter('all');
                navigate('/catalogue');
              }}
              aria-current={
                (route.view === 'catalogue' || route.view === 'product' || route.view === 'brands') &&
                !moreSheetOpen &&
                !cartOpen
                  ? 'page'
                  : undefined
              }
              className={`min-h-11 flex flex-col items-center justify-center gap-0.5 text-[11px] transition-colors ${
                (route.view === 'catalogue' || route.view === 'product' || route.view === 'brands') &&
                !moreSheetOpen &&
                !cartOpen
                  ? 'text-stone-900 font-semibold'
                  : 'text-stone-500 font-medium'
              }`}
            >
              <IconLayoutGrid
                size={20}
                stroke={
                  (route.view === 'catalogue' || route.view === 'product' || route.view === 'brands') &&
                  !moreSheetOpen &&
                  !cartOpen
                    ? 2.2
                    : 1.75
                }
              />
              <span className="leading-none">Catalogue</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setMoreSheetOpen(false);
                setNotificationsOpen(false);
                setCartOpen(true);
              }}
              aria-label={`Shopping Bag (${bagCount} items${cartSubtotalEstimate > 0 ? `, ${formatInr(cartSubtotalEstimate)}` : ''})`}
              className={`relative min-h-11 flex flex-col items-center justify-center gap-0.5 text-[11px] transition-colors ${
                cartOpen ? 'text-stone-900 font-semibold' : 'text-stone-500 font-medium'
              }`}
            >
              <span className="relative inline-flex">
                <IconShoppingBag size={20} stroke={cartOpen ? 2.2 : 1.75} />
                {bagCount > 0 && (
                  <span className="absolute -top-1.5 -right-2.5 min-w-4 h-4 px-1 rounded-full bg-stone-900 text-white text-[10px] font-bold leading-4 text-center tabular-nums">
                    {bagCount > 99 ? '99+' : bagCount}
                  </span>
                )}
              </span>
              <span className="leading-none">Bag</span>
            </button>

            <button
              type="button"
              onClick={() => navigate('/profile')}
              aria-current={
                (route.view === 'profile' ||
                  route.view === 'orders' ||
                  route.view === 'orderDetail' ||
                  route.view === 'wishlist') &&
                !moreSheetOpen &&
                !cartOpen
                  ? 'page'
                  : undefined
              }
              className={`min-h-11 flex flex-col items-center justify-center gap-0.5 text-[11px] transition-colors ${
                (route.view === 'profile' ||
                  route.view === 'orders' ||
                  route.view === 'orderDetail' ||
                  route.view === 'wishlist') &&
                !moreSheetOpen &&
                !cartOpen
                  ? 'text-stone-900 font-semibold'
                  : 'text-stone-500 font-medium'
              }`}
            >
              <IconUser
                size={20}
                stroke={
                  (route.view === 'profile' ||
                    route.view === 'orders' ||
                    route.view === 'orderDetail' ||
                    route.view === 'wishlist') &&
                  !moreSheetOpen &&
                  !cartOpen
                    ? 2.2
                    : 1.75
                }
              />
              <span className="leading-none truncate max-w-[64px]">
                {customerSession ? customerSession.customer.full_name.split(' ')[0] : 'Profile'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setCartOpen(false);
                setNotificationsOpen(false);
                setMoreSheetOpen((v) => !v);
              }}
              aria-expanded={moreSheetOpen}
              className={`min-h-11 flex flex-col items-center justify-center gap-0.5 text-[11px] transition-colors ${
                moreSheetOpen ||
                route.view === 'calculator' ||
                route.view === 'compare' ||
                route.view === 'page'
                  ? 'text-stone-900 font-semibold'
                  : 'text-stone-500 font-medium'
              }`}
            >
              <IconDots
                size={20}
                stroke={
                  moreSheetOpen ||
                  route.view === 'calculator' ||
                  route.view === 'compare' ||
                  route.view === 'page'
                    ? 2.2
                    : 1.75
                }
              />
              <span className="leading-none">More</span>
            </button>
          </div>
        </nav>
      )}

      <StoreNotificationsDrawer
        open={notificationsOpen}
        onClose={() => setNotificationsOpen(false)}
        config={config}
        items={items}
        customerSession={customerSession}
        onNavigate={navigate}
        onRequireAuth={() => setAuthModalOpen(true)}
        onUnreadCountChange={setUnreadNotifications}
      />

      <StoreAuthModal
        open={authModalOpen}
        onClose={() => {
          setAuthModalOpen(false);
          if (recoveryToken && typeof window !== 'undefined' && window.location.hash) {
            window.history.replaceState({}, '', window.location.pathname + window.location.search);
            setRecoveryToken(null);
          }
        }}
        onAuthenticated={(sess) => setCustomerSession(sess)}
        recoveryToken={recoveryToken}
        onRecoveryComplete={() => {
          setRecoveryToken(null);
          if (typeof window !== 'undefined' && window.location.hash) {
            window.history.replaceState({}, '', window.location.pathname + window.location.search);
          }
          setBannerMessage('Password updated successfully. You can now sign in.');
        }}
      />

      <StoreCheckoutDrawer
        open={cartOpen}
        onClose={() => setCartOpen(false)}
        config={config}
        cart={cart}
        customerSession={customerSession}
        defaultPincode={savedPincode}
        onUpdateQty={(key, nextBaseQty) =>
          setCart((prev) => updateStoreCartItemQty(prev, key, nextBaseQty))
        }
        onUpdateLine={(key, next) =>
          setCart((prev) => updateStoreCartTileLine(prev, key, next))
        }
        onRemoveItem={(key) => setCart((prev) => prev.filter((c) => c.key !== key))}
        onClearCart={() => setCart([])}
        onRequireAuth={() => setAuthModalOpen(true)}
        onOrderComplete={handleOrderComplete}
      />

      {config.onlineStoreEnabled && config.aiAssistantEnabled && (
        <StoreAiAssistant
          storeName={config.storeName || 'RV Tiles & Decor'}
          items={items}
          hidden={cartOpen || authModalOpen || moreSheetOpen || notificationsOpen}
          onOpenProductSlug={(slug) => navigate(`/product/${encodeURIComponent(slug)}`)}
          onOpenPageSlug={(slug) => navigate(`/page/${encodeURIComponent(slug)}`)}
          onAddToCart={handleAddToCart}
        />
      )}
    </div>
  );
}
