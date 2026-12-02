import {
  IconCalculator,
  IconCheck,
  IconFileText,
  IconPlus,
  IconShoppingBagPlus,
  IconTrash,
} from '@tabler/icons-react';
import { useMemo, useState } from 'react';
import {
  computeTileAdhesiveEstimate,
  computeTileOrderQty,
  resolveItemSqftPerBox,
  TILE_ROOM_PRESETS,
} from '../../core/storeCatalog';
import type { PublishedStoreItemRecord } from '../../types/decorbiz';
import {
  formatInr,
  type StoreCartItem,
  type StoreCustomerSession,
} from './storeTypes';

interface RoomRow {
  id: string;
  label: string;
  lengthFt: number;
  widthFt: number;
  itemId: string;
  addWastage: boolean;
}

interface StoreRoomCalculatorViewProps {
  items: PublishedStoreItemRecord[];
  customerSession: StoreCustomerSession | null;
  onAddMultipleToCart: (lines: StoreCartItem[]) => void;
  onOpenProduct: (slug: string) => void;
  onRequireAuth: () => void;
  onBackToCatalogue: () => void;
}

export function StoreRoomCalculatorView({
  items,
  customerSession,
  onAddMultipleToCart,
  onOpenProduct,
  onRequireAuth,
  onBackToCatalogue,
}: StoreRoomCalculatorViewProps) {
  const tileItems = useMemo(
    () => items.filter((it) => it.product_line === 'tiles_slabs'),
    [items]
  );
  const adhesiveItems = useMemo(
    () => items.filter((it) => it.product_line === 'tile_adhesive' && it.in_stock),
    [items]
  );

  const defaultTileId = tileItems[0]?.id || items[0]?.id || '';

  const [rooms, setRooms] = useState<RoomRow[]>(() => [
    {
      id: 'room-1',
      label: 'Living Room',
      lengthFt: 12,
      widthFt: 16,
      itemId: defaultTileId,
      addWastage: true,
    },
    {
      id: 'room-2',
      label: 'Master Bathroom',
      lengthFt: 6,
      widthFt: 8,
      itemId: defaultTileId,
      addWastage: true,
    },
  ]);

  const [includeAdhesive, setIncludeAdhesive] = useState<boolean>(adhesiveItems.length > 0);
  const [selectedAdhesiveId, setSelectedAdhesiveId] = useState<string>(adhesiveItems[0]?.id || '');

  // Quotation submission state
  const [quoteOpen, setQuoteOpen] = useState(false);
  const [qtName, setQtName] = useState(customerSession?.customer.full_name || '');
  const [qtEmail, setQtEmail] = useState(customerSession?.customer.email || '');
  const [qtPhone, setQtPhone] = useState(customerSession?.customer.phone || '');
  const [qtAddress, setQtAddress] = useState(customerSession?.customer.default_address || '');
  const [qtSubmitting, setQtSubmitting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const computedRooms = useMemo(() => {
    return rooms.map((r) => {
      const selectedItem =
        tileItems.find((i) => i.id === r.itemId) ||
        items.find((i) => i.id === r.itemId) ||
        tileItems[0] ||
        null;
      const areaSqft = Math.max(1, Math.round((Number(r.lengthFt) || 1) * (Number(r.widthFt) || 1) * 100) / 100);
      const sqftPerBox = selectedItem ? resolveItemSqftPerBox(selectedItem.specs) : null;
      const effectiveCoverage = sqftPerBox || 16;
      const calc = computeTileOrderQty({
        mode: 'sqft',
        inputQty: areaSqft,
        sqftPerBox: effectiveCoverage,
        wastagePct: r.addWastage ? 10 : 0,
      });
      const unitPrice = selectedItem ? Number(selectedItem.effective_price) : 0;
      const lineTotal = calc.baseQty * unitPrice;

      return {
        room: r,
        item: selectedItem,
        areaSqft,
        sqftPerBox: effectiveCoverage,
        hasExplicitCoverage: Boolean(sqftPerBox),
        boxesNeeded: calc.baseQty,
        sqftCovered: calc.sqftCovered ?? areaSqft,
        lineTotal,
      };
    });
  }, [rooms, tileItems, items]);

  const totalAreaSqft = computedRooms.reduce((sum, c) => sum + c.areaSqft, 0);
  const totalBoxes = computedRooms.reduce((sum, c) => sum + c.boxesNeeded, 0);
  const totalCoveredSqft = computedRooms.reduce((sum, c) => sum + c.sqftCovered, 0);
  const tilesSubtotal = computedRooms.reduce((sum, c) => sum + c.lineTotal, 0);

  const adhesiveEst = useMemo(
    () => computeTileAdhesiveEstimate(totalCoveredSqft),
    [totalCoveredSqft]
  );

  const activeAdhesive =
    adhesiveItems.find((a) => a.id === selectedAdhesiveId) || adhesiveItems[0] || null;
  const adhesiveTotal =
    includeAdhesive && activeAdhesive
      ? adhesiveEst.recommendedAdhesiveBags * Number(activeAdhesive.effective_price)
      : 0;

  const projectGrandTotal = tilesSubtotal + adhesiveTotal;

  const buildCartLines = (): StoreCartItem[] => {
    const out: StoreCartItem[] = [];
    for (const c of computedRooms) {
      if (!c.item) continue;
      out.push({
        key: `${c.item.id}:default`,
        item: c.item,
        variantId: null,
        variantName: null,
        unitPrice: Number(c.item.effective_price),
        mode: c.hasExplicitCoverage ? 'sqft' : 'boxes',
        qty: c.hasExplicitCoverage ? c.areaSqft : c.boxesNeeded,
        baseQty: c.boxesNeeded,
        wastagePct: c.hasExplicitCoverage && c.room.addWastage ? 10 : 0,
        sqftCovered: c.sqftCovered,
      });
    }
    if (includeAdhesive && activeAdhesive && adhesiveEst.recommendedAdhesiveBags > 0) {
      out.push({
        key: `${activeAdhesive.id}:default`,
        item: activeAdhesive,
        variantId: null,
        variantName: null,
        unitPrice: Number(activeAdhesive.effective_price),
        mode: 'base',
        qty: adhesiveEst.recommendedAdhesiveBags,
        baseQty: adhesiveEst.recommendedAdhesiveBags,
        wastagePct: 0,
        sqftCovered: null,
      });
    }
    return out;
  };

  const handleAddBoqToBag = () => {
    const built = buildCartLines();
    if (built.length === 0) {
      setError('Select at least one published tile item for your project rooms.');
      return;
    }
    setError(null);
    onAddMultipleToCart(built);
    setNotice(`Added ${built.length} project BOQ line(s) (${totalBoxes} tile box(es)) to your Shopping Bag.`);
  };

  const handleSubmitQuote = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const built = buildCartLines();
    if (built.length === 0) {
      setError('Add at least one room with a selected tile before requesting a quotation.');
      return;
    }

    const nameVal = (qtName || customerSession?.customer.full_name || '').trim();
    const emailVal = (qtEmail || customerSession?.customer.email || '').trim();
    const phoneVal = (qtPhone || customerSession?.customer.phone || '').trim();

    if (!nameVal || !emailVal || phoneVal.replace(/\D/g, '').length < 10) {
      setError('Enter your name, email address, and a valid 10-digit phone number.');
      return;
    }

    // Aggregate quantities per itemId for clean server quotation lines
    const aggMap = new Map<string, { itemId: string; mode: 'boxes' | 'sqft' | 'base'; qty: number; wastagePct: number }>();
    for (const line of built) {
      const existing = aggMap.get(line.item.id);
      if (existing) {
        existing.qty = Math.round((existing.qty + line.qty) * 100) / 100;
      } else {
        aggMap.set(line.item.id, {
          itemId: line.item.id,
          mode: line.mode,
          qty: line.qty,
          wastagePct: line.wastagePct,
        });
      }
    }

    const roomNotes = computedRooms
      .map(
        (c) =>
          `${c.room.label}: ${c.room.lengthFt}×${c.room.widthFt} ft (${c.areaSqft} sq.ft) → ${c.boxesNeeded} boxes`
      )
      .join('; ');

    setQtSubmitting(true);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (customerSession?.access_token) {
        headers.Authorization = `Bearer ${customerSession.access_token}`;
      }
      const res = await fetch('/api/store/quotations', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          customerName: nameVal,
          customerEmail: emailVal,
          customerPhone: phoneVal,
          siteAddress: qtAddress.trim() || undefined,
          notes: `Room BOQ Estimate: ${roomNotes}`.slice(0, 480),
          lines: Array.from(aggMap.values()),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Could not submit project quotation.');
      setQuoteOpen(false);
      setNotice(`Quotation ${data.quotation?.quotation_number || ''} submitted! Our team will send batch pricing shortly.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit quotation request.');
    } finally {
      setQtSubmitting(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-stone-200 pb-5">
        <div className="space-y-1">
          <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.18em] text-stone-500">
            <IconCalculator size={14} />
            <span>Multi-Surface Estimator</span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-stone-900">
            Room Tile Calculator &amp; Project BOQ
          </h1>
          <p className="text-xs sm:text-sm text-stone-600 max-w-2xl">
            Add rooms or walls by feet, pair each space with showroom tiles, calculate wastage-adjusted box counts and polymer adhesive bags, and push everything to your bag or quotation in one click.
          </p>
        </div>
        <button
          type="button"
          onClick={onBackToCatalogue}
          className="h-10 px-4 rounded-xl border border-stone-300 bg-white hover:bg-stone-50 text-xs font-semibold text-stone-800 shrink-0"
        >
          Back to Catalogue
        </button>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-900 flex items-center gap-2">
          <IconCheck size={15} className="shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        {/* Left: Rooms Builder */}
        <div className="lg:col-span-8 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-stone-900">
              Rooms &amp; Surfaces ({rooms.length})
            </h2>
            <div className="flex flex-wrap items-center gap-1.5">
              {TILE_ROOM_PRESETS.slice(0, 3).map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() =>
                    setRooms((prev) => [
                      ...prev,
                      {
                        id: `room-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                        label: p.shortLabel,
                        lengthFt: p.lengthFt,
                        widthFt: p.widthFt,
                        itemId: defaultTileId,
                        addWastage: true,
                      },
                    ])
                  }
                  className="h-8 px-2.5 rounded-lg border border-stone-300 bg-white hover:bg-stone-50 text-[11px] font-medium text-stone-700"
                >
                  + {p.shortLabel}
                </button>
              ))}
              <button
                type="button"
                onClick={() =>
                  setRooms((prev) => [
                    ...prev,
                    {
                      id: `room-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                      label: `Surface ${prev.length + 1}`,
                      lengthFt: 10,
                      widthFt: 12,
                      itemId: defaultTileId,
                      addWastage: true,
                    },
                  ])
                }
                className="h-8 px-3 rounded-lg bg-stone-900 text-white text-xs font-semibold inline-flex items-center gap-1"
              >
                <IconPlus size={13} />
                <span>Add Custom Room</span>
              </button>
            </div>
          </div>

          {tileItems.length === 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900">
              No tile SKUs are currently published in stock. Publish tile products in ERP Online Store to compute live box totals.
            </div>
          )}

          <div className="space-y-4">
            {computedRooms.map((entry, idx) => (
              <div
                key={entry.room.id}
                className="rounded-2xl border border-stone-200 bg-white p-5 space-y-4 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 pb-3">
                  <div className="flex items-center gap-2 flex-1 min-w-[200px]">
                    <span className="w-6 h-6 rounded-md bg-stone-900 text-white text-[11px] font-bold flex items-center justify-center tabular-nums shrink-0">
                      {idx + 1}
                    </span>
                    <input
                      type="text"
                      value={entry.room.label}
                      onChange={(e) =>
                        setRooms((prev) =>
                          prev.map((r) => (r.id === entry.room.id ? { ...r, label: e.target.value } : r))
                        )
                      }
                      aria-label={`Room ${idx + 1} label`}
                      className="h-9 px-2.5 rounded-lg border border-stone-300 font-semibold text-stone-900 flex-1 max-w-xs"
                    />
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-stone-600 tabular-nums font-medium">
                      Area: <strong className="text-stone-900">{entry.areaSqft} sq.ft</strong>
                    </span>
                    {rooms.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setRooms((prev) => prev.filter((r) => r.id !== entry.room.id))
                        }
                        aria-label={`Remove ${entry.room.label}`}
                        className="text-stone-400 hover:text-red-600 p-1"
                      >
                        <IconTrash size={15} />
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-12 gap-3 items-end">
                  <div className="col-span-1 sm:col-span-2">
                    <label className="block text-[11px] font-medium text-stone-600 mb-1">
                      Length (ft)
                    </label>
                    <input
                      type="number"
                      min={1}
                      step="any"
                      value={entry.room.lengthFt}
                      onChange={(e) =>
                        setRooms((prev) =>
                          prev.map((r) =>
                            r.id === entry.room.id
                              ? { ...r, lengthFt: Math.max(0.5, Number(e.target.value) || 1) }
                              : r
                          )
                        )
                      }
                      className="w-full h-10 px-2.5 rounded-lg border border-stone-300 tabular-nums font-semibold"
                    />
                  </div>
                  <div className="col-span-1 sm:col-span-2">
                    <label className="block text-[11px] font-medium text-stone-600 mb-1">
                      Width / Ht (ft)
                    </label>
                    <input
                      type="number"
                      min={1}
                      step="any"
                      value={entry.room.widthFt}
                      onChange={(e) =>
                        setRooms((prev) =>
                          prev.map((r) =>
                            r.id === entry.room.id
                              ? { ...r, widthFt: Math.max(0.5, Number(e.target.value) || 1) }
                              : r
                          )
                        )
                      }
                      className="w-full h-10 px-2.5 rounded-lg border border-stone-300 tabular-nums font-semibold"
                    />
                  </div>
                  <div className="col-span-2 sm:col-span-5">
                    <label className="block text-[11px] font-medium text-stone-600 mb-1">
                      Select Showroom Tile / Slab
                    </label>
                    <select
                      value={entry.item?.id || ''}
                      onChange={(e) =>
                        setRooms((prev) =>
                          prev.map((r) =>
                            r.id === entry.room.id ? { ...r, itemId: e.target.value } : r
                          )
                        )
                      }
                      className="w-full h-10 px-2.5 rounded-lg border border-stone-300 bg-white"
                    >
                      {(tileItems.length > 0 ? tileItems : items).map((it) => {
                        const cov = resolveItemSqftPerBox(it.specs);
                        return (
                          <option key={it.id} value={it.id}>
                            {it.name} — {formatInr(it.effective_price)}/{it.base_unit_code}
                            {cov ? ` (${cov} sq.ft/box)` : ''}
                          </option>
                        );
                      })}
                    </select>
                  </div>
                  <div className="col-span-2 sm:col-span-3 rounded-xl bg-stone-50 border border-stone-200 px-3 py-2 text-right">
                    <div className="text-[11px] text-stone-500 tabular-nums">
                      {entry.boxesNeeded} {entry.item?.base_unit_code || 'BOX'} ({entry.sqftCovered} sq.ft)
                    </div>
                    <div className="text-sm font-bold text-stone-900 tabular-nums">
                      {formatInr(entry.lineTotal)}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <label className="inline-flex items-center gap-2 text-stone-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={entry.room.addWastage}
                      onChange={(e) =>
                        setRooms((prev) =>
                          prev.map((r) =>
                            r.id === entry.room.id ? { ...r, addWastage: e.target.checked } : r
                          )
                        )
                      }
                      className="w-4 h-4 accent-stone-900"
                    />
                    <span>Include +10% cutting &amp; skirting wastage ({entry.sqftPerBox} sq.ft/box)</span>
                  </label>
                  {entry.item && (
                    <button
                      type="button"
                      onClick={() => onOpenProduct(entry.item!.online_slug)}
                      className="text-sky-700 hover:underline font-medium"
                    >
                      Inspect SKU Specs →
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Right: Project BOQ Summary */}
        <aside className="lg:col-span-4 space-y-4">
          <div className="rounded-2xl border border-stone-200 bg-white p-5 space-y-4 text-xs sticky top-24">
            <h2 className="text-base font-bold text-stone-900 border-b border-stone-100 pb-3">
              Bill of Quantities (BOQ)
            </h2>

            <dl className="space-y-2 text-stone-700">
              <div className="flex justify-between">
                <dt>Net Room Area</dt>
                <dd className="font-semibold text-stone-900 tabular-nums">{totalAreaSqft} sq.ft</dd>
              </div>
              <div className="flex justify-between">
                <dt>Total Boxes Covered</dt>
                <dd className="font-semibold text-stone-900 tabular-nums">
                  {totalBoxes} box(es) · {Math.round(totalCoveredSqft * 100) / 100} sq.ft
                </dd>
              </div>
              <div className="flex justify-between">
                <dt>Recommended Adhesive</dt>
                <dd className="font-semibold text-stone-900 tabular-nums">
                  {adhesiveEst.recommendedAdhesiveBags} bag(s) · {adhesiveEst.recommendedGroutKg} kg grout
                </dd>
              </div>
            </dl>

            {adhesiveItems.length > 0 && (
              <div className="rounded-xl border border-stone-200 bg-stone-50 p-3 space-y-2">
                <label className="flex items-center gap-2 font-semibold text-stone-900 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeAdhesive}
                    onChange={(e) => setIncludeAdhesive(e.target.checked)}
                    className="w-4 h-4 accent-stone-900"
                  />
                  <span>Include {adhesiveEst.recommendedAdhesiveBags} adhesive bag(s) in BOQ</span>
                </label>
                {includeAdhesive && (
                  <select
                    value={activeAdhesive?.id || ''}
                    onChange={(e) => setSelectedAdhesiveId(e.target.value)}
                    aria-label="Select tile adhesive"
                    className="w-full h-9 px-2.5 rounded-lg border border-stone-300 bg-white text-xs"
                  >
                    {adhesiveItems.map((adh) => (
                      <option key={adh.id} value={adh.id}>
                        {adh.name} ({formatInr(adh.effective_price)}/{adh.base_unit_code})
                      </option>
                    ))}
                  </select>
                )}
              </div>
            )}

            <div className="border-t border-stone-200 pt-3 flex items-baseline justify-between">
              <span className="text-sm font-semibold text-stone-900">Estimated Total</span>
              <span className="text-xl font-bold text-stone-900 tabular-nums">
                {formatInr(projectGrandTotal)}
              </span>
            </div>

            <div className="space-y-2">
              <button
                type="button"
                onClick={handleAddBoqToBag}
                disabled={computedRooms.every((c) => !c.item)}
                className="w-full h-11 rounded-xl bg-stone-900 hover:bg-stone-800 text-white font-semibold inline-flex items-center justify-center gap-2 disabled:opacity-50"
              >
                <IconShoppingBagPlus size={16} />
                <span>Add All BOQ Items to Bag</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  if (!customerSession && !quoteOpen) {
                    setQtName('');
                    setQtEmail('');
                    setQtPhone('');
                  }
                  setQuoteOpen((v) => !v);
                }}
                className="w-full h-10 rounded-xl border border-stone-300 bg-white hover:bg-stone-50 text-stone-800 font-semibold inline-flex items-center justify-center gap-2"
              >
                <IconFileText size={15} />
                <span>Request Formal Contractor Quote</span>
              </button>
            </div>

            {quoteOpen && (
              <form onSubmit={handleSubmitQuote} className="space-y-2.5 pt-2 border-t border-stone-200">
                {!customerSession && (
                  <p className="text-[11px] text-stone-600">
                    Submit directly below or{' '}
                    <button
                      type="button"
                      onClick={onRequireAuth}
                      className="text-sky-700 font-semibold hover:underline"
                    >
                      sign in
                    </button>{' '}
                    to track quote responses under your profile.
                  </p>
                )}
                <input
                  type="text"
                  required
                  value={qtName}
                  onChange={(e) => setQtName(e.target.value)}
                  placeholder="Full Name / Contractor Firm"
                  aria-label="Full Name"
                  className="w-full h-9 px-3 rounded-lg border border-stone-300"
                />
                <input
                  type="email"
                  required
                  value={qtEmail}
                  onChange={(e) => setQtEmail(e.target.value)}
                  placeholder="Email Address"
                  aria-label="Email Address"
                  className="w-full h-9 px-3 rounded-lg border border-stone-300"
                />
                <input
                  type="tel"
                  required
                  value={qtPhone}
                  onChange={(e) => setQtPhone(e.target.value)}
                  placeholder="Mobile Phone (10+ digits)"
                  aria-label="Mobile Phone"
                  className="w-full h-9 px-3 rounded-lg border border-stone-300"
                />
                <input
                  type="text"
                  value={qtAddress}
                  onChange={(e) => setQtAddress(e.target.value)}
                  placeholder="Project Site Address (Optional)"
                  aria-label="Site Address"
                  className="w-full h-9 px-3 rounded-lg border border-stone-300"
                />
                <button
                  type="submit"
                  disabled={qtSubmitting}
                  className="w-full h-10 rounded-xl bg-sky-700 hover:bg-sky-600 text-white font-semibold disabled:opacity-50"
                >
                  {qtSubmitting ? 'Submitting BOQ Quote...' : 'Submit BOQ Quotation Request'}
                </button>
              </form>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
