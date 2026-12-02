import {
  IconArrowLeft,
  IconBell,
  IconBellCheck,
  IconCalculator,
  IconCheck,
  IconDownload,
  IconHeart,
  IconHeartFilled,
  IconMapPin,
  IconPlayerPlay,
  IconScale,
  IconShoppingBagPlus,
  IconStar,
  IconStarFilled,
} from '@tabler/icons-react';
import { useEffect, useState } from 'react';
import {
  computeTileAdhesiveEstimate,
  computeTileOrderQty,
  getItemSizeLabel,
  matchDeliveryZone,
  resolveItemSqftPerBox,
  TILE_ROOM_PRESETS,
} from '../../core/storeCatalog';
import type {
  ProductReviewRecord,
  PublishedStoreItemRecord,
  StoreDeliveryZoneRecord,
} from '../../types/decorbiz';
import { StoreImage } from './StoreImage';
import {
  formatInr,
  getProductImageSrc,
  LINE_FALLBACK_IMAGES,
  STORE_PRODUCT_LINE_LABELS,
  type StoreCartItem,
  type StoreCustomerSession,
} from './storeTypes';

interface StoreProductDetailProps {
  slugOrId: string;
  initialItem?: PublishedStoreItemRecord | null;
  items?: PublishedStoreItemRecord[];
  zones?: StoreDeliveryZoneRecord[];
  defaultPincode?: string;
  onPincodeChange?: (pincode: string) => void;
  pickupEnabled?: boolean;
  customerSession: StoreCustomerSession | null;
  wishlisted: boolean;
  compared?: boolean;
  onToggleWishlist: (itemId: string) => void;
  onToggleCompare?: (itemId: string) => void;
  onAddToCart: (line: StoreCartItem) => void;
  onOpenProductSlug?: (slug: string) => void;
  onBack: () => void;
  onRequireAuth: () => void;
}

function resolveSafeVideoPlayer(rawUrl: string | null | undefined):
  | { kind: 'iframe'; embedUrl: string; externalUrl: string }
  | { kind: 'video'; src: string; externalUrl: string }
  | { kind: 'link'; externalUrl: string }
  | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    const externalUrl = parsed.toString();

    if (host === 'youtu.be') {
      const id = parsed.pathname.replace(/^\/+/, '').split('/')[0];
      if (/^[A-Za-z0-9_-]{6,20}$/.test(id)) {
        return { kind: 'iframe', embedUrl: `https://www.youtube-nocookie.com/embed/${id}`, externalUrl };
      }
    }
    if (host === 'www.youtube.com' || host === 'youtube.com' || host === 'm.youtube.com') {
      const v = parsed.searchParams.get('v');
      const shortsMatch = parsed.pathname.match(/^\/shorts\/([A-Za-z0-9_-]{6,20})/);
      const embedMatch = parsed.pathname.match(/^\/embed\/([A-Za-z0-9_-]{6,20})/);
      const id = v || shortsMatch?.[1] || embedMatch?.[1] || '';
      if (/^[A-Za-z0-9_-]{6,20}$/.test(id)) {
        return { kind: 'iframe', embedUrl: `https://www.youtube-nocookie.com/embed/${id}`, externalUrl };
      }
    }
    if (host === 'vimeo.com' || host === 'www.vimeo.com' || host === 'player.vimeo.com') {
      const match = parsed.pathname.match(/\/(?:video\/)?(\d+)/);
      if (match?.[1]) {
        return { kind: 'iframe', embedUrl: `https://player.vimeo.com/video/${match[1]}`, externalUrl };
      }
    }
    if (/\.(mp4|webm|mov|m4v)(\?.*)?$/i.test(parsed.pathname)) {
      return { kind: 'video', src: externalUrl, externalUrl };
    }
    return { kind: 'link', externalUrl };
  } catch {
    return null;
  }
}

export function StoreProductDetail({
  slugOrId,
  initialItem,
  items = [],
  zones = [],
  defaultPincode = '',
  onPincodeChange,
  pickupEnabled = true,
  customerSession,
  wishlisted,
  compared = false,
  onToggleWishlist,
  onToggleCompare,
  onAddToCart,
  onOpenProductSlug,
  onBack,
  onRequireAuth,
}: StoreProductDetailProps) {
  const [item, setItem] = useState<PublishedStoreItemRecord | null>(initialItem || null);
  const [reviews, setReviews] = useState<ProductReviewRecord[]>([]);
  const [loading, setLoading] = useState(!initialItem);
  const [notFoundError, setNotFoundError] = useState<string | null>(null);
  const [selectedVariantId, setSelectedVariantId] = useState<string | null>(null);
  const [activeImageIdx, setActiveImageIdx] = useState(0);
  const [qtyMode, setQtyMode] = useState<'boxes' | 'sqft' | 'base'>('base');
  const [qtyInput, setQtyInput] = useState<number>(1);
  const [addWastage, setAddWastage] = useState<boolean>(true);
  const [activePresetId, setActivePresetId] = useState<string | null>(null);
  const [addedFeedback, setAddedFeedback] = useState(false);

  // Back-in-stock alert state
  const [alertSubscribed, setAlertSubscribed] = useState(false);
  const [alertSaving, setAlertSaving] = useState(false);
  const [alertMessage, setAlertMessage] = useState<string | null>(null);

  // Pincode serviceability pre-checker state
  const [pinDraft, setPinDraft] = useState<string>(
    defaultPincode || customerSession?.customer.default_pincode || ''
  );
  const [checkedPin, setCheckedPin] = useState<string>(
    defaultPincode || customerSession?.customer.default_pincode || ''
  );

  // Review state
  const [revRating, setRevRating] = useState(5);
  const [revTitle, setRevTitle] = useState('');
  const [revComment, setRevComment] = useState('');
  const [revSubmitting, setRevSubmitting] = useState(false);
  const [revMessage, setRevMessage] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setNotFoundError(null);
    fetch(`/api/store/products/${encodeURIComponent(slugOrId)}`)
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.error || 'Product not found.');
        return data as { item: PublishedStoreItemRecord; reviews: ProductReviewRecord[] };
      })
      .then((data) => {
        if (!active) return;
        setItem(data.item);
        setReviews(data.reviews || []);
        setActiveImageIdx(0);
        const variants = data.item.variants || [];
        setSelectedVariantId(variants.length > 0 ? variants[0].id : null);
        if (data.item.product_line === 'tiles_slabs') {
          setQtyMode('boxes');
          setQtyInput(1);
        } else {
          setQtyMode('base');
          setQtyInput(1);
        }
      })
      .catch((err) => {
        if (!active) return;
        setNotFoundError(err instanceof Error ? err.message : 'Product unavailable.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [slugOrId]);

  useEffect(() => {
    if (defaultPincode && !pinDraft) {
      setPinDraft(defaultPincode);
      setCheckedPin(defaultPincode);
    }
  }, [defaultPincode, pinDraft]);

  useEffect(() => {
    setAlertSubscribed(false);
    setAlertMessage(null);
    if (!customerSession?.access_token || !item?.id) return;
    let active = true;
    fetch('/api/store/stock-alerts', {
      headers: { Authorization: `Bearer ${customerSession.access_token}` },
    })
      .then((res) => (res.ok ? res.json() : { alerts: [] }))
      .then((data: { alerts?: Array<{ item_id: string; variant_id: string | null }> }) => {
        if (!active) return;
        const found = (data.alerts || []).some(
          (a) =>
            a.item_id === item.id &&
            (selectedVariantId ? a.variant_id === selectedVariantId : !a.variant_id)
        );
        setAlertSubscribed(found);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [customerSession?.access_token, item?.id, selectedVariantId]);

  useEffect(() => {
    if (!item || typeof document === 'undefined') return;
    document.title = `${item.name} — ${STORE_PRODUCT_LINE_LABELS[item.product_line] || 'Showroom'}`;
    const desc = (item.online_description || item.description || `${item.name} available at our showroom.`).slice(0, 160);
    const metaDesc = document.querySelector('meta[name="description"]');
    if (metaDesc) metaDesc.setAttribute('content', desc);
  }, [item]);

  if (loading && !item) {
    return (
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
        <div className="animate-pulse grid grid-cols-1 lg:grid-cols-2 gap-10">
          <div className="aspect-[4/3] rounded-2xl bg-stone-200" />
          <div className="space-y-4">
            <div className="h-8 w-2/3 bg-stone-200 rounded" />
            <div className="h-6 w-1/3 bg-stone-200 rounded" />
            <div className="h-32 w-full bg-stone-100 rounded-xl" />
          </div>
        </div>
      </div>
    );
  }

  if (notFoundError || !item) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-16 text-center space-y-4">
        <h1 className="text-2xl font-bold text-stone-900">Product Unavailable</h1>
        <p className="text-sm text-stone-600">{notFoundError || 'This product is no longer published online.'}</p>
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 px-5 h-11 rounded-xl bg-stone-900 text-white text-sm font-medium"
        >
          <IconArrowLeft size={16} />
          <span>Back to Showroom Catalogue</span>
        </button>
      </div>
    );
  }

  const gallerySources = (() => {
    const ids = item.image_file_ids && item.image_file_ids.length > 0 ? item.image_file_ids : [];
    if (ids.length > 0) return ids.map((fid) => getProductImageSrc(item, fid));
    return [getProductImageSrc(item)];
  })();
  const videoPlayer = resolveSafeVideoPlayer(item.video_url);

  const selectedVariant = (item.variants || []).find((v) => v.id === selectedVariantId) || null;
  const activePrice = Number(selectedVariant ? selectedVariant.selling_price : item.effective_price);
  const activeMrp = selectedVariant?.mrp ?? item.mrp;
  const activeAvailable = selectedVariant ? Number(selectedVariant.available_qty) : Number(item.available_qty);
  const canOrder = item.item_type === 'service' || item.allow_negative_stock || activeAvailable > 0;
  const specsObj = (item.specs || {}) as Record<string, unknown>;
  const isTile = item.product_line === 'tiles_slabs';
  const sqftPerBox = resolveItemSqftPerBox(specsObj);

  let calcSummary = {
    orderedUnit: qtyMode as 'boxes' | 'sqft' | 'base' | 'box',
    orderedQty: Math.max(1, qtyInput),
    baseQty: Math.max(1, qtyInput),
    sqftCovered: null as number | null,
    suggestedBoxesWithWastage: Math.max(1, qtyInput),
  };
  try {
    calcSummary = computeTileOrderQty({
      mode: isTile ? (qtyMode === 'sqft' ? 'sqft' : 'boxes') : 'base',
      inputQty: Math.max(0.01, qtyInput || 1),
      sqftPerBox,
      wastagePct: isTile && qtyMode === 'sqft' && addWastage ? 10 : 0,
    });
  } catch {
    // keep safe defaults on temporary invalid input
  }

  const lineTotal = calcSummary.baseQty * activePrice;
  const sizeLabel = getItemSizeLabel(item);

  const handleToggleStockAlert = async () => {
    if (!customerSession) {
      onRequireAuth();
      return;
    }
    setAlertSaving(true);
    setAlertMessage(null);
    try {
      if (alertSubscribed) {
        const qs = selectedVariant?.id ? `?variantId=${encodeURIComponent(selectedVariant.id)}` : '';
        const res = await fetch(`/api/store/stock-alerts/${item.id}${qs}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${customerSession.access_token}` },
        });
        if (!res.ok) throw new Error('Unable to remove restock alert.');
        setAlertSubscribed(false);
        setAlertMessage('Back-in-stock notification cancelled.');
      } else {
        const res = await fetch('/api/store/stock-alerts', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${customerSession.access_token}`,
          },
          body: JSON.stringify({
            itemId: item.id,
            variantId: selectedVariant?.id || null,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || 'Could not subscribe for restock alert.');
        setAlertSubscribed(true);
        setAlertMessage(data.message || `Email alert enabled for ${customerSession.customer.email}.`);
      }
    } catch (err) {
      setAlertMessage(err instanceof Error ? err.message : 'Unable to update stock alert.');
    } finally {
      setAlertSaving(false);
    }
  };

  const adhesiveEstimate =
    isTile && sqftPerBox
      ? computeTileAdhesiveEstimate(
          calcSummary.sqftCovered || (qtyMode === 'sqft' ? qtyInput : calcSummary.baseQty * sqftPerBox)
        )
      : null;

  const recommendedAdhesives = items
    .filter((candidate) => candidate.product_line === 'tile_adhesive' && candidate.in_stock && candidate.id !== item.id)
    .slice(0, 2);

  const matchedZone =
    checkedPin.trim().length >= 3 ? matchDeliveryZone(zones, { pincode: checkedPin }) : null;

  const handleAdd = () => {
    onAddToCart({
      key: `${item.id}:${selectedVariant?.id || 'default'}`,
      item,
      variantId: selectedVariant?.id || null,
      variantName: selectedVariant?.variant_name || null,
      unitPrice: activePrice,
      mode: isTile ? (qtyMode === 'sqft' ? 'sqft' : 'boxes') : 'base',
      qty: calcSummary.orderedQty,
      baseQty: calcSummary.baseQty,
      wastagePct: isTile && qtyMode === 'sqft' && addWastage ? 10 : 0,
      sqftCovered: calcSummary.sqftCovered,
    });
    setAddedFeedback(true);
    window.setTimeout(() => setAddedFeedback(false), 1800);
  };

  const handleReviewSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customerSession) {
      onRequireAuth();
      return;
    }
    setRevSubmitting(true);
    setRevMessage(null);
    try {
      const res = await fetch(`/api/store/products/${item.id}/reviews`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${customerSession.access_token}`,
        },
        body: JSON.stringify({
          rating: revRating,
          title: revTitle,
          comment: revComment,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Could not submit review.');
      setRevTitle('');
      setRevComment('');
      setRevMessage(data.message || 'Review submitted for moderation.');
    } catch (err) {
      setRevMessage(err instanceof Error ? err.message : 'Unable to submit review.');
    } finally {
      setRevSubmitting(false);
    }
  };

  const specRows = Object.entries(specsObj).filter(
    ([k, v]) => v !== null && v !== undefined && v !== '' && k !== 'attributes'
  );

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-12">
      <div>
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-stone-600 hover:text-stone-900"
        >
          <IconArrowLeft size={15} />
          <span>Back to {STORE_PRODUCT_LINE_LABELS[item.product_line] || 'Catalogue'}</span>
        </button>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-10">
        {/* Left: Multi-Image Gallery & Video */}
        <div className="lg:col-span-6 space-y-4">
          <div className="aspect-[4/3] rounded-2xl overflow-hidden bg-stone-100 border border-stone-200 relative">
            <StoreImage
              src={gallerySources[activeImageIdx] || gallerySources[0]}
              fallbackSrc={LINE_FALLBACK_IMAGES[item.product_line] || LINE_FALLBACK_IMAGES.tiles_slabs}
              alt={item.name}
              width={800}
              height={600}
              loading="eager"
              className="w-full h-full object-cover"
            />
          </div>

          {gallerySources.length > 1 && (
            <div className="grid grid-cols-5 gap-2.5">
              {gallerySources.map((src, idx) => (
                <button
                  key={`${src}-${idx}`}
                  type="button"
                  onClick={() => setActiveImageIdx(idx)}
                  aria-label={`View image ${idx + 1} of ${item.name}`}
                  className={`aspect-square rounded-xl overflow-hidden border-2 transition-all ${
                    idx === activeImageIdx
                      ? 'border-stone-900 ring-2 ring-stone-900/10'
                      : 'border-stone-200 opacity-75 hover:opacity-100'
                  }`}
                >
                  <StoreImage
                    src={src}
                    fallbackSrc={LINE_FALLBACK_IMAGES[item.product_line] || LINE_FALLBACK_IMAGES.tiles_slabs}
                    alt={`${item.name} view ${idx + 1}`}
                    width={160}
                    height={160}
                    className="w-full h-full object-cover"
                  />
                </button>
              ))}
            </div>
          )}

          {videoPlayer && (
            <div className="rounded-xl border border-stone-200 bg-white overflow-hidden">
              {videoPlayer.kind === 'iframe' && (
                <div className="aspect-video w-full bg-stone-950">
                  <iframe
                    src={videoPlayer.embedUrl}
                    title={`${item.name} product video`}
                    loading="lazy"
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                    allowFullScreen
                    className="w-full h-full border-0"
                  />
                </div>
              )}
              {videoPlayer.kind === 'video' && (
                <video
                  src={videoPlayer.src}
                  controls
                  preload="metadata"
                  className="w-full aspect-video bg-stone-950 object-contain"
                />
              )}
              <div className="p-4 flex items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <div className="w-9 h-9 rounded-lg bg-stone-900 text-white flex items-center justify-center shrink-0">
                    <IconPlayerPlay size={16} />
                  </div>
                  <div>
                    <p className="text-xs font-semibold text-stone-900">Product Installation & Finish Video</p>
                    <p className="text-[11px] text-stone-500">Preview showroom surface finish in motion</p>
                  </div>
                </div>
                <a
                  href={videoPlayer.externalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3.5 h-8 rounded-lg border border-stone-300 text-xs font-medium text-stone-800 hover:bg-stone-50 inline-flex items-center shrink-0"
                >
                  Open Video
                </a>
              </div>
            </div>
          )}
        </div>

        {/* Right: Pricing, Variants, Tile Box/SqFt Calculator, Actions */}
        <div className="lg:col-span-6 space-y-6">
          <div className="space-y-2 border-b border-stone-200 pb-5">
            <div className="flex flex-wrap items-center gap-2 text-xs text-stone-500 uppercase tracking-wider font-medium">
              <span>{item.brand_name || 'Showroom Curated'}</span>
              {item.category_name && (
                <>
                  <span>·</span>
                  <span>{item.category_name}</span>
                </>
              )}
              {sizeLabel && (
                <>
                  <span>·</span>
                  <span>{sizeLabel}</span>
                </>
              )}
            </div>

            <div className="flex items-start justify-between gap-4">
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-stone-900">
                {item.name}
              </h1>
              <div className="flex items-center gap-2 shrink-0">
                {onToggleCompare && (
                  <button
                    type="button"
                    onClick={() => onToggleCompare(item.id)}
                    aria-label={compared ? 'Remove from comparison' : 'Add to comparison'}
                    className={`h-10 px-3 rounded-full border text-xs font-semibold inline-flex items-center gap-1.5 transition-colors ${
                      compared
                        ? 'border-stone-900 bg-stone-900 text-white'
                        : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-100'
                    }`}
                  >
                    <IconScale size={15} />
                    <span className="hidden sm:inline">{compared ? 'Comparing' : 'Compare'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onToggleWishlist(item.id)}
                  aria-label="Toggle wishlist"
                  className="w-10 h-10 rounded-full border border-stone-300 flex items-center justify-center text-stone-700 hover:bg-stone-100 shrink-0"
                >
                  {wishlisted ? (
                    <IconHeartFilled size={18} className="text-rose-600" />
                  ) : (
                    <IconHeart size={18} />
                  )}
                </button>
              </div>
            </div>

            <div className="flex items-baseline gap-3 pt-1">
              <span className="text-2xl sm:text-3xl font-bold text-stone-900 tabular-nums">
                {formatInr(activePrice)}
              </span>
              <span className="text-xs text-stone-500">per {item.base_unit_name_en || item.base_unit_code}</span>
              {activeMrp && activeMrp > activePrice && (
                <span className="text-sm text-stone-600 line-through tabular-nums">
                  {formatInr(activeMrp)}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs pt-1">
              <span className={`font-semibold ${canOrder ? 'text-emerald-700' : 'text-red-600'}`}>
                {canOrder
                  ? `In Stock (${activeAvailable} ${item.base_unit_code} available)`
                  : 'Currently Out of Stock'}
              </span>
              {sqftPerBox && (
                <span className="text-stone-600 tabular-nums">
                  Coverage: {sqftPerBox} sq.ft / box ({formatInr(activePrice / sqftPerBox)} / sq.ft approx.)
                </span>
              )}
            </div>
          </div>

          {/* Variants */}
          {item.variants && item.variants.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-semibold uppercase tracking-wider text-stone-700">
                Select Size / Finish / Shade
              </p>
              <div className="flex flex-wrap gap-2">
                {item.variants.map((v) => {
                  const active = v.id === selectedVariant?.id;
                  return (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => setSelectedVariantId(v.id)}
                      className={`px-3.5 py-2 rounded-xl border text-left text-xs transition-all ${
                        active
                          ? 'border-stone-900 bg-stone-900 text-white'
                          : 'border-stone-300 bg-white text-stone-800 hover:border-stone-500'
                      }`}
                    >
                      <div className="font-semibold">{v.variant_name}</div>
                      <div className={`text-[11px] tabular-nums ${active ? 'text-stone-300' : 'text-stone-500'}`}>
                        {formatInr(v.selling_price)} · {v.available_qty} avail.
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Tile Box vs Sq.ft Order Calculator */}
          <div className="rounded-2xl border border-stone-200 bg-stone-50 p-4 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-stone-800">
                <IconCalculator size={16} className="text-sky-700" />
                <span>{isTile && sqftPerBox ? 'Order by Boxes or Room Area (sq.ft)' : 'Select Quantity'}</span>
              </div>
              {isTile && sqftPerBox && (
                <div className="inline-flex rounded-lg bg-stone-200 p-0.5 text-xs font-medium">
                  <button
                    type="button"
                    onClick={() => {
                      setQtyMode('boxes');
                      setQtyInput(1);
                    }}
                    className={`px-2.5 py-1 rounded-md ${
                      qtyMode !== 'sqft' ? 'bg-white text-stone-900 shadow-xs' : 'text-stone-600'
                    }`}
                  >
                    Boxes
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setQtyMode('sqft');
                      setQtyInput(Math.round(sqftPerBox * 4));
                    }}
                    className={`px-2.5 py-1 rounded-md ${
                      qtyMode === 'sqft' ? 'bg-white text-stone-900 shadow-xs' : 'text-stone-600'
                    }`}
                  >
                    Sq.ft Area
                  </button>
                </div>
              )}
            </div>

            {isTile && sqftPerBox && (
              <div className="space-y-1.5">
                <p className="text-[11px] font-medium text-stone-600">
                  Quick Room Area Presets (switches to sq.ft mode):
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {TILE_ROOM_PRESETS.map((preset) => {
                    const selected = qtyMode === 'sqft' && activePresetId === preset.id && Number(qtyInput) === preset.sqft;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => {
                          setQtyMode('sqft');
                          setQtyInput(preset.sqft);
                          setActivePresetId(preset.id);
                        }}
                        className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-medium transition-colors ${
                          selected
                            ? 'border-stone-900 bg-stone-900 text-white'
                            : 'border-stone-300 bg-white text-stone-700 hover:border-stone-500'
                        }`}
                      >
                        {preset.shortLabel} ({preset.sqft} sq.ft)
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center">
              <div>
                <label htmlFor="store-product-qty-input" className="block text-[11px] font-medium text-stone-600 mb-1">
                  {qtyMode === 'sqft' ? 'Required Area (sq.ft)' : `Quantity (${item.base_unit_name_en})`}
                </label>
                <input
                  id="store-product-qty-input"
                  type="number"
                  min={1}
                  step={qtyMode === 'sqft' ? 'any' : '1'}
                  value={qtyInput}
                  onChange={(e) => {
                    setActivePresetId(null);
                    setQtyInput(Math.max(1, Number(e.target.value) || 1));
                  }}
                  className="w-full h-11 px-3 rounded-xl border border-stone-300 bg-white text-sm font-semibold text-stone-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-sky-600"
                />
              </div>

              <div className="rounded-xl bg-white border border-stone-200 px-3.5 py-2.5 text-xs space-y-0.5">
                <div className="flex items-center justify-between text-stone-600">
                  <span>Dispatch Qty:</span>
                  <span className="font-semibold text-stone-900 tabular-nums">
                    {calcSummary.baseQty} {item.base_unit_code}
                  </span>
                </div>
                {calcSummary.sqftCovered && (
                  <div className="flex items-center justify-between text-stone-600">
                    <span>Total Coverage:</span>
                    <span className="font-semibold text-stone-900 tabular-nums">
                      {calcSummary.sqftCovered} sq.ft
                    </span>
                  </div>
                )}
                <div className="flex items-center justify-between text-stone-600 pt-0.5 border-t border-stone-100">
                  <span>Line Total:</span>
                  <span className="font-bold text-stone-900 tabular-nums">{formatInr(lineTotal)}</span>
                </div>
              </div>
            </div>

            {isTile && sqftPerBox && qtyMode === 'sqft' && (
              <label className="flex items-center gap-2 text-xs text-stone-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={addWastage}
                  onChange={(e) => setAddWastage(e.target.checked)}
                  className="w-4 h-4 accent-sky-700"
                />
                <span>Include +10% cutting &amp; breakage wastage allowance</span>
              </label>
            )}

            {adhesiveEstimate && adhesiveEstimate.recommendedAdhesiveBags > 0 && (
              <div className="rounded-xl border border-stone-200 bg-white p-3 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-stone-900">Adhesive &amp; Grout Estimate</span>
                  <span className="text-[11px] text-stone-600 tabular-nums">
                    For {adhesiveEstimate.totalSqft} sq.ft covered
                  </span>
                </div>
                <p className="text-[11px] text-stone-600">
                  Recommended: <strong className="text-stone-900 tabular-nums">{adhesiveEstimate.recommendedAdhesiveBags} bag(s)</strong>{' '}
                  of 20 kg polymer tile adhesive (~35 sq.ft/bag) and{' '}
                  <strong className="text-stone-900 tabular-nums">{adhesiveEstimate.recommendedGroutKg} kg</strong> joint grout.
                </p>
                {recommendedAdhesives.length > 0 && (
                  <div className="space-y-1.5 pt-1 border-t border-stone-100">
                    {recommendedAdhesives.map((adh) => (
                      <div key={adh.id} className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => onOpenProductSlug?.(adh.online_slug)}
                          className="text-left font-medium text-stone-800 hover:underline truncate"
                        >
                          {adh.name} ({formatInr(adh.effective_price)}/{adh.base_unit_code})
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            onAddToCart({
                              key: `${adh.id}:default`,
                              item: adh,
                              variantId: null,
                              variantName: null,
                              unitPrice: Number(adh.effective_price),
                              mode: 'base',
                              qty: adhesiveEstimate.recommendedAdhesiveBags,
                              baseQty: adhesiveEstimate.recommendedAdhesiveBags,
                              wastagePct: 0,
                              sqftCovered: null,
                            })
                          }
                          className="h-7 px-2.5 rounded-lg border border-stone-300 bg-stone-50 hover:bg-stone-900 hover:text-white text-[11px] font-semibold shrink-0 transition-colors"
                        >
                          + Add {adhesiveEstimate.recommendedAdhesiveBags} {adh.base_unit_code}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {canOrder ? (
              <button
                type="button"
                disabled={!item.allow_negative_stock && item.item_type === 'goods' && calcSummary.baseQty > activeAvailable}
                onClick={handleAdd}
                className="w-full h-12 rounded-xl bg-stone-900 hover:bg-stone-800 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-45"
              >
                {addedFeedback ? (
                  <>
                    <IconCheck size={18} />
                    <span>Added to Shopping Bag</span>
                  </>
                ) : (
                  <>
                    <IconShoppingBagPlus size={18} />
                    <span>
                      Add {calcSummary.baseQty} {item.base_unit_code} to Bag · {formatInr(lineTotal)}
                    </span>
                  </>
                )}
              </button>
            ) : (
              <div className="space-y-2">
                <button
                  type="button"
                  disabled={alertSaving}
                  onClick={() => void handleToggleStockAlert()}
                  className={`w-full h-12 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors border ${
                    alertSubscribed
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100'
                      : 'border-stone-900 bg-stone-900 hover:bg-stone-800 text-white'
                  }`}
                >
                  {alertSubscribed ? <IconBellCheck size={18} /> : <IconBell size={18} />}
                  <span>
                    {alertSaving
                      ? 'Updating Alert...'
                      : alertSubscribed
                        ? 'Back-in-Stock Email Subscribed (Click to Cancel)'
                        : 'Notify Me When Back in Stock'}
                  </span>
                </button>
                {alertMessage && (
                  <p className="text-[11px] text-center text-stone-600">{alertMessage}</p>
                )}
              </div>
            )}
          </div>

          {/* Delivery Serviceability Pin-Code Pre-Checker */}
          <div className="rounded-2xl border border-stone-200 bg-white p-4 space-y-2.5 text-xs">
            <div className="flex items-center gap-1.5 font-semibold text-stone-900">
              <IconMapPin size={15} className="text-sky-700" />
              <span>Check Pincode Delivery Fee &amp; Lead Time</span>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={pinDraft}
                onChange={(e) => setPinDraft(e.target.value)}
                placeholder="Enter 6-digit pincode (e.g. 302001)"
                aria-label="Check delivery pincode"
                maxLength={10}
                className="flex-1 h-10 px-3 rounded-xl border border-stone-300 text-xs font-mono"
              />
              <button
                type="button"
                onClick={() => {
                  const clean = pinDraft.trim();
                  setCheckedPin(clean);
                  onPincodeChange?.(clean);
                }}
                className="h-10 px-4 rounded-xl bg-stone-900 hover:bg-stone-800 text-white font-semibold shrink-0"
              >
                Check
              </button>
            </div>
            {checkedPin.trim().length >= 3 && (
              matchedZone ? (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-[11px] text-emerald-900 space-y-0.5">
                  <p className="font-semibold">
                    Serviceable in {matchedZone.zone_name} · Estimated {matchedZone.estimated_days} day(s) dispatch
                  </p>
                  <p className="tabular-nums">
                    Delivery Fee: {matchedZone.delivery_charge === 0 ? 'Free' : formatInr(matchedZone.delivery_charge)}
                    {matchedZone.min_order_amount > 0 ? ` · Min order ${formatInr(matchedZone.min_order_amount)}` : ''}
                  </p>
                </div>
              ) : (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
                  Pincode {checkedPin} is outside local delivery zones.
                  {pickupEnabled
                    ? ' Free in-store pickup from our showroom is available at checkout.'
                    : ' Contact the showroom for custom transport dispatch.'}
                </div>
              )
            )}
          </div>

          {/* Description & Typed Specifications */}
          {(item.online_description || item.description) && (
            <div className="space-y-2">
              <h2 className="text-sm font-semibold text-stone-900">Product Overview</h2>
              <p className="text-sm leading-relaxed text-stone-600 whitespace-pre-line">
                {item.online_description || item.description}
              </p>
            </div>
          )}

          {specRows.length > 0 && (
            <div className="space-y-2.5">
              <h2 className="text-sm font-semibold text-stone-900">Technical Specifications</h2>
              <dl className="grid grid-cols-2 gap-x-6 gap-y-2.5 rounded-xl border border-stone-200 bg-white p-4 text-xs">
                {specRows.map(([k, v]) => (
                  <div key={k} className="border-b border-stone-100 pb-1.5">
                    <dt className="text-stone-500 capitalize">{k.replace(/_/g, ' ')}</dt>
                    <dd className="font-semibold text-stone-900 mt-0.5">
                      {typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v)}
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
        </div>
      </div>

      {/* Customer Reviews Section */}
      <section className="pt-8 border-t border-stone-200 grid grid-cols-1 lg:grid-cols-12 gap-8">
        <div className="lg:col-span-5 space-y-4">
          <div>
            <h2 className="text-lg font-bold text-stone-900">Customer Reviews</h2>
            <p className="text-xs text-stone-500 mt-0.5">
              {reviews.length} published showroom review(s)
            </p>
          </div>

          {reviews.length > 0 && (() => {
            const totalReviews = reviews.length;
            const avgScore =
              reviews.reduce((sum, r) => sum + Number(r.rating || 0), 0) / totalReviews;
            const starLevels = [5, 4, 3, 2, 1];
            return (
              <div
                aria-label="Rating summary"
                className="rounded-2xl border border-stone-200 bg-white p-5 space-y-3"
              >
                <div className="flex items-center justify-between gap-4 border-b border-stone-100 pb-3">
                  <div>
                    <div className="text-3xl font-bold text-stone-900 tabular-nums leading-none">
                      {avgScore.toFixed(1)}
                    </div>
                    <p className="text-[11px] text-stone-500 mt-1 tabular-nums">
                      out of 5 · {totalReviews} review{totalReviews === 1 ? '' : 's'}
                    </p>
                  </div>
                  <div className="flex items-center gap-0.5 text-amber-500" aria-hidden="true">
                    {[1, 2, 3, 4, 5].map((star) =>
                      star <= Math.round(avgScore) ? (
                        <IconStarFilled key={star} size={16} />
                      ) : (
                        <IconStar key={star} size={16} />
                      )
                    )}
                  </div>
                </div>
                <div className="space-y-1.5">
                  {starLevels.map((star) => {
                    const count = reviews.filter((r) => Math.round(Number(r.rating || 0)) === star).length;
                    const pct = Math.round((count / totalReviews) * 100);
                    return (
                      <div key={star} className="flex items-center gap-2.5 text-xs">
                        <span className="w-8 text-stone-700 font-medium tabular-nums shrink-0">
                          {star} ★
                        </span>
                        <div className="flex-1 h-2 rounded-full bg-stone-100 overflow-hidden">
                          <div
                            className="h-full rounded-full bg-amber-500 transition-all"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <span className="w-8 text-right text-stone-500 tabular-nums shrink-0">
                          {count}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })()}

          <form onSubmit={handleReviewSubmit} className="rounded-2xl border border-stone-200 bg-white p-5 space-y-3">
            <h3 className="text-sm font-semibold text-stone-900">Write a Review</h3>
            {revMessage && (
              <p className="text-xs text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-2">
                {revMessage}
              </p>
            )}
            <div className="flex items-center gap-1">
              {[1, 2, 3, 4, 5].map((star) => (
                <button
                  key={star}
                  type="button"
                  onClick={() => setRevRating(star)}
                  aria-label={`Rate ${star} out of 5 stars`}
                  className="p-1 text-amber-500"
                >
                  {star <= revRating ? <IconStarFilled size={20} /> : <IconStar size={20} />}
                </button>
              ))}
            </div>
            <input
              type="text"
              value={revTitle}
              onChange={(e) => setRevTitle(e.target.value)}
              placeholder="Headline (optional)"
              aria-label="Review headline"
              className="w-full h-10 px-3 rounded-lg border border-stone-300 text-xs"
            />
            <textarea
              required
              minLength={3}
              rows={3}
              value={revComment}
              onChange={(e) => setRevComment(e.target.value)}
              placeholder="Share finish quality, tile sizing consistency, or packaging feedback..."
              aria-label="Review comment"
              className="w-full p-3 rounded-lg border border-stone-300 text-xs"
            />
            <button
              type="submit"
              disabled={revSubmitting}
              className="h-10 px-4 rounded-xl bg-stone-900 text-white text-xs font-semibold disabled:opacity-50"
            >
              {revSubmitting ? 'Submitting...' : customerSession ? 'Submit Review' : 'Sign in to Review'}
            </button>
          </form>
        </div>

        <div className="lg:col-span-7 space-y-3">
          {reviews.length === 0 ? (
            <div className="rounded-2xl border border-stone-200 bg-white p-8 text-center text-sm text-stone-500">
              No published reviews yet for this product.
            </div>
          ) : (
            reviews.map((rev) => (
              <article key={rev.id} className="rounded-2xl border border-stone-200 bg-white p-5 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1 text-amber-500">
                    {Array.from({ length: rev.rating }).map((_, idx) => (
                      <IconStarFilled key={idx} size={14} />
                    ))}
                  </div>
                  <span className="text-[11px] text-stone-600 tabular-nums">
                    {new Date(rev.created_at).toLocaleDateString('en-IN')}
                  </span>
                </div>
                {rev.title && <h4 className="text-sm font-semibold text-stone-900">{rev.title}</h4>}
                <p className="text-xs leading-relaxed text-stone-600">{rev.comment}</p>
                <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px]">
                  <span className="font-medium text-stone-500">By {rev.customer_name}</span>
                  {rev.verified_buyer && (
                    <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                      <IconCheck size={12} />
                      <span>Verified Showroom Buyer</span>
                    </span>
                  )}
                </div>
              </article>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
