import {
  IconArrowLeft,
  IconCheck,
  IconCreditCard,
  IconDownload,
  IconFileText,
  IconPrinter,
  IconShoppingBagPlus,
  IconTruck,
} from '@tabler/icons-react';
import { useCallback, useEffect, useState } from 'react';
import { getOrderStatusLabel, getOrderTimelineSteps } from '../../core/orderWorkflow';
import type { PublishedStoreItemRecord, StoreOrderRecord } from '../../types/decorbiz';
import {
  formatInr,
  type StoreCartItem,
  type StoreConfigPayload,
  type StoreCustomerSession,
  type StoreOrderInvoicePayload,
} from './storeTypes';

interface StoreOrderDetailViewProps {
  orderNumber: string;
  config: StoreConfigPayload;
  items: PublishedStoreItemRecord[];
  customerSession: StoreCustomerSession | null;
  onBackToOrders: () => void;
  onOpenProduct: (slug: string) => void;
  onReorderItems: (lines: StoreCartItem[]) => void;
  onRequireAuth: () => void;
}

export function StoreOrderDetailView({
  orderNumber,
  config,
  items,
  customerSession,
  onBackToOrders,
  onOpenProduct,
  onReorderItems,
  onRequireAuth,
}: StoreOrderDetailViewProps) {
  const [order, setOrder] = useState<StoreOrderRecord | null>(null);
  const [invoice, setInvoice] = useState<StoreOrderInvoicePayload | null>(null);
  const [loading, setLoading] = useState(Boolean(customerSession));
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [retryingPay, setRetryingPay] = useState(false);
  const [downloadingHtml, setDownloadingHtml] = useState(false);

  // Guest phone lookup state when not signed in
  const [guestPhone, setGuestPhone] = useState('');
  const [guestChecking, setGuestChecking] = useState(false);

  const loadOrderAndInvoice = useCallback(async () => {
    if (!customerSession?.access_token) return;
    setLoading(true);
    setError(null);
    try {
      const [ordRes, invRes] = await Promise.all([
        fetch(`/api/store/orders/${encodeURIComponent(orderNumber)}`, {
          headers: { Authorization: `Bearer ${customerSession.access_token}` },
        }),
        fetch(`/api/store/orders/${encodeURIComponent(orderNumber)}/invoice`, {
          headers: { Authorization: `Bearer ${customerSession.access_token}` },
        }),
      ]);
      const ordData = await ordRes.json();
      if (!ordRes.ok) throw new Error(ordData?.error || 'Order not found.');
      setOrder(ordData.order as StoreOrderRecord);

      if (invRes.ok) {
        const invData = await invRes.json();
        setInvoice(invData.invoice as StoreOrderInvoicePayload);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load order details.');
    } finally {
      setLoading(false);
    }
  }, [customerSession?.access_token, orderNumber]);

  useEffect(() => {
    if (customerSession?.access_token) {
      void loadOrderAndInvoice();
    }
  }, [customerSession?.access_token, loadOrderAndInvoice]);

  const handleGuestLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!guestPhone.trim()) {
      setError('Enter the mobile phone number used at checkout.');
      return;
    }
    setGuestChecking(true);
    setError(null);
    try {
      const res = await fetch('/api/store/orders/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderNumber, phone: guestPhone.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'No matching order found.');
      setOrder(data.order as StoreOrderRecord);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to look up order.');
    } finally {
      setGuestChecking(false);
    }
  };

  const handleReorder = () => {
    if (!order) return;
    const matched: StoreCartItem[] = [];
    for (const line of order.lines || []) {
      const catItem = items.find((i) => i.id === line.item_id);
      if (!catItem) continue;
      const variant = line.variant_id
        ? (catItem.variants || []).find((v) => v.id === line.variant_id) || null
        : null;
      const baseQty = Math.max(1, Number(line.base_qty || 1));
      matched.push({
        key: `${catItem.id}:${variant?.id || 'default'}`,
        item: catItem,
        variantId: variant?.id || null,
        variantName: variant?.variant_name || line.variant_name || null,
        unitPrice: Number(variant ? variant.selling_price : catItem.effective_price),
        mode: catItem.product_line === 'tiles_slabs' ? 'boxes' : 'base',
        qty: baseQty,
        baseQty,
        wastagePct: 0,
        sqftCovered: null,
      });
    }
    if (matched.length === 0) {
      setError('None of the items in this order are currently published.');
      return;
    }
    onReorderItems(matched);
    setNotice(`Added ${matched.length} item(s) to your Shopping Bag.`);
  };

  const handleRequestSimilarQuote = async () => {
    if (!customerSession || !order) {
      onRequireAuth();
      return;
    }
    const cleanLines = (order.lines || [])
      .filter((l) => items.some((it) => it.id === l.item_id))
      .map((l) => ({
        itemId: l.item_id,
        variantId: l.variant_id,
        mode: (l.ordered_unit === 'sqft' ? 'sqft' : l.ordered_unit === 'box' ? 'boxes' : 'base') as 'sqft' | 'boxes' | 'base',
        qty: Math.max(1, Number(l.ordered_qty || l.base_qty || 1)),
        wastagePct: Number(l.wastage_pct || 0),
      }));

    if (cleanLines.length === 0) {
      setError('Products from this order must still be active in the catalogue to request a repeat quotation.');
      return;
    }
    if ((customerSession.customer.phone || '').replace(/\D/g, '').length < 10) {
      setError('Add a valid 10-digit phone number in your Profile tab before requesting a repeat quote.');
      return;
    }

    try {
      const res = await fetch('/api/store/quotations', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${customerSession.access_token}`,
        },
        body: JSON.stringify({
          customerName: customerSession.customer.full_name,
          customerEmail: customerSession.customer.email,
          customerPhone: customerSession.customer.phone,
          siteAddress: order.delivery_address || undefined,
          notes: `Repeat quotation based on order ${order.order_number}`,
          lines: cleanLines,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Could not create repeat quotation.');
      setNotice(`Quotation ${data.quotation?.quotation_number || ''} submitted from Order ${order.order_number}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to request repeat quotation.');
    }
  };

  const handleCancelOrder = async () => {
    if (!customerSession || !order?.id) return;
    setCancelling(true);
    setError(null);
    try {
      const res = await fetch(`/api/store/orders/${order.id}/cancel`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${customerSession.access_token}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Unable to cancel order.');
      setConfirmCancel(false);
      setNotice('Order cancelled and reserved stock released.');
      await loadOrderAndInvoice();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Cancellation failed.');
    } finally {
      setCancelling(false);
    }
  };

  const handleDownloadHtml = async () => {
    if (!customerSession || !order) return;
    setDownloadingHtml(true);
    setError(null);
    try {
      const res = await fetch(`/api/store/orders/${order.id || order.order_number}/invoice?format=html`, {
        headers: { Authorization: `Bearer ${customerSession.access_token}` },
      });
      if (!res.ok) throw new Error('Could not generate invoice file.');
      const htmlText = await res.text();
      const blob = new Blob([htmlText], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Invoice-${order.order_number.replace(/[^a-zA-Z0-9_-]/g, '')}.html`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Download failed.');
    } finally {
      setDownloadingHtml(false);
    }
  };

  if (!customerSession && !order) {
    return (
      <div className="max-w-2xl mx-auto px-4 py-12 space-y-6">
        <button
          type="button"
          onClick={onBackToOrders}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-stone-600 hover:text-stone-900"
        >
          <IconArrowLeft size={15} />
          <span>Back to My Orders</span>
        </button>

        <div className="rounded-2xl border border-stone-200 bg-white p-6 space-y-4 text-xs">
          <div>
            <h1 className="text-xl font-bold text-stone-900">Order {orderNumber}</h1>
            <p className="text-stone-600 mt-1">
              Sign in for full GST tax invoice &amp; self-service actions, or verify with your mobile number below.
            </p>
          </div>
          {error && (
            <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-red-700">
              {error}
            </div>
          )}
          <form onSubmit={handleGuestLookup} className="flex flex-col sm:flex-row gap-2">
            <input
              type="tel"
              required
              value={guestPhone}
              onChange={(e) => setGuestPhone(e.target.value)}
              placeholder="Checkout Mobile Number (10 digits)"
              aria-label="Mobile Phone"
              className="flex-1 h-10 px-3 rounded-xl border border-stone-300"
            />
            <button
              type="submit"
              disabled={guestChecking}
              className="h-10 px-4 rounded-xl bg-stone-900 text-white font-semibold"
            >
              {guestChecking ? 'Verifying...' : 'Verify & View'}
            </button>
          </form>
          <div className="pt-2 border-t border-stone-100">
            <button
              type="button"
              onClick={onRequireAuth}
              className="h-9 px-4 rounded-xl border border-stone-300 font-semibold text-stone-800 hover:bg-stone-50"
            >
              Sign In as Customer
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="max-w-5xl mx-auto px-4 py-12 space-y-4 animate-pulse">
        <div className="h-6 w-44 rounded bg-stone-200" />
        <div className="h-40 rounded-2xl bg-stone-200" />
        <div className="h-64 rounded-2xl bg-stone-100" />
      </div>
    );
  }

  if (!order) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-14 text-center space-y-4">
        <h1 className="text-2xl font-bold text-stone-900">Order {orderNumber} Not Found</h1>
        {error && <p className="text-xs text-red-700">{error}</p>}
        <button
          type="button"
          onClick={onBackToOrders}
          className="h-10 px-5 rounded-xl bg-stone-900 text-white text-xs font-semibold inline-flex items-center gap-1.5"
        >
          <IconArrowLeft size={14} />
          <span>Back to My Orders</span>
        </button>
      </div>
    );
  }

  const timeline = getOrderTimelineSteps(order);

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <button
          type="button"
          onClick={onBackToOrders}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-stone-600 hover:text-stone-900"
        >
          <IconArrowLeft size={15} />
          <span>Back to My Orders</span>
        </button>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {(order.lines || []).length > 0 && (
            <>
              <button
                type="button"
                onClick={handleReorder}
                className="h-9 px-3.5 rounded-xl border border-stone-300 bg-white hover:bg-stone-50 font-semibold text-stone-800 inline-flex items-center gap-1.5"
              >
                <IconShoppingBagPlus size={14} />
                <span>Re-order Items</span>
              </button>
              {customerSession && (
                <button
                  type="button"
                  onClick={() => void handleRequestSimilarQuote()}
                  className="h-9 px-3.5 rounded-xl border border-stone-300 bg-white hover:bg-stone-50 font-medium text-stone-700 inline-flex items-center gap-1.5"
                >
                  <IconFileText size={14} />
                  <span>Repeat Quote</span>
                </button>
              )}
            </>
          )}

          {customerSession && (
            <button
              type="button"
              disabled={downloadingHtml}
              onClick={() => void handleDownloadHtml()}
              className="h-9 px-3.5 rounded-xl border border-stone-300 bg-white hover:bg-stone-50 font-semibold text-stone-800 inline-flex items-center gap-1.5"
            >
              <IconDownload size={14} />
              <span>{downloadingHtml ? 'Saving...' : 'Download Invoice'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => window.print()}
            className="h-9 px-3.5 rounded-xl bg-stone-900 hover:bg-stone-800 text-white font-semibold inline-flex items-center gap-1.5"
          >
            <IconPrinter size={14} />
            <span>Print / PDF</span>
          </button>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700 print:hidden">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-900 print:hidden">
          {notice}
        </div>
      )}

      {/* Header & Stage Progress */}
      <div className="rounded-2xl border border-stone-200 bg-white p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-stone-100 pb-4">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-stone-500">
              {invoice?.seller.gstRegistered ? 'GST Tax Invoice & Order Tracker' : 'Showroom Order Summary'}
            </p>
            <h1 className="text-2xl font-bold font-mono text-stone-900 mt-0.5">{order.order_number}</h1>
            <p className="text-xs text-stone-500 mt-0.5">
              Placed on {new Date(order.created_at).toLocaleString('en-IN')} ·{' '}
              <span className="font-semibold text-sky-800">
                {getOrderStatusLabel(order.status, order.fulfillment_type)}
              </span>
            </p>
          </div>
          <div className="text-right text-xs space-y-1">
            <div className="text-xl font-bold text-stone-900 tabular-nums">{formatInr(order.grand_total)}</div>
            <div className="uppercase text-stone-500 font-medium">
              {order.payment_method.replace(/_/g, ' ')} · {order.payment_status}
            </div>
            {customerSession &&
              ['pending', 'confirmed'].includes(order.status) &&
              (confirmCancel ? (
                <div className="inline-flex items-center gap-1.5 pt-1 print:hidden">
                  <button
                    type="button"
                    disabled={cancelling}
                    onClick={() => void handleCancelOrder()}
                    className="h-8 px-3 rounded-lg bg-red-600 text-white font-semibold"
                  >
                    {cancelling ? 'Cancelling...' : 'Confirm Cancel'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmCancel(false)}
                    className="h-8 px-2.5 rounded-lg border border-stone-300 text-stone-700"
                  >
                    Keep
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmCancel(true)}
                  className="text-red-700 hover:underline font-medium pt-1 print:hidden"
                >
                  Cancel Order
                </button>
              ))}
          </div>
        </div>

        {/* 5-Stage Sequential Progress */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
          {timeline.steps.map((step) => {
            const cls =
              step.state === 'done'
                ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                : step.state === 'current'
                  ? 'border-sky-600 bg-white text-sky-900 ring-1 ring-sky-600'
                  : step.state === 'cancelled'
                    ? 'border-red-200 bg-red-50/50 text-red-700 opacity-75'
                    : 'border-stone-200 bg-stone-50 text-stone-400';
            return (
              <div key={step.key} className={`rounded-xl border px-3 py-2.5 text-xs space-y-0.5 ${cls}`}>
                <div className="flex items-center justify-between gap-1 font-semibold">
                  <span>
                    {step.number}. {step.label}
                  </span>
                  {step.state === 'done' && <IconCheck size={13} />}
                </div>
                <div className="text-[11px] opacity-80 tabular-nums">
                  {step.timestamp
                    ? new Date(step.timestamp).toLocaleString('en-IN', {
                        day: 'numeric',
                        month: 'short',
                        hour: '2-digit',
                        minute: '2-digit',
                      })
                    : step.state === 'current'
                      ? 'In Progress'
                      : 'Pending'}
                </div>
              </div>
            );
          })}
        </div>

        {order.delivery_trip && (
          <div className="rounded-xl border border-stone-200 bg-stone-50 p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 font-semibold text-stone-900">
              <IconTruck size={16} className="text-sky-700" />
              <span>Dispatch Trip: {order.delivery_trip.trip_number}</span>
            </div>
            <div className="text-stone-600 tabular-nums">
              {order.delivery_trip.trip_date ? `Date: ${order.delivery_trip.trip_date}` : ''}
              {order.delivery_trip.vehicle_no ? ` · Vehicle: ${order.delivery_trip.vehicle_no}` : ''}
            </div>
          </div>
        )}
      </div>

      {/* Billing & Printable Invoice Breakdown */}
      <div className="rounded-2xl border border-stone-200 bg-white p-6 space-y-6 text-xs">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 border-b border-stone-200 pb-5">
          <div className="space-y-1">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">Showroom Seller</p>
            <p className="text-sm font-bold text-stone-900">{invoice?.seller.name || config.storeName}</p>
            {invoice?.seller.gstin && (
              <p className="font-mono text-stone-700">GSTIN: {invoice.seller.gstin}</p>
            )}
            {(invoice?.seller.address || config.address) && (
              <p className="text-stone-600">{invoice?.seller.address || config.address}</p>
            )}
          </div>
          <div className="space-y-1 sm:text-right">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-stone-500">Billed / Shipped To</p>
            <p className="text-sm font-bold text-stone-900">
              {invoice?.buyer.companyName || order.customer_name || customerSession?.customer.full_name}
            </p>
            {invoice?.buyer.gstin && <p className="font-mono text-stone-700">Buyer GSTIN: {invoice.buyer.gstin}</p>}
            <p className="text-stone-600">
              {order.fulfillment_type === 'pickup'
                ? 'In-Store Showroom Pickup'
                : `${order.delivery_address || ''} ${order.delivery_pincode ? `(${order.delivery_pincode})` : ''}`}
            </p>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr className="border-b border-stone-200 text-[11px] uppercase text-stone-500">
                <th className="py-2 pr-3">Item Description</th>
                <th className="py-2 px-3">HSN</th>
                <th className="py-2 px-3 text-right">Dispatch Qty</th>
                <th className="py-2 px-3 text-right">Unit Rate</th>
                {invoice?.seller.gstRegistered && <th className="py-2 px-3 text-right">GST</th>}
                <th className="py-2 pl-3 text-right">Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-100">
              {(invoice?.lines || order.lines || []).map((line) => {
                const invLine = invoice ? (line as StoreOrderInvoicePayload['lines'][number]) : null;
                const matchedCat = items.find((it) => it.name === line.item_name);
                return (
                  <tr key={line.id}>
                    <td className="py-3 pr-3">
                      {matchedCat ? (
                        <button
                          type="button"
                          onClick={() => onOpenProduct(matchedCat.online_slug)}
                          className="font-semibold text-stone-900 hover:underline text-left"
                        >
                          {line.item_name}
                        </button>
                      ) : (
                        <span className="font-semibold text-stone-900">{line.item_name}</span>
                      )}
                      {line.variant_name && (
                        <span className="text-stone-500"> · {line.variant_name}</span>
                      )}
                      {line.ordered_unit === 'sqft' && (
                        <div className="text-[11px] text-stone-500 tabular-nums">
                          Room area calculated: {line.ordered_qty} sq.ft
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-3 font-mono text-stone-500">{invLine?.hsn_code || '—'}</td>
                    <td className="py-3 px-3 text-right font-medium tabular-nums">{line.base_qty}</td>
                    <td className="py-3 px-3 text-right tabular-nums">
                      {invLine ? formatInr(invLine.unit_price) : '—'}
                    </td>
                    {invoice?.seller.gstRegistered && (
                      <td className="py-3 px-3 text-right tabular-nums text-stone-600">
                        {invLine ? `${invLine.gst_rate}% (${formatInr(invLine.tax_amount)})` : '—'}
                      </td>
                    )}
                    <td className="py-3 pl-3 text-right font-bold text-stone-900 tabular-nums">
                      {formatInr(line.line_total)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        <div className="max-w-xs ml-auto border-t border-stone-200 pt-4 space-y-1.5">
          <div className="flex justify-between text-stone-600">
            <span>Subtotal</span>
            <span className="tabular-nums font-medium">{formatInr(order.subtotal)}</span>
          </div>
          {Number(order.discount_amount || 0) > 0 && (
            <div className="flex justify-between text-emerald-700">
              <span>Discount</span>
              <span className="tabular-nums font-medium">-{formatInr(order.discount_amount)}</span>
            </div>
          )}
          {invoice?.seller.gstRegistered && (
            <>
              <div className="flex justify-between text-stone-600">
                <span>Taxable Value</span>
                <span className="tabular-nums">{formatInr(invoice.taxableTotal)}</span>
              </div>
              <div className="flex justify-between text-stone-600">
                <span>CGST + SGST</span>
                <span className="tabular-nums">
                  {formatInr(invoice.cgstTotal)} + {formatInr(invoice.sgstTotal)}
                </span>
              </div>
            </>
          )}
          <div className="flex justify-between text-stone-600">
            <span>Delivery Charge</span>
            <span className="tabular-nums font-medium">{formatInr(order.delivery_charge)}</span>
          </div>
          <div className="flex justify-between text-sm font-bold text-stone-900 border-t border-stone-200 pt-2">
            <span>Grand Total</span>
            <span className="tabular-nums">{formatInr(order.grand_total)}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
