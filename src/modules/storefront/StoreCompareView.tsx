import { IconScale, IconShoppingBagPlus, IconTrash } from '@tabler/icons-react';
import {
  getItemFinishes,
  getItemShades,
  getItemSizeLabel,
  resolveItemSqftPerBox,
} from '../../core/storeCatalog';
import type { PublishedStoreItemRecord } from '../../types/decorbiz';
import { StoreImage } from './StoreImage';
import {
  formatInr,
  getProductImageSrc,
  LINE_FALLBACK_IMAGES,
  STORE_PRODUCT_LINE_LABELS,
  type StoreCartItem,
} from './storeTypes';

interface StoreCompareViewProps {
  items: PublishedStoreItemRecord[];
  compareIds: string[];
  onRemoveCompare: (itemId: string) => void;
  onClearCompare: () => void;
  onAddToCart: (line: StoreCartItem) => void;
  onOpenProduct: (slug: string) => void;
  onBrowseCatalogue: () => void;
}

export function StoreCompareView({
  items,
  compareIds,
  onRemoveCompare,
  onClearCompare,
  onAddToCart,
  onOpenProduct,
  onBrowseCatalogue,
}: StoreCompareViewProps) {
  const comparedItems = compareIds
    .map((id) => items.find((it) => it.id === id))
    .filter((it): it is PublishedStoreItemRecord => Boolean(it));

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-stone-200 pb-4">
        <div className="flex items-center gap-2.5">
          <IconScale size={22} className="text-stone-900" />
          <div>
            <h1 className="text-2xl font-bold text-stone-900">Product Specification Comparison</h1>
            <p className="text-xs text-stone-500">
              Comparing {comparedItems.length} of up to 4 shortlisted tiles, faucets, or bathware items.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {comparedItems.length > 0 && (
            <button
              type="button"
              onClick={onClearCompare}
              className="h-9 px-3.5 rounded-xl border border-stone-300 text-xs font-medium text-stone-700 hover:bg-stone-50"
            >
              Clear All
            </button>
          )}
          <button
            type="button"
            onClick={onBrowseCatalogue}
            className="h-9 px-4 rounded-xl bg-stone-900 text-white text-xs font-semibold hover:bg-stone-800"
          >
            Browse Catalogue
          </button>
        </div>
      </div>

      {comparedItems.length === 0 ? (
        <div className="rounded-2xl border border-stone-200 bg-white p-12 text-center space-y-4">
          <p className="text-sm text-stone-600">
            No products shortlisted yet. Use the Compare button on any product card or detail page to compare specs side by side.
          </p>
          <button
            type="button"
            onClick={onBrowseCatalogue}
            className="h-10 px-5 rounded-xl bg-stone-900 hover:bg-stone-800 text-white text-xs font-semibold"
          >
            Explore Showroom Catalogue
          </button>
        </div>
      ) : (
        <div className="rounded-2xl border border-stone-200 bg-white overflow-x-auto">
          <table className="w-full text-left text-xs min-w-[640px]">
            <thead>
              <tr className="border-b border-stone-200 align-top">
                <th className="p-4 w-44 text-[11px] font-semibold uppercase tracking-wider text-stone-500 bg-stone-50/70">
                  Specification
                </th>
                {comparedItems.map((item) => (
                  <th key={item.id} className="p-4 min-w-[200px] border-l border-stone-100">
                    <div className="space-y-2.5">
                      <div className="relative aspect-[4/3] rounded-xl overflow-hidden bg-stone-100 border border-stone-200">
                        <button
                          type="button"
                          onClick={() => onOpenProduct(item.online_slug)}
                          className="w-full h-full block"
                        >
                          <StoreImage
                            src={getProductImageSrc(item)}
                            fallbackSrc={LINE_FALLBACK_IMAGES[item.product_line] || LINE_FALLBACK_IMAGES.tiles_slabs}
                            alt={item.name}
                            width={320}
                            height={240}
                            className="w-full h-full object-cover"
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() => onRemoveCompare(item.id)}
                          aria-label={`Remove ${item.name} from compare`}
                          className="absolute top-2 right-2 w-7 h-7 rounded-full bg-white/95 border border-stone-200 text-stone-600 hover:text-red-600 flex items-center justify-center"
                        >
                          <IconTrash size={13} />
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => onOpenProduct(item.online_slug)}
                        className="text-sm font-bold text-stone-900 hover:underline text-left block"
                      >
                        {item.name}
                      </button>
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              <tr>
                <td className="p-4 font-medium text-stone-600 bg-stone-50/70">Selling Price</td>
                {comparedItems.map((item) => (
                  <td key={item.id} className="p-4 border-l border-stone-100">
                    <span className="text-base font-bold text-stone-900 tabular-nums">
                      {formatInr(item.effective_price)}
                    </span>{' '}
                    <span className="text-stone-500">/ {item.base_unit_code}</span>
                    {item.mrp && item.mrp > item.effective_price && (
                      <div className="text-[11px] text-stone-500 line-through tabular-nums">
                        MRP {formatInr(item.mrp)}
                      </div>
                    )}
                  </td>
                ))}
              </tr>

              <tr>
                <td className="p-4 font-medium text-stone-600 bg-stone-50/70">Brand &amp; Collection</td>
                {comparedItems.map((item) => (
                  <td key={item.id} className="p-4 border-l border-stone-100 text-stone-800">
                    <div className="font-semibold">{item.brand_name || 'Showroom Curated'}</div>
                    <div className="text-[11px] text-stone-500">
                      {STORE_PRODUCT_LINE_LABELS[item.product_line] || item.product_line}
                    </div>
                  </td>
                ))}
              </tr>

              <tr>
                <td className="p-4 font-medium text-stone-600 bg-stone-50/70">Size / Dimensions</td>
                {comparedItems.map((item) => (
                  <td key={item.id} className="p-4 border-l border-stone-100 font-medium text-stone-900">
                    {getItemSizeLabel(item) || 'Standard'}
                  </td>
                ))}
              </tr>

              <tr>
                <td className="p-4 font-medium text-stone-600 bg-stone-50/70">Finish &amp; Shade</td>
                {comparedItems.map((item) => {
                  const finishes = getItemFinishes(item);
                  const shades = getItemShades(item);
                  return (
                    <td key={item.id} className="p-4 border-l border-stone-100 text-stone-800">
                      <div>{finishes.length > 0 ? finishes.join(', ') : '—'}</div>
                      {shades.length > 0 && (
                        <div className="text-[11px] text-stone-500">{shades.join(', ')}</div>
                      )}
                    </td>
                  );
                })}
              </tr>

              <tr>
                <td className="p-4 font-medium text-stone-600 bg-stone-50/70">Coverage &amp; Sq.ft Rate</td>
                {comparedItems.map((item) => {
                  const cov = resolveItemSqftPerBox(item.specs);
                  return (
                    <td key={item.id} className="p-4 border-l border-stone-100 tabular-nums">
                      {cov ? (
                        <div>
                          <div className="font-semibold text-stone-900">{cov} sq.ft / box</div>
                          <div className="text-[11px] text-stone-600">
                            {formatInr(Number(item.effective_price) / cov)} / sq.ft approx.
                          </div>
                        </div>
                      ) : (
                        <span className="text-stone-400">Unit piece</span>
                      )}
                    </td>
                  );
                })}
              </tr>

              <tr>
                <td className="p-4 font-medium text-stone-600 bg-stone-50/70">Warranty</td>
                {comparedItems.map((item) => (
                  <td key={item.id} className="p-4 border-l border-stone-100 tabular-nums text-stone-800">
                    {item.warranty_months ? `${item.warranty_months} months` : 'Standard'}
                  </td>
                ))}
              </tr>

              <tr>
                <td className="p-4 font-medium text-stone-600 bg-stone-50/70">Stock Availability</td>
                {comparedItems.map((item) => (
                  <td key={item.id} className="p-4 border-l border-stone-100 tabular-nums">
                    <span className={item.in_stock ? 'font-semibold text-emerald-700' : 'font-semibold text-red-600'}>
                      {item.in_stock ? `In Stock (${item.available_qty} ${item.base_unit_code})` : 'Out of Stock'}
                    </span>
                  </td>
                ))}
              </tr>

              <tr>
                <td className="p-4 font-medium text-stone-600 bg-stone-50/70">Actions</td>
                {comparedItems.map((item) => (
                  <td key={item.id} className="p-4 border-l border-stone-100">
                    <div className="flex flex-col gap-2">
                      <button
                        type="button"
                        disabled={!item.in_stock && !item.allow_negative_stock && item.item_type === 'goods'}
                        onClick={() =>
                          onAddToCart({
                            key: `${item.id}:default`,
                            item,
                            variantId: null,
                            variantName: null,
                            unitPrice: Number(item.effective_price),
                            mode: item.product_line === 'tiles_slabs' ? 'boxes' : 'base',
                            qty: 1,
                            baseQty: 1,
                            wastagePct: 0,
                            sqftCovered: resolveItemSqftPerBox(item.specs),
                          })
                        }
                        className="h-9 px-3 rounded-xl bg-stone-900 hover:bg-stone-800 text-white font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-45"
                      >
                        <IconShoppingBagPlus size={14} />
                        <span>Add to Bag</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenProduct(item.online_slug)}
                        className="h-8 px-3 rounded-xl border border-stone-300 hover:bg-stone-50 font-medium text-stone-700"
                      >
                        Full Specifications
                      </button>
                    </div>
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
