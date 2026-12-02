import {
  IconArrowRight,
  IconAward,
  IconBuildingFactory2,
  IconSearch,
} from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import type { PublishedStoreItemRecord } from '../../types/decorbiz';
import { StoreImage } from './StoreImage';
import {
  formatInr,
  getProductImageSrc,
  LINE_FALLBACK_IMAGES,
  STORE_HERO_DEFAULT_IMAGE,
  STORE_PRODUCT_LINE_LABELS,
  type StorePublicBrandRecord,
} from './storeTypes';

interface StoreBrandsDirectoryViewProps {
  brands: StorePublicBrandRecord[];
  items: PublishedStoreItemRecord[];
  onSelectBrand: (brandId: string, brandName: string) => void;
  onSelectLine: (line: string) => void;
  onOpenProduct: (slug: string) => void;
  onBackToCatalogue: () => void;
}

interface EnrichedBrandEntry {
  id: string;
  name: string;
  primaryLine: string;
  linesCovered: string[];
  skuCount: number;
  inStockCount: number;
  maxWarrantyMonths: number;
  previewImage: string;
  fallbackImage: string;
  sampleItems: PublishedStoreItemRecord[];
}

export function StoreBrandsDirectoryView({
  brands,
  items,
  onSelectBrand,
  onSelectLine,
  onOpenProduct,
  onBackToCatalogue,
}: StoreBrandsDirectoryViewProps) {
  const [lineFilter, setLineFilter] = useState<string>('all');
  const [query, setQuery] = useState('');

  const brandEntries = useMemo<EnrichedBrandEntry[]>(() => {
    const map = new Map<
      string,
      {
        id: string;
        name: string;
        configuredLine: string | null;
        items: PublishedStoreItemRecord[];
      }
    >();

    for (const b of brands) {
      map.set(b.id, {
        id: b.id,
        name: b.name,
        configuredLine: b.product_line || null,
        items: [],
      });
    }

    for (const it of items) {
      if (!it.brand_id && !it.brand_name) continue;
      const key = it.brand_id || `name:${it.brand_name}`;
      const existing = map.get(key);
      if (existing) {
        existing.items.push(it);
      } else {
        map.set(key, {
          id: it.brand_id || key,
          name: it.brand_name || 'Showroom Curated',
          configuredLine: it.product_line,
          items: [it],
        });
      }
    }

    const entries: EnrichedBrandEntry[] = [];
    for (const entry of map.values()) {
      const lines = Array.from(
        new Set(
          [
            ...(entry.configuredLine ? [entry.configuredLine] : []),
            ...entry.items.map((i) => i.product_line),
          ].filter(Boolean)
        )
      );
      const primaryLine = lines[0] || 'tiles_slabs';
      const maxWarranty = entry.items.reduce(
        (max, it) => Math.max(max, Number(it.warranty_months || 0)),
        0
      );
      const previewItem = entry.items.find((i) => Boolean(i.primary_image_file_id)) || entry.items[0];
      const fallbackImage = LINE_FALLBACK_IMAGES[primaryLine] || STORE_HERO_DEFAULT_IMAGE;

      entries.push({
        id: entry.id,
        name: entry.name,
        primaryLine,
        linesCovered: lines,
        skuCount: entry.items.length,
        inStockCount: entry.items.filter((i) => i.in_stock).length,
        maxWarrantyMonths: maxWarranty,
        previewImage: previewItem ? getProductImageSrc(previewItem) : fallbackImage,
        fallbackImage,
        sampleItems: entry.items.slice(0, 2),
      });
    }

    return entries.sort((a, b) => {
      if (b.skuCount !== a.skuCount) return b.skuCount - a.skuCount;
      return a.name.localeCompare(b.name);
    });
  }, [brands, items]);

  const filteredBrands = useMemo(() => {
    const q = query.trim().toLowerCase();
    return brandEntries.filter((b) => {
      if (lineFilter !== 'all') {
        if (lineFilter === 'bathware') {
          if (!b.linesCovered.includes('sanitaryware') && !b.linesCovered.includes('faucets_cp')) {
            return false;
          }
        } else if (!b.linesCovered.includes(lineFilter)) {
          return false;
        }
      }
      if (q && !b.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [brandEntries, lineFilter, query]);

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-stone-200 pb-5">
        <div className="space-y-1">
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-stone-500">
            Authorized Showroom Partners
          </p>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-stone-900">
            Brands &amp; Architectural Collections
          </h1>
          <p className="text-xs sm:text-sm text-stone-600 max-w-2xl">
            Browse verified manufacturer collections carried in our warehouse with genuine factory warranties and live batch inventory.
          </p>
        </div>
        <button
          type="button"
          onClick={onBackToCatalogue}
          className="h-10 px-4 rounded-xl border border-stone-300 bg-white hover:bg-stone-50 text-xs font-semibold text-stone-800 shrink-0"
        >
          View Full Catalogue
        </button>
      </div>

      {/* Filter & Search Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          {[
            { key: 'all', label: 'All Partners' },
            { key: 'tiles_slabs', label: 'Tiles & Slabs' },
            { key: 'bathware', label: 'Bathware & Faucets' },
            { key: 'tile_adhesive', label: 'Tile Adhesives' },
          ].map((tab) => {
            const active = lineFilter === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setLineFilter(tab.key)}
                className={`h-9 px-3.5 rounded-lg border font-medium transition-colors ${
                  active
                    ? 'border-stone-900 bg-stone-900 text-white'
                    : 'border-stone-300 bg-white text-stone-700 hover:border-stone-500'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="relative w-full sm:w-64">
          <IconSearch size={14} className="absolute left-3 top-3 text-stone-400" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by brand name..."
            aria-label="Filter brands by name"
            className="w-full h-10 pl-8 pr-3 rounded-xl border border-stone-300 bg-white text-xs text-stone-900"
          />
        </div>
      </div>

      {filteredBrands.length === 0 ? (
        <div className="rounded-2xl border border-stone-200 bg-white p-12 text-center space-y-3">
          <IconBuildingFactory2 size={28} className="mx-auto text-stone-300" />
          <p className="text-sm font-semibold text-stone-900">No matching brands found</p>
          <p className="text-xs text-stone-600">
            Clear your search or select another collection line to view showroom partner brands.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {filteredBrands.map((brand) => {
            const lineSummary = brand.linesCovered
              .map((l) => STORE_PRODUCT_LINE_LABELS[l] || l.replace(/_/g, ' '))
              .join(' · ');

            return (
              <article
                key={brand.id}
                className="rounded-2xl border border-stone-200 bg-white overflow-hidden flex flex-col justify-between hover:border-stone-400 transition-colors"
              >
                <div>
                  <div className="relative aspect-[16/9] bg-stone-100 overflow-hidden">
                    <StoreImage
                      src={brand.previewImage}
                      fallbackSrc={brand.fallbackImage}
                      alt={brand.name}
                      width={640}
                      height={360}
                      className="w-full h-full object-cover"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-stone-950/85 via-stone-950/25 to-transparent p-5 flex items-end justify-between text-white">
                      <div>
                        <p className="text-[11px] uppercase tracking-wider text-stone-300">
                          {lineSummary || 'Architectural Collection'}
                        </p>
                        <h2 className="text-xl font-bold tracking-tight mt-0.5">{brand.name}</h2>
                      </div>
                      <span className="w-10 h-10 rounded-xl bg-white/15 backdrop-blur-xs border border-white/25 flex items-center justify-center text-sm font-bold shrink-0">
                        {brand.name.slice(0, 2).toUpperCase()}
                      </span>
                    </div>
                  </div>

                  <div className="p-5 space-y-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-stone-600 tabular-nums border-b border-stone-100 pb-3">
                      <span>
                        <strong className="text-stone-900">{brand.skuCount}</strong> published SKU
                        {brand.skuCount === 1 ? '' : 's'} ·{' '}
                        <span className="text-emerald-700 font-medium">{brand.inStockCount} ready</span>
                      </span>
                      {brand.maxWarrantyMonths > 0 && (
                        <span className="inline-flex items-center gap-1 font-medium text-stone-800">
                          <IconAward size={14} className="text-amber-600" />
                          <span>Up to {brand.maxWarrantyMonths} mo warranty</span>
                        </span>
                      )}
                    </div>

                    {brand.sampleItems.length > 0 ? (
                      <div className="space-y-1.5">
                        <p className="text-[11px] font-medium text-stone-500">Featured from {brand.name}</p>
                        {brand.sampleItems.map((it) => (
                          <button
                            key={it.id}
                            type="button"
                            onClick={() => onOpenProduct(it.online_slug)}
                            className="w-full flex items-center justify-between gap-2 text-left py-1 hover:underline text-stone-800"
                          >
                            <span className="truncate font-medium">{it.name}</span>
                            <span className="font-semibold text-stone-900 tabular-nums shrink-0">
                              {formatInr(it.effective_price)}
                            </span>
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="text-stone-500">
                        Explore showroom {lineSummary.toLowerCase() || 'selections'} from {brand.name}.
                      </p>
                    )}
                  </div>
                </div>

                <div className="px-5 pb-5 pt-2 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (!brand.id.startsWith('name:') && brand.skuCount > 0) {
                        onSelectBrand(brand.id, brand.name);
                      } else {
                        onSelectLine(brand.primaryLine);
                      }
                    }}
                    className="flex-1 h-10 px-4 rounded-xl bg-stone-900 hover:bg-stone-800 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                  >
                    <span>Explore Collection</span>
                    <IconArrowRight size={14} />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
