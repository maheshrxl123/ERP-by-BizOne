import {
  IconBuilding,
  IconCheck,
  IconCreditCard,
  IconDownload,
  IconEdit,
  IconExternalLink,
  IconFileText,
  IconHeartFilled,
  IconLogout,
  IconMapPin,
  IconPackage,
  IconPlus,
  IconPrinter,
  IconRefresh,
  IconShieldLock,
  IconShoppingBagPlus,
  IconTrash,
  IconUser,
} from '@tabler/icons-react';
import { useCallback, useEffect, useState } from 'react';
import { getOrderStatusLabel, getOrderTimelineSteps } from '../../core/orderWorkflow';
import type {
  CustomerSavedAddress,
  PublishedStoreItemRecord,
  StoreOrderRecord,
  StoreQuotationRequestRecord,
} from '../../types/decorbiz';
import { StoreImage } from './StoreImage';
import {
  formatInr,
  getProductImageSrc,
  LINE_FALLBACK_IMAGES,
  type StoreCartItem,
  type StoreConfigPayload,
  type StoreCustomerSession,
  type StoreOrderInvoicePayload,
} from './storeTypes';

type AccountTabKey = 'overview' | 'saved' | 'orders' | 'quotations' | 'profile' | 'security';
type OrderFilterKey = 'all' | 'active' | 'delivered' | 'cancelled';

function loadRazorpayCheckoutScript(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (window.Razorpay) return Promise.resolve(true);
  return new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

function OrderSequentialTracker({ order }: { order: StoreOrderRecord }) {
  const timeline = getOrderTimelineSteps(order);
  return (
    <div className="rounded-xl border border-stone-200 bg-stone-50/80 p-3 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-semibold text-stone-900">
          Current Stage: {getOrderStatusLabel(order.status, order.fulfillment_type)}
        </span>
        {order.delivery_trip && (
          <span className="text-[11px] text-stone-600 font-medium">
            Trip {order.delivery_trip.trip_number}
            {order.delivery_trip.vehicle_no ? ` · Vehicle ${order.delivery_trip.vehicle_no}` : ''}
            {order.delivery_trip.trip_date ? ` (${order.delivery_trip.trip_date})` : ''}
          </span>
        )}
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
        {timeline.steps.map((step) => {
          const cardCls =
            step.state === 'done'
              ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
              : step.state === 'current'
                ? 'border-sky-600 bg-white text-sky-900 ring-1 ring-sky-600'
                : step.state === 'cancelled'
                  ? 'border-red-200 bg-red-50/50 text-red-700 opacity-75'
                  : 'border-stone-200 bg-white text-stone-400';
          return (
            <div key={step.key} className={`rounded-lg border px-2.5 py-2 space-y-0.5 ${cardCls}`}>
              <div className="flex items-center justify-between gap-1 text-[11px] font-semibold">
                <span>
                  {step.number}. {step.label}
                </span>
                {step.state === 'done' && <IconCheck size={12} />}
              </div>
              <div className="text-[10px] opacity-80 tabular-nums">
                {step.timestamp
                  ? new Date(step.timestamp).toLocaleString('en-IN', {
                      day: 'numeric',
                      month: 'short',
                      hour: '2-digit',
                      minute: '2-digit',
                    })
                  : step.state === 'current'
                    ? 'Active Step'
                    : step.state === 'cancelled'
                      ? 'Cancelled'
                      : 'Upcoming'}
              </div>
            </div>
          );
        })}
      </div>

      {timeline.isCancelled && (
        <p className="text-[11px] font-semibold text-red-700">
          This order was cancelled
          {timeline.cancelledAt
            ? ` on ${new Date(timeline.cancelledAt).toLocaleString('en-IN')}`
            : ''}
          .
        </p>
      )}
    </div>
  );
}

const QUOTATION_STATUS_LABELS: Record<StoreQuotationRequestRecord['status'], string> = {
  pending: 'Pending Review',
  reviewed: 'Reviewed & Priced',
  converted: 'Converted to Order',
  rejected: 'Closed / Declined',
};

interface StoreOrdersViewProps {
  customerSession: StoreCustomerSession | null;
  onRequireAuth: () => void;
  onSignOut: () => void;
  onSessionUpdate: (next: StoreCustomerSession) => void;
  initialTab?: AccountTabKey;
  config?: StoreConfigPayload;
  items?: PublishedStoreItemRecord[];
  wishlistIds?: string[];
  onOpenWishlist?: () => void;
  onRemoveWishlist?: (itemId: string) => void;
  onOpenProduct?: (slug: string) => void;
  onAddToCart?: (line: StoreCartItem) => void;
  onBrowseCatalogue?: () => void;
  onOpenOrderDetail?: (orderNumber: string) => void;
  onReorderItems?: (lines: StoreCartItem[]) => void;
}

export function StoreOrdersView({
  customerSession,
  onRequireAuth,
  onSignOut,
  onSessionUpdate,
  initialTab = 'orders',
  config,
  items = [],
  wishlistIds = [],
  onOpenWishlist,
  onRemoveWishlist,
  onOpenProduct,
  onAddToCart,
  onBrowseCatalogue,
  onOpenOrderDetail,
  onReorderItems,
}: StoreOrdersViewProps) {
  const [activeTab, setActiveTab] = useState<AccountTabKey>(initialTab);
  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  const [orders, setOrders] = useState<StoreOrderRecord[]>([]);
  const [quotations, setQuotations] = useState<StoreQuotationRequestRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingQuotes, setLoadingQuotes] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Orders filter, inline cancel confirm, payment retry & receipt
  const [orderFilter, setOrderFilter] = useState<OrderFilterKey>('all');
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const [cancellingConfirmId, setCancellingConfirmId] = useState<string | null>(null);
  const [retryingPayId, setRetryingPayId] = useState<string | null>(null);
  const [printingOrderId, setPrintingOrderId] = useState<string | null>(null);
  const [invoiceData, setInvoiceData] = useState<StoreOrderInvoicePayload | null>(null);
  const [loadingInvoiceId, setLoadingInvoiceId] = useState<string | null>(null);
  const [downloadingInvoiceId, setDownloadingInvoiceId] = useState<string | null>(null);

  // Profile fields
  const [fullName, setFullName] = useState(customerSession?.customer.full_name || '');
  const [phone, setPhone] = useState(customerSession?.customer.phone || '');
  const [companyName, setCompanyName] = useState(customerSession?.customer.company_name || '');
  const [gstin, setGstin] = useState(customerSession?.customer.gstin || '');
  const [preferredFulfillment, setPreferredFulfillment] = useState<'delivery' | 'pickup'>(
    customerSession?.customer.preferred_fulfillment === 'pickup' ? 'pickup' : 'delivery'
  );
  const [defaultAddress, setDefaultAddress] = useState(customerSession?.customer.default_address || '');
  const [defaultPincode, setDefaultPincode] = useState(customerSession?.customer.default_pincode || '');
  const [savingProfile, setSavingProfile] = useState(false);

  // Saved addresses book state
  const [editingAddressId, setEditingAddressId] = useState<string | null>(null);
  const [addrLabel, setAddrLabel] = useState('Home');
  const [addrRecipient, setAddrRecipient] = useState('');
  const [addrPhone, setAddrPhone] = useState('');
  const [addrPincode, setAddrPincode] = useState('');
  const [addrArea, setAddrArea] = useState('');
  const [addrFull, setAddrFull] = useState('');
  const [addrDefault, setAddrDefault] = useState(false);
  const [savingAddresses, setSavingAddresses] = useState(false);

  // Security tab state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [changingPassword, setChangingPassword] = useState(false);
  const [resendingVerify, setResendingVerify] = useState(false);

  const loadAccountData = useCallback(async () => {
    if (!customerSession) return;
    setLoading(true);
    setLoadingQuotes(true);
    setError(null);
    try {
      const [ordRes, qtRes] = await Promise.all([
        fetch('/api/store/orders', {
          headers: { Authorization: `Bearer ${customerSession.access_token}` },
        }),
        fetch('/api/store/quotations', {
          headers: { Authorization: `Bearer ${customerSession.access_token}` },
        }),
      ]);
      const ordData = await ordRes.json();
      if (!ordRes.ok) throw new Error(ordData?.error || 'Could not load orders.');
      setOrders(ordData.orders || []);

      if (qtRes.ok) {
        const qtData = await qtRes.json();
        setQuotations(qtData.quotations || []);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to fetch account records.');
    } finally {
      setLoading(false);
      setLoadingQuotes(false);
    }
  }, [customerSession]);

  useEffect(() => {
    if (customerSession) {
      setFullName(customerSession.customer.full_name || '');
      setPhone(customerSession.customer.phone || '');
      setCompanyName(customerSession.customer.company_name || '');
      setGstin(customerSession.customer.gstin || '');
      setPreferredFulfillment(
        customerSession.customer.preferred_fulfillment === 'pickup' ? 'pickup' : 'delivery'
      );
      setDefaultAddress(customerSession.customer.default_address || '');
      setDefaultPincode(customerSession.customer.default_pincode || '');
      setAddrRecipient((prev) => prev || customerSession.customer.full_name || '');
      setAddrPhone((prev) => prev || customerSession.customer.phone || '');
      void loadAccountData();
    }
  }, [customerSession?.access_token]);

  const handleCancelOrder = async (orderId: string) => {
    if (!customerSession) return;
    setCancellingId(orderId);
    setError(null);
    try {
      const res = await fetch(`/api/store/orders/${orderId}/cancel`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${customerSession.access_token}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Cancellation failed.');
      setCancellingConfirmId(null);
      setNotice('Order cancelled and stock reservation released.');
      await loadAccountData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to cancel order.');
    } finally {
      setCancellingId(null);
    }
  };

  const handleRetryRazorpay = async (order: StoreOrderRecord) => {
    if (!customerSession) return;
    setError(null);
    setNotice(null);
    setRetryingPayId(order.id);
    try {
      const res = await fetch(`/api/store/orders/${order.id}/retry-razorpay`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${customerSession.access_token}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Unable to start Razorpay checkout.');
      const scriptOk = await loadRazorpayCheckoutScript();
      if (!scriptOk || !window.Razorpay) {
        throw new Error('Could not load Razorpay Checkout SDK.');
      }

      const rzp = new window.Razorpay({
        key: data.razorpay.keyId,
        amount: data.razorpay.amount,
        currency: data.razorpay.currency,
        name: config?.storeName || 'Showroom Order',
        description: `Order ${order.order_number}`,
        order_id: data.razorpay.id,
        prefill: {
          name: customerSession.customer.full_name,
          email: customerSession.customer.email,
          contact: customerSession.customer.phone || '',
        },
        handler: async (response: {
          razorpay_order_id: string;
          razorpay_payment_id: string;
          razorpay_signature: string;
        }) => {
          try {
            const verifyRes = await fetch(`/api/store/orders/${order.id}/verify-razorpay`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${customerSession.access_token}`,
              },
              body: JSON.stringify(response),
            });
            const verifyData = await verifyRes.json();
            if (!verifyRes.ok) {
              throw new Error(verifyData?.error || 'Payment verification failed.');
            }
            setNotice(`Payment verified for Order ${order.order_number}.`);
            await loadAccountData();
          } catch (verErr) {
            setError(verErr instanceof Error ? verErr.message : 'Payment verification failed.');
          } finally {
            setRetryingPayId(null);
          }
        },
        modal: {
          ondismiss: () => {
            setRetryingPayId(null);
          },
        },
      });
      rzp.open();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Payment retry failed.');
      setRetryingPayId(null);
    }
  };

  const handleReorder = (order: StoreOrderRecord) => {
    if (!onReorderItems) return;
    const matchedLines: StoreCartItem[] = [];
    for (const line of order.lines || []) {
      const catalogItem = items.find((it) => it.id === line.item_id);
      if (!catalogItem) continue;
      const variant = line.variant_id
        ? (catalogItem.variants || []).find((v) => v.id === line.variant_id) || null
        : null;
      const baseQty = Math.max(1, Number(line.base_qty || 1));
      const unitPrice = Number(variant ? variant.selling_price : catalogItem.effective_price);
      const sqftPerBoxRaw = Number((catalogItem.specs as Record<string, unknown> | null)?.sqft_per_box ?? 0);
      const sqftPerBox = Number.isFinite(sqftPerBoxRaw) && sqftPerBoxRaw > 0 ? sqftPerBoxRaw : null;
      matchedLines.push({
        key: `${catalogItem.id}:${variant?.id || 'default'}`,
        item: catalogItem,
        variantId: variant?.id || null,
        variantName: variant?.variant_name || line.variant_name || null,
        unitPrice,
        mode: catalogItem.product_line === 'tiles_slabs' ? 'boxes' : 'base',
        qty: baseQty,
        baseQty,
        wastagePct: 0,
        sqftCovered: sqftPerBox ? Math.round(baseQty * sqftPerBox * 100) / 100 : null,
      });
    }
    if (matchedLines.length === 0) {
      setError('None of the items in this past order are currently published in stock.');
      return;
    }
    onReorderItems(matchedLines);
    setNotice(`Added ${matchedLines.length} item(s) from ${order.order_number} to your bag.`);
  };

  const handleOpenInvoice = async (order: StoreOrderRecord) => {
    if (!customerSession) return;
    setLoadingInvoiceId(order.id);
    setError(null);
    try {
      const res = await fetch(`/api/store/orders/${order.id}/invoice`, {
        headers: { Authorization: `Bearer ${customerSession.access_token}` },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Could not load GST tax invoice.');
      setPrintingOrderId(order.id);
      setInvoiceData(data.invoice as StoreOrderInvoicePayload);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load tax invoice.');
    } finally {
      setLoadingInvoiceId(null);
    }
  };

  const handleDownloadInvoiceHtml = async (order: StoreOrderRecord | { id: string; order_number: string }) => {
    if (!customerSession) return;
    setDownloadingInvoiceId(order.id);
    setError(null);
    try {
      const res = await fetch(`/api/store/orders/${order.id}/invoice?format=html`, {
        headers: { Authorization: `Bearer ${customerSession.access_token}` },
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson?.error || 'Failed to generate invoice file.');
      }
      const htmlText = await res.text();
      const blob = new Blob([htmlText], { type: 'text/html;charset=utf-8' });
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = `Invoice-${order.order_number.replace(/[^a-zA-Z0-9_-]/g, '')}.html`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to download invoice.');
    } finally {
      setDownloadingInvoiceId(null);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customerSession) return;
    setSavingProfile(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch('/api/store/auth/me', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${customerSession.access_token}`,
        },
        body: JSON.stringify({
          full_name: fullName.trim(),
          phone: phone.trim() || null,
          company_name: companyName.trim() || null,
          gstin: gstin.trim() ? gstin.trim().toUpperCase() : null,
          preferred_fulfillment: preferredFulfillment,
          default_address: defaultAddress.trim() || null,
          default_pincode: defaultPincode.trim() || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Could not update profile.');
      onSessionUpdate({ ...customerSession, customer: data.customer });
      setNotice('Profile & billing preferences saved.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Profile update failed.');
    } finally {
      setSavingProfile(false);
    }
  };

  const savedAddresses: CustomerSavedAddress[] = customerSession?.customer.addresses || [];

  const resetAddressForm = () => {
    setEditingAddressId(null);
    setAddrLabel('Site Office');
    setAddrRecipient(customerSession?.customer.full_name || '');
    setAddrPhone(customerSession?.customer.phone || '');
    setAddrPincode('');
    setAddrArea('');
    setAddrFull('');
    setAddrDefault(savedAddresses.length === 0);
  };

  const persistAddresses = async (nextAddresses: CustomerSavedAddress[], message: string) => {
    if (!customerSession) return;
    setSavingAddresses(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch('/api/store/auth/me', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${customerSession.access_token}`,
        },
        body: JSON.stringify({ addresses: nextAddresses }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Could not update saved addresses.');
      onSessionUpdate({ ...customerSession, customer: data.customer });
      setNotice(message);
      resetAddressForm();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save address book.');
    } finally {
      setSavingAddresses(false);
    }
  };

  const handleSaveAddress = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!addrFull.trim() || !addrPincode.trim() || !addrRecipient.trim()) {
      setError('Recipient name, pincode, and full street address are required.');
      return;
    }
    const entry: CustomerSavedAddress = {
      id: editingAddressId || `addr-${Date.now()}`,
      label: addrLabel.trim() || 'Saved Location',
      recipient_name: addrRecipient.trim(),
      phone: addrPhone.trim(),
      pincode: addrPincode.trim(),
      area: addrArea.trim(),
      address: addrFull.trim(),
      is_default: addrDefault || savedAddresses.length === 0,
    };

    let nextList: CustomerSavedAddress[];
    if (editingAddressId) {
      nextList = savedAddresses.map((a) =>
        a.id === editingAddressId ? entry : entry.is_default ? { ...a, is_default: false } : a
      );
    } else {
      nextList = [
        ...(entry.is_default ? savedAddresses.map((a) => ({ ...a, is_default: false })) : savedAddresses),
        entry,
      ];
    }
    await persistAddresses(nextList, editingAddressId ? 'Address updated.' : 'New delivery address added.');
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!customerSession) return;
    setError(null);
    setNotice(null);
    if (newPassword.length < 8) {
      setError('New password must be at least 8 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('New password and confirmation do not match.');
      return;
    }
    setChangingPassword(true);
    try {
      const res = await fetch('/api/store/auth/change-password', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${customerSession.access_token}`,
        },
        body: JSON.stringify({
          currentPassword,
          newPassword,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Could not update password.');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setNotice(data.message || 'Password changed successfully.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Password change failed.');
    } finally {
      setChangingPassword(false);
    }
  };

  const handleResendVerification = async () => {
    if (!customerSession?.customer.email) return;
    setResendingVerify(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch('/api/store/auth/resend-verification', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: customerSession.customer.email }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Could not send verification email.');
      setNotice(data.message || 'Verification email sent.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send verification email.');
    } finally {
      setResendingVerify(false);
    }
  };

  // Guest order tracking state
  const [guestOrderNumber, setGuestOrderNumber] = useState('');
  const [guestPhone, setGuestPhone] = useState('');
  const [guestSearching, setGuestSearching] = useState(false);
  const [guestError, setGuestError] = useState<string | null>(null);
  const [guestOrder, setGuestOrder] = useState<StoreOrderRecord | null>(null);

  const handleGuestLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!guestOrderNumber.trim() || !guestPhone.trim()) {
      setGuestError('Enter both your Order Number and mobile phone.');
      return;
    }
    setGuestSearching(true);
    setGuestError(null);
    setGuestOrder(null);
    try {
      const res = await fetch('/api/store/orders/lookup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          orderNumber: guestOrderNumber.trim(),
          phone: guestPhone.trim(),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Could not locate matching order.');
      setGuestOrder(data.order as StoreOrderRecord);
    } catch (err) {
      setGuestError(err instanceof Error ? err.message : 'Order lookup failed.');
    } finally {
      setGuestSearching(false);
    }
  };

  if (!customerSession) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-10 space-y-6">
        <div className="rounded-2xl border border-stone-200 bg-white p-6 sm:p-7 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-stone-100 pb-4">
            <div className="flex items-start gap-3">
              <div className="w-11 h-11 rounded-xl bg-stone-900 text-white flex items-center justify-center shrink-0">
                <IconPackage size={22} />
              </div>
              <div>
                <h1 className="text-xl sm:text-2xl font-bold text-stone-900">
                  {initialTab === 'overview' ? 'Customer Account & Order Tracker' : 'Track Order or Sign In'}
                </h1>
                <p className="text-xs sm:text-sm text-stone-600 mt-0.5">
                  Track any order with your Order ID &amp; Phone, or sign in to manage saved addresses, quotations, and orders.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onRequireAuth}
              className="h-10 px-5 rounded-xl bg-stone-900 hover:bg-stone-800 text-white text-xs sm:text-sm font-semibold shrink-0"
            >
              Customer Sign In / Register
            </button>
          </div>

          <div className="rounded-xl bg-stone-50 border border-stone-200/80 px-4 py-3 text-xs text-stone-600">
            <strong className="text-stone-900">Account Sign-In Required for Checkout &amp; Cancellation:</strong>{' '}
            Sign in with your verified customer email to manage saved multi-site delivery addresses, GSTIN billing details, formal project quotations, Razorpay payment retries, and self-service cancellations.
          </div>

          <div className="space-y-3 pt-1">
            <div>
              <h2 className="text-base font-semibold text-stone-900">Guest Order Tracking (Order ID + Phone)</h2>
              <p className="text-xs text-stone-500 mt-0.5">
                Enter your showroom Order ID (e.g. <span className="font-mono">WEB-261127-1234</span>) and registered mobile number to check dispatch status without signing in.
              </p>
            </div>
            <form onSubmit={handleGuestLookup} className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <input
                type="text"
                value={guestOrderNumber}
                onChange={(e) => setGuestOrderNumber(e.target.value)}
                placeholder="Order ID (e.g. WEB-...)"
                aria-label="Order Number"
                className="h-10 px-3 rounded-lg border border-stone-300 bg-white font-mono"
              />
              <input
                type="tel"
                value={guestPhone}
                onChange={(e) => setGuestPhone(e.target.value)}
                placeholder="Mobile Phone (10 digits)"
                aria-label="Mobile Phone"
                className="h-10 px-3 rounded-lg border border-stone-300 bg-white"
              />
              <button
                type="submit"
                disabled={guestSearching}
                className="h-10 px-4 rounded-lg bg-stone-900 hover:bg-stone-800 text-white font-semibold disabled:opacity-60"
              >
                {guestSearching ? 'Checking...' : 'Track Order'}
              </button>
            </form>

            {guestError && (
              <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                {guestError}
              </div>
            )}

            {guestOrder && (
              <div className="rounded-xl border border-stone-200 bg-white p-4 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 pb-2">
                  <div>
                    <span className="font-mono text-sm font-bold text-stone-900">{guestOrder.order_number}</span>
                    <span className="text-stone-500 ml-2">
                      {new Date(guestOrder.created_at).toLocaleDateString('en-IN', {
                        day: 'numeric',
                        month: 'short',
                        year: 'numeric',
                      })}
                    </span>
                  </div>
                  <span className="font-semibold text-sky-800">
                    {getOrderStatusLabel(guestOrder.status, guestOrder.fulfillment_type)}
                  </span>
                </div>

                <OrderSequentialTracker order={guestOrder} />

                <div className="space-y-1.5">
                  {(guestOrder.lines || []).map((line) => (
                    <div key={line.id} className="flex justify-between gap-2 text-stone-700">
                      <span>
                        {line.item_name}
                        {line.variant_name ? ` (${line.variant_name})` : ''} × {line.base_qty}
                      </span>
                      <span className="font-semibold tabular-nums">{formatInr(line.line_total)}</span>
                    </div>
                  ))}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-stone-200 pt-2">
                  <span className="text-stone-600">
                    {guestOrder.fulfillment_type === 'pickup'
                      ? 'Showroom Pickup'
                      : `Delivery${guestOrder.delivery_pincode ? ` (${guestOrder.delivery_pincode})` : ''}`}
                  </span>
                  <span className="text-sm font-bold text-stone-900 tabular-nums">
                    Total: {formatInr(guestOrder.grand_total)}
                  </span>
                </div>
              </div>
            )}
          </div>

          {onOpenWishlist && (
            <div className="border-t border-stone-100 pt-4 flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 text-stone-700">
                <IconHeartFilled size={15} className="text-rose-600 shrink-0" />
                <span>
                  <strong className="text-stone-900">Saved Bookmarks ({wishlistIds.length})</strong>
                  <span className="text-stone-500 ml-1">Review your shortlisted tiles and fittings</span>
                </span>
              </div>
              <button
                type="button"
                onClick={onOpenWishlist}
                className="h-9 px-3.5 rounded-lg border border-stone-300 bg-white hover:bg-stone-50 font-semibold text-stone-800"
              >
                Open Saved Bookmarks
              </button>
            </div>
          )}
        </div>
      </div>
    );
  }

  const activeOrders = orders.filter((o) =>
    ['pending', 'confirmed', 'packing', 'out_for_delivery', 'ready_for_pickup'].includes(o.status)
  );
  const deliveredOrders = orders.filter((o) => ['delivered', 'picked_up'].includes(o.status));
  const cancelledOrders = orders.filter((o) => o.status === 'cancelled');

  const filteredOrders =
    orderFilter === 'active'
      ? activeOrders
      : orderFilter === 'delivered'
        ? deliveredOrders
        : orderFilter === 'cancelled'
          ? cancelledOrders
          : orders;

  const defaultAddrObj =
    savedAddresses.find((a) => a.is_default) || savedAddresses[0] || null;
  const printingOrder = printingOrderId
    ? orders.find((o) => o.id === printingOrderId) || null
    : null;

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      {/* Customer Identity Banner */}
      <div className="rounded-2xl border border-stone-200 bg-white p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3.5 min-w-0">
          <div className="w-12 h-12 rounded-xl bg-stone-900 text-white flex items-center justify-center font-bold text-lg shrink-0">
            {customerSession.customer.full_name.slice(0, 1).toUpperCase()}
          </div>
          <div className="min-w-0">
            <h1 className="text-xl sm:text-2xl font-bold text-stone-900 truncate">
              {customerSession.customer.full_name}
            </h1>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-stone-600 mt-0.5">
              <span>{customerSession.customer.email}</span>
              <span aria-hidden="true">·</span>
              <span
                className={
                  customerSession.customer.email_verified ? 'text-emerald-700 font-medium' : 'text-amber-700 font-medium'
                }
              >
                {customerSession.customer.email_verified ? 'Email Verified' : 'Verification Pending'}
              </span>
              {customerSession.customer.company_name && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-medium text-stone-800">{customerSession.customer.company_name}</span>
                </>
              )}
              {customerSession.customer.gstin && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono text-stone-700">GSTIN: {customerSession.customer.gstin}</span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadAccountData()}
            className="h-10 px-3.5 rounded-xl border border-stone-300 text-xs font-medium inline-flex items-center gap-1.5 hover:bg-stone-50"
          >
            <IconRefresh size={14} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={onSignOut}
            className="h-10 px-3.5 rounded-xl border border-stone-300 text-xs font-medium inline-flex items-center gap-1.5 text-red-700 hover:bg-red-50"
          >
            <IconLogout size={14} />
            <span>Sign Out</span>
          </button>
        </div>
      </div>

      {/* 6-Tab Account Hub Navigation */}
      <div className="flex items-center gap-1 p-1 bg-stone-200/70 rounded-xl overflow-x-auto">
        {(
          [
            { key: 'overview', label: 'Overview' },
            { key: 'saved', label: `Saved (${wishlistIds.length})` },
            { key: 'orders', label: `My Orders (${orders.length})` },
            { key: 'quotations', label: `Quotations (${quotations.length})` },
            { key: 'profile', label: 'Profile & Addresses' },
            { key: 'security', label: 'Security' },
          ] as const
        ).map((tab) => {
          const active = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveTab(tab.key)}
              className={`min-h-10 px-4 py-2 text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 transition-colors ${
                active
                  ? 'bg-white text-stone-900 shadow-xs'
                  : 'text-stone-600 hover:text-stone-900'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-700">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-800">
          {notice}
        </div>
      )}

      {/* TAB 1: ACCOUNT OVERVIEW */}
      {activeTab === 'overview' && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <button
              type="button"
              onClick={() => setActiveTab('orders')}
              className="rounded-2xl border border-stone-200 bg-white p-5 text-left hover:border-stone-400 transition-colors"
            >
              <p className="text-xs text-stone-500 font-medium">Total Orders</p>
              <p className="text-2xl font-bold text-stone-900 mt-1 tabular-nums">{orders.length}</p>
              <p className="text-[11px] text-sky-700 font-medium mt-1 tabular-nums">
                {activeOrders.length} active in progress
              </p>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('quotations')}
              className="rounded-2xl border border-stone-200 bg-white p-5 text-left hover:border-stone-400 transition-colors"
            >
              <p className="text-xs text-stone-500 font-medium">Project Quotations</p>
              <p className="text-2xl font-bold text-stone-900 mt-1 tabular-nums">{quotations.length}</p>
              <p className="text-[11px] text-stone-600 mt-1">Track quote pricing &amp; notes</p>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('profile')}
              className="rounded-2xl border border-stone-200 bg-white p-5 text-left hover:border-stone-400 transition-colors"
            >
              <p className="text-xs text-stone-500 font-medium">Saved Addresses</p>
              <p className="text-2xl font-bold text-stone-900 mt-1 tabular-nums">{savedAddresses.length}</p>
              <p className="text-[11px] text-stone-600 mt-1">Manage home &amp; site drop-offs</p>
            </button>
            <button
              type="button"
              onClick={() => {
                if (onRemoveWishlist && onOpenProduct) {
                  setActiveTab('saved');
                } else {
                  onOpenWishlist?.();
                }
              }}
              className="rounded-2xl border border-stone-200 bg-white p-5 text-left hover:border-stone-400 transition-colors"
            >
              <p className="text-xs text-stone-500 font-medium">Saved Bookmarks</p>
              <p className="text-2xl font-bold text-stone-900 mt-1 tabular-nums">{wishlistIds.length}</p>
              <p className="text-[11px] text-stone-600 mt-1">View saved tiles &amp; fittings</p>
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-7 rounded-2xl border border-stone-200 bg-white p-5 space-y-4">
              <div className="flex items-center justify-between gap-2 border-b border-stone-100 pb-3">
                <h2 className="text-base font-bold text-stone-900">Latest Order Status</h2>
                {orders.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setActiveTab('orders')}
                    className="text-xs font-semibold text-sky-700 hover:underline"
                  >
                    View All Orders
                  </button>
                )}
              </div>
              {loading ? (
                <p className="text-xs text-stone-500 py-4">Loading recent order status...</p>
              ) : orders.length === 0 ? (
                <div className="py-6 text-center space-y-3">
                  <p className="text-sm text-stone-500">You have not placed any orders yet.</p>
                  {onBrowseCatalogue && (
                    <button
                      type="button"
                      onClick={onBrowseCatalogue}
                      className="h-10 px-4 rounded-xl bg-stone-900 text-white text-xs font-semibold"
                    >
                      Explore Showroom Catalogue
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    {onOpenOrderDetail ? (
                      <button
                        type="button"
                        onClick={() => onOpenOrderDetail(orders[0].order_number)}
                        className="font-mono text-sm font-bold text-stone-900 hover:underline inline-flex items-center gap-1"
                      >
                        <span>{orders[0].order_number}</span>
                        <IconExternalLink size={13} />
                      </button>
                    ) : (
                      <span className="font-mono text-sm font-bold text-stone-900">{orders[0].order_number}</span>
                    )}
                    <span className="font-semibold text-stone-900 tabular-nums">
                      Total: {formatInr(orders[0].grand_total)}
                    </span>
                  </div>
                  <OrderSequentialTracker order={orders[0]} />
                </div>
              )}
            </div>

            <div className="lg:col-span-5 rounded-2xl border border-stone-200 bg-white p-5 space-y-4">
              <div className="flex items-center justify-between gap-2 border-b border-stone-100 pb-3">
                <h2 className="text-base font-bold text-stone-900">Primary Delivery &amp; Billing</h2>
                <button
                  type="button"
                  onClick={() => setActiveTab('profile')}
                  className="text-xs font-semibold text-sky-700 hover:underline"
                >
                  Edit Details
                </button>
              </div>
              <div className="space-y-3 text-xs text-stone-700">
                <div>
                  <p className="text-[11px] text-stone-500 font-medium">Default Address</p>
                  {defaultAddrObj ? (
                    <div className="mt-1 space-y-0.5">
                      <p className="font-semibold text-stone-900">
                        {defaultAddrObj.label} · {defaultAddrObj.recipient_name}
                      </p>
                      <p>{defaultAddrObj.address}</p>
                      <p className="text-stone-500">
                        {defaultAddrObj.area ? `${defaultAddrObj.area} · ` : ''}Pincode {defaultAddrObj.pincode}
                      </p>
                    </div>
                  ) : customerSession.customer.default_address ? (
                    <p className="mt-1">
                      {customerSession.customer.default_address}
                      {customerSession.customer.default_pincode
                        ? ` (${customerSession.customer.default_pincode})`
                        : ''}
                    </p>
                  ) : (
                    <p className="mt-1 text-stone-500">No default delivery address saved yet.</p>
                  )}
                </div>

                <div className="pt-2 border-t border-stone-100 grid grid-cols-2 gap-3">
                  <div>
                    <p className="text-[11px] text-stone-500 font-medium">Preferred Fulfillment</p>
                    <p className="font-semibold text-stone-900 capitalize mt-0.5">
                      {customerSession.customer.preferred_fulfillment === 'pickup'
                        ? 'Showroom Pickup'
                        : 'Own-Fleet Delivery'}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] text-stone-500 font-medium">B2B / GSTIN</p>
                    <p className="font-semibold text-stone-900 mt-0.5 font-mono">
                      {customerSession.customer.gstin || 'Personal / Retail'}
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: ORDER HISTORY & ACTIONS */}
      {activeTab === 'orders' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-base font-semibold text-stone-900">Order History</h2>
            <div className="flex items-center gap-1 p-1 bg-stone-200/70 rounded-lg text-xs">
              {(
                [
                  { key: 'all', label: `All (${orders.length})` },
                  { key: 'active', label: `Active (${activeOrders.length})` },
                  { key: 'delivered', label: `Completed (${deliveredOrders.length})` },
                  { key: 'cancelled', label: `Cancelled (${cancelledOrders.length})` },
                ] as const
              ).map((f) => (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => setOrderFilter(f.key)}
                  className={`px-3 py-1.5 rounded-md font-medium whitespace-nowrap ${
                    orderFilter === f.key
                      ? 'bg-white text-stone-900 shadow-xs'
                      : 'text-stone-600 hover:text-stone-900'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {printingOrder && (
            <div className="rounded-2xl border border-stone-900 bg-white p-6 space-y-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-200 pb-3">
                <div>
                  <p className="font-bold text-sm text-stone-900">
                    {invoiceData?.seller.name || config?.storeName || 'Showroom'} —{' '}
                    {invoiceData?.seller.gstRegistered ? 'GST Tax Invoice' : 'Order Receipt Summary'}
                  </p>
                  <p className="text-stone-500 font-mono">
                    {printingOrder.order_number} ·{' '}
                    {new Date(printingOrder.created_at).toLocaleString('en-IN')}
                    {invoiceData?.seller.gstin ? ` · Seller GSTIN: ${invoiceData.seller.gstin}` : ''}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 print:hidden">
                  <button
                    type="button"
                    disabled={downloadingInvoiceId === printingOrder.id}
                    onClick={() => void handleDownloadInvoiceHtml(printingOrder)}
                    className="h-9 px-3.5 rounded-lg border border-stone-300 text-stone-800 hover:bg-stone-50 font-semibold inline-flex items-center gap-1.5"
                  >
                    <IconDownload size={14} />
                    <span>{downloadingInvoiceId === printingOrder.id ? 'Preparing...' : 'Download'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="h-9 px-3.5 rounded-lg bg-stone-900 text-white font-semibold inline-flex items-center gap-1.5"
                  >
                    <IconPrinter size={14} />
                    <span>Print / PDF</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPrintingOrderId(null);
                      setInvoiceData(null);
                    }}
                    className="h-9 px-3 rounded-lg border border-stone-300 text-stone-700 font-medium"
                  >
                    Close
                  </button>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-stone-700">
                <div>
                  <p className="font-semibold text-stone-900">Billed / Shipped To</p>
                  <p className="font-medium text-stone-900">
                    {invoiceData?.buyer.companyName || printingOrder.customer_name}
                  </p>
                  {invoiceData?.buyer.gstin && (
                    <p className="font-mono text-[11px] text-stone-700">
                      Buyer GSTIN: {invoiceData.buyer.gstin}
                    </p>
                  )}
                  <p>{printingOrder.customer_phone || printingOrder.customer_email}</p>
                  <p className="mt-1">
                    {printingOrder.fulfillment_type === 'pickup'
                      ? 'Showroom Pickup'
                      : `Delivery: ${printingOrder.delivery_address || ''} (${printingOrder.delivery_pincode || ''})`}
                  </p>
                </div>
                <div className="sm:text-right">
                  <p className="font-semibold text-stone-900">Tax &amp; Payment Summary</p>
                  <p className="uppercase">
                    {printingOrder.payment_method.replace(/_/g, ' ')} ({printingOrder.payment_status})
                  </p>
                  <p className="mt-1 tabular-nums">Subtotal: {formatInr(printingOrder.subtotal)}</p>
                  {Number(printingOrder.discount_amount || 0) > 0 && (
                    <p className="tabular-nums">Discount: -{formatInr(printingOrder.discount_amount)}</p>
                  )}
                  {invoiceData?.seller.gstRegistered && (
                    <>
                      <p className="tabular-nums">Taxable Value: {formatInr(invoiceData.taxableTotal)}</p>
                      <p className="tabular-nums">
                        CGST {formatInr(invoiceData.cgstTotal)} + SGST {formatInr(invoiceData.sgstTotal)}
                      </p>
                    </>
                  )}
                  <p className="tabular-nums">Delivery: {formatInr(printingOrder.delivery_charge)}</p>
                  <p className="font-bold text-stone-900 text-sm mt-1 tabular-nums">
                    Grand Total: {formatInr(printingOrder.grand_total)}
                  </p>
                </div>
              </div>
              <table className="w-full text-left border-t border-stone-200 pt-2">
                <thead>
                  <tr className="text-stone-500 border-b border-stone-100">
                    <th className="py-1.5">Item</th>
                    <th className="py-1.5">HSN</th>
                    <th className="py-1.5 text-right">Qty</th>
                    <th className="py-1.5 text-right">Rate</th>
                    {invoiceData?.seller.gstRegistered && <th className="py-1.5 text-right">GST</th>}
                    <th className="py-1.5 text-right">Amount</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {(invoiceData?.lines || printingOrder.lines || []).map((l) => {
                    const invLine = invoiceData ? (l as StoreOrderInvoicePayload['lines'][number]) : null;
                    return (
                      <tr key={l.id}>
                        <td className="py-1.5">
                          {l.item_name}
                          {l.variant_name ? ` (${l.variant_name})` : ''}
                        </td>
                        <td className="py-1.5 font-mono text-[11px] text-stone-500">
                          {invLine?.hsn_code || '—'}
                        </td>
                        <td className="py-1.5 text-right tabular-nums">{l.base_qty}</td>
                        <td className="py-1.5 text-right tabular-nums">{formatInr(l.unit_price)}</td>
                        {invoiceData?.seller.gstRegistered && (
                          <td className="py-1.5 text-right tabular-nums">
                            {invLine ? `${invLine.gst_rate}% (${formatInr(invLine.tax_amount)})` : '—'}
                          </td>
                        )}
                        <td className="py-1.5 text-right font-semibold tabular-nums">{formatInr(l.line_total)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {loading ? (
            <p className="text-xs text-stone-500">Loading your orders...</p>
          ) : filteredOrders.length === 0 ? (
            <div className="rounded-2xl border border-stone-200 bg-white p-10 text-center text-sm text-stone-500 space-y-3">
              <p>
                {orders.length === 0
                  ? 'You have not placed any online orders yet.'
                  : 'No orders match the selected status filter.'}
              </p>
              {orders.length === 0 && onBrowseCatalogue && (
                <button
                  type="button"
                  onClick={onBrowseCatalogue}
                  className="h-10 px-4 rounded-xl bg-stone-900 text-white text-xs font-semibold"
                >
                  Browse Showroom Catalogue
                </button>
              )}
            </div>
          ) : (
            filteredOrders.map((order) => {
              const canRetryRazorpay =
                order.payment_method === 'razorpay' &&
                order.payment_status !== 'paid' &&
                order.status === 'pending' &&
                Boolean(config?.razorpayEnabled && config?.razorpayKeyId);

              return (
                <div
                  key={order.id}
                  className="rounded-2xl border border-stone-200 bg-white p-5 space-y-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 pb-3">
                    <div>
                      <span className="font-mono text-sm font-bold text-stone-900">
                        {order.order_number}
                      </span>
                      <span className="text-xs text-stone-500 ml-3">
                        {new Date(order.created_at).toLocaleDateString('en-IN', {
                          day: 'numeric',
                          month: 'short',
                          year: 'numeric',
                        })}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-semibold text-sky-800">
                        {getOrderStatusLabel(order.status, order.fulfillment_type)}
                      </span>
                      <span className="text-stone-400">·</span>
                      <span className="font-medium uppercase text-stone-600">
                        {order.payment_method.replace(/_/g, ' ')} ({order.payment_status})
                      </span>
                    </div>
                  </div>

                  <OrderSequentialTracker order={order} />

                  <div className="space-y-2 text-xs">
                    {(order.lines || []).map((line) => (
                      <div key={line.id} className="flex justify-between gap-2 text-stone-700">
                        <span>
                          {line.item_name}
                          {line.variant_name ? ` (${line.variant_name})` : ''} × {line.base_qty}{' '}
                          {line.ordered_unit === 'sqft' ? `(from ${line.ordered_qty} sq.ft)` : ''}
                        </span>
                        <span className="font-semibold tabular-nums">{formatInr(line.line_total)}</span>
                      </div>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-stone-100 text-xs">
                    <div className="text-stone-500 space-y-0.5">
                      <div>
                        {order.fulfillment_type === 'pickup'
                          ? 'Showroom Pickup Order'
                          : `Delivery: ${order.delivery_address || 'Local Zone'}${
                              order.delivery_pincode ? ` (${order.delivery_pincode})` : ''
                            }`}
                      </div>
                      {(Number(order.discount_amount || 0) > 0 || Number(order.delivery_charge || 0) > 0) && (
                        <div className="text-[11px] text-stone-400 tabular-nums">
                          Subtotal {formatInr(order.subtotal)}
                          {Number(order.discount_amount || 0) > 0
                            ? ` · Discount -${formatInr(order.discount_amount)}`
                            : ''}
                          {Number(order.delivery_charge || 0) > 0
                            ? ` · Delivery ${formatInr(order.delivery_charge)}`
                            : ''}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {canRetryRazorpay && (
                        <button
                          type="button"
                          disabled={retryingPayId === order.id}
                          onClick={() => void handleRetryRazorpay(order)}
                          className="px-3 h-9 rounded-lg bg-sky-700 hover:bg-sky-600 text-white font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                        >
                          <IconCreditCard size={14} />
                          <span>{retryingPayId === order.id ? 'Opening Razorpay...' : 'Complete Payment'}</span>
                        </button>
                      )}

                      {onReorderItems && (order.lines || []).length > 0 && (
                        <button
                          type="button"
                          onClick={() => handleReorder(order)}
                          className="px-3 h-9 rounded-lg border border-stone-300 text-stone-700 hover:bg-stone-50 font-medium inline-flex items-center gap-1.5"
                        >
                          <IconShoppingBagPlus size={14} />
                          <span>Re-order</span>
                        </button>
                      )}

                      {onOpenOrderDetail && (
                        <button
                          type="button"
                          onClick={() => onOpenOrderDetail(order.order_number)}
                          className="px-3 h-9 rounded-lg border border-stone-300 text-stone-800 hover:bg-stone-50 font-semibold inline-flex items-center gap-1.5"
                        >
                          <IconExternalLink size={14} />
                          <span>View Order</span>
                        </button>
                      )}

                      <button
                        type="button"
                        disabled={loadingInvoiceId === order.id}
                        onClick={() => void handleOpenInvoice(order)}
                        className="px-3 h-9 rounded-lg border border-stone-300 text-stone-700 hover:bg-stone-50 font-medium inline-flex items-center gap-1.5 disabled:opacity-50"
                      >
                        <IconPrinter size={14} />
                        <span>{loadingInvoiceId === order.id ? 'Loading...' : 'Tax Invoice'}</span>
                      </button>

                      <button
                        type="button"
                        disabled={downloadingInvoiceId === order.id}
                        onClick={() => void handleDownloadInvoiceHtml(order)}
                        aria-label={`Download GST Invoice for ${order.order_number}`}
                        className="px-2.5 h-9 rounded-lg border border-stone-300 text-stone-700 hover:bg-stone-50 font-medium inline-flex items-center gap-1 disabled:opacity-50"
                      >
                        <IconDownload size={14} />
                      </button>

                      {['pending', 'confirmed'].includes(order.status) &&
                        (cancellingConfirmId === order.id ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={cancellingId === order.id}
                              onClick={() => void handleCancelOrder(order.id)}
                              className="px-3 h-9 rounded-lg bg-red-600 text-white font-semibold hover:bg-red-700"
                            >
                              {cancellingId === order.id ? 'Cancelling...' : 'Confirm Cancel'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setCancellingConfirmId(null)}
                              className="px-2.5 h-9 rounded-lg border border-stone-300 text-stone-600"
                            >
                              Keep
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setCancellingConfirmId(order.id)}
                            className="px-3 h-9 rounded-lg border border-red-200 text-red-700 hover:bg-red-50 font-medium"
                          >
                            Cancel Order
                          </button>
                        ))}

                      <span className="text-sm font-bold text-stone-900 tabular-nums ml-1">
                        {formatInr(order.grand_total)}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* TAB 3: QUOTATIONS TRACKER */}
      {activeTab === 'quotations' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-stone-900">Formal Project Quotations</h2>
              <p className="text-xs text-stone-500">
                Track custom bulk tile estimates &amp; contractor quotations requested from your shopping bag.
              </p>
            </div>
          </div>

          {loadingQuotes ? (
            <p className="text-xs text-stone-500">Loading quotations...</p>
          ) : quotations.length === 0 ? (
            <div className="rounded-2xl border border-stone-200 bg-white p-10 text-center text-sm text-stone-500 space-y-2">
              <IconFileText size={28} className="mx-auto text-stone-300" />
              <p>No quotation requests linked to your account yet.</p>
              <p className="text-xs text-stone-400">
                Add products to your Bag and select &quot;Request Formal Project Quotation&quot; during checkout.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {quotations.map((qt) => (
                <div key={qt.id} className="rounded-2xl border border-stone-200 bg-white p-5 space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-100 pb-3">
                    <div>
                      <span className="font-mono text-sm font-bold text-stone-900">{qt.quotation_number}</span>
                      <span className="text-stone-500 ml-3">
                        {new Date(qt.created_at).toLocaleDateString('en-IN', {
                          day: 'numeric',
                          month: 'short',
                          year: 'numeric',
                        })}
                      </span>
                    </div>
                    <span className="font-semibold text-sky-800">
                      {QUOTATION_STATUS_LABELS[qt.status] || qt.status}
                    </span>
                  </div>

                  <div className="space-y-1.5">
                    {(qt.lines || []).map((l, idx) => (
                      <div key={`${l.item_id}-${idx}`} className="flex justify-between gap-2 text-stone-700">
                        <span>
                          {l.item_name}
                          {l.variant_name ? ` (${l.variant_name})` : ''} × {l.base_qty}
                          {l.ordered_unit === 'sqft' ? ` (from ${l.ordered_qty} sq.ft)` : ''}
                        </span>
                        <span className="font-semibold tabular-nums">{formatInr(Number(l.line_total || 0))}</span>
                      </div>
                    ))}
                  </div>

                  <div className="flex flex-wrap gap-x-6 gap-y-1 text-stone-500 pt-2 border-t border-stone-100">
                    {qt.site_address && <span>Site: {qt.site_address}</span>}
                    {qt.target_date && <span>Target Date: {qt.target_date}</span>}
                    {qt.notes && <span>Your Note: {qt.notes}</span>}
                  </div>

                  {qt.admin_notes && (
                    <div className="rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2.5 text-sky-900">
                      <span className="font-semibold">Showroom Team Response: </span>
                      <span>{qt.admin_notes}</span>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: PROFILE, B2B DETAILS & SAVED ADDRESSES BOOK */}
      {activeTab === 'profile' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 space-y-4">
            <h2 className="text-base font-semibold text-stone-900 flex items-center gap-2">
              <IconUser size={18} className="text-stone-600" />
              <span>Personal &amp; B2B Details</span>
            </h2>
            <form
              onSubmit={handleSaveProfile}
              className="rounded-2xl border border-stone-200 bg-white p-5 space-y-3.5 text-xs"
            >
              <div>
                <label className="block font-medium text-stone-700 mb-1">Full Name *</label>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-stone-300"
                />
              </div>
              <div>
                <label className="block font-medium text-stone-700 mb-1">Mobile Phone</label>
                <input
                  type="tel"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="10-digit mobile number"
                  className="w-full h-10 px-3 rounded-lg border border-stone-300"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-stone-700 mb-1 flex items-center gap-1">
                    <IconBuilding size={13} />
                    <span>Firm / Studio Name</span>
                  </label>
                  <input
                    type="text"
                    value={companyName}
                    onChange={(e) => setCompanyName(e.target.value)}
                    placeholder="Optional B2B / Architect"
                    className="w-full h-10 px-3 rounded-lg border border-stone-300"
                  />
                </div>
                <div>
                  <label className="block font-medium text-stone-700 mb-1">GSTIN (Optional)</label>
                  <input
                    type="text"
                    value={gstin}
                    onChange={(e) => setGstin(e.target.value.toUpperCase())}
                    placeholder="08ABCDE1234F1Z5"
                    className="w-full h-10 px-3 rounded-lg border border-stone-300 font-mono uppercase"
                  />
                </div>
              </div>
              <div>
                <label className="block font-medium text-stone-700 mb-1">Preferred Fulfillment</label>
                <select
                  value={preferredFulfillment}
                  onChange={(e) => setPreferredFulfillment(e.target.value === 'pickup' ? 'pickup' : 'delivery')}
                  className="w-full h-10 px-3 rounded-lg border border-stone-300 bg-white"
                >
                  <option value="delivery">Own-Fleet Zone Delivery</option>
                  <option value="pickup">Free Showroom Pickup</option>
                </select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  <label className="block font-medium text-stone-700 mb-1">Default Pincode</label>
                  <input
                    type="text"
                    value={defaultPincode}
                    onChange={(e) => setDefaultPincode(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-stone-300"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block font-medium text-stone-700 mb-1">Quick Default Address</label>
                  <input
                    type="text"
                    value={defaultAddress}
                    onChange={(e) => setDefaultAddress(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-stone-300"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={savingProfile}
                className="w-full h-11 rounded-xl bg-stone-900 hover:bg-stone-800 text-white font-semibold inline-flex items-center justify-center gap-1.5 disabled:opacity-50"
              >
                <IconCheck size={15} />
                <span>{savingProfile ? 'Saving Profile...' : 'Save Profile Preferences'}</span>
              </button>
            </form>
          </div>

          <div className="lg:col-span-7 space-y-4">
            <h2 className="text-base font-semibold text-stone-900 flex items-center gap-2">
              <IconMapPin size={18} className="text-stone-600" />
              <span>Saved Delivery Addresses ({savedAddresses.length}/10)</span>
            </h2>

            {savedAddresses.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {savedAddresses.map((addr) => (
                  <div
                    key={addr.id}
                    className={`rounded-2xl border p-4 text-xs space-y-2 ${
                      addr.is_default ? 'border-stone-900 bg-stone-50' : 'border-stone-200 bg-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-stone-900">{addr.label}</span>
                      {addr.is_default && (
                        <span className="text-[11px] font-semibold text-emerald-700">Default</span>
                      )}
                    </div>
                    <div className="text-stone-700 space-y-0.5">
                      <p className="font-medium">{addr.recipient_name}</p>
                      <p>{addr.address}</p>
                      <p className="text-stone-500">
                        {addr.area ? `${addr.area} · ` : ''}Pincode {addr.pincode}
                        {addr.phone ? ` · ${addr.phone}` : ''}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-stone-200/70">
                      {!addr.is_default && (
                        <button
                          type="button"
                          disabled={savingAddresses}
                          onClick={() =>
                            void persistAddresses(
                              savedAddresses.map((a) => ({ ...a, is_default: a.id === addr.id })),
                              `Set "${addr.label}" as default delivery address.`
                            )
                          }
                          className="text-sky-700 hover:underline font-medium"
                        >
                          Set Default
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setEditingAddressId(addr.id);
                          setAddrLabel(addr.label);
                          setAddrRecipient(addr.recipient_name);
                          setAddrPhone(addr.phone || '');
                          setAddrPincode(addr.pincode);
                          setAddrArea(addr.area || '');
                          setAddrFull(addr.address);
                          setAddrDefault(addr.is_default);
                        }}
                        className="inline-flex items-center gap-1 text-stone-700 hover:underline font-medium"
                      >
                        <IconEdit size={13} />
                        <span>Edit</span>
                      </button>
                      <button
                        type="button"
                        disabled={savingAddresses}
                        onClick={() =>
                          void persistAddresses(
                            savedAddresses.filter((a) => a.id !== addr.id),
                            'Address removed.'
                          )
                        }
                        className="inline-flex items-center gap-1 text-red-700 hover:underline font-medium ml-auto"
                      >
                        <IconTrash size={13} />
                        <span>Remove</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <form
              onSubmit={handleSaveAddress}
              className="rounded-2xl border border-stone-200 bg-white p-5 space-y-3 text-xs"
            >
              <div className="flex items-center justify-between">
                <p className="font-semibold text-stone-900">
                  {editingAddressId ? 'Edit Saved Address' : 'Add New Delivery / Project Site Address'}
                </p>
                {editingAddressId && (
                  <button
                    type="button"
                    onClick={resetAddressForm}
                    className="text-stone-500 hover:text-stone-900 underline"
                  >
                    Cancel Edit
                  </button>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <input
                  type="text"
                  required
                  value={addrLabel}
                  onChange={(e) => setAddrLabel(e.target.value)}
                  placeholder="Label (Home, Site Office)"
                  aria-label="Address Label"
                  className="h-10 px-3 rounded-lg border border-stone-300"
                />
                <input
                  type="text"
                  required
                  value={addrRecipient}
                  onChange={(e) => setAddrRecipient(e.target.value)}
                  placeholder="Recipient / Site Engineer *"
                  aria-label="Recipient Name"
                  className="h-10 px-3 rounded-lg border border-stone-300"
                />
                <input
                  type="tel"
                  value={addrPhone}
                  onChange={(e) => setAddrPhone(e.target.value)}
                  placeholder="Contact Phone"
                  aria-label="Contact Phone"
                  className="h-10 px-3 rounded-lg border border-stone-300"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <input
                  type="text"
                  required
                  value={addrPincode}
                  onChange={(e) => setAddrPincode(e.target.value)}
                  placeholder="Pincode (e.g. 302001) *"
                  aria-label="Address Pincode"
                  className="h-10 px-3 rounded-lg border border-stone-300"
                />
                <input
                  type="text"
                  value={addrArea}
                  onChange={(e) => setAddrArea(e.target.value)}
                  placeholder="Locality / Sector / Area"
                  aria-label="Address Locality"
                  className="h-10 px-3 rounded-lg border border-stone-300"
                />
              </div>
              <textarea
                required
                rows={2}
                value={addrFull}
                onChange={(e) => setAddrFull(e.target.value)}
                placeholder="Complete street address, plot/flat no., and landmark *"
                aria-label="Complete Address"
                className="w-full p-2.5 rounded-lg border border-stone-300"
              />
              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <label className="flex items-center gap-2 cursor-pointer text-stone-700">
                  <input
                    type="checkbox"
                    checked={addrDefault}
                    onChange={(e) => setAddrDefault(e.target.checked)}
                    className="w-4 h-4 accent-stone-900"
                  />
                  <span>Set as primary checkout address</span>
                </label>
                <button
                  type="submit"
                  disabled={savingAddresses || (!editingAddressId && savedAddresses.length >= 10)}
                  className="h-10 px-4 rounded-xl bg-stone-900 hover:bg-stone-800 text-white font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
                >
                  <IconPlus size={14} />
                  <span>{savingAddresses ? 'Saving...' : editingAddressId ? 'Update Address' : 'Save Address'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* TAB 5: ACCOUNT SECURITY */}
      {activeTab === 'security' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-6 rounded-2xl border border-stone-200 bg-white p-6 space-y-4">
            <div className="flex items-center gap-2.5 border-b border-stone-100 pb-3">
              <IconShieldLock size={20} className="text-stone-700" />
              <div>
                <h2 className="text-base font-bold text-stone-900">Change Account Password</h2>
                <p className="text-xs text-stone-500">Update the password you use to sign in to the online store.</p>
              </div>
            </div>
            <form onSubmit={handleChangePassword} className="space-y-3 text-xs">
              <div>
                <label className="block font-medium text-stone-700 mb-1">Current Password</label>
                <input
                  type="password"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-stone-300"
                />
              </div>
              <div>
                <label className="block font-medium text-stone-700 mb-1">New Password (min 8 chars)</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-stone-300"
                />
              </div>
              <div>
                <label className="block font-medium text-stone-700 mb-1">Confirm New Password</label>
                <input
                  type="password"
                  required
                  minLength={8}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-stone-300"
                />
              </div>
              <button
                type="submit"
                disabled={changingPassword}
                className="h-10 px-5 rounded-xl bg-stone-900 hover:bg-stone-800 text-white font-semibold disabled:opacity-50"
              >
                {changingPassword ? 'Updating Password...' : 'Update Password'}
              </button>
            </form>
          </div>

          <div className="lg:col-span-6 rounded-2xl border border-stone-200 bg-white p-6 space-y-4 text-xs">
            <h2 className="text-base font-bold text-stone-900 border-b border-stone-100 pb-3">
              Email Verification &amp; Session
            </h2>
            <div className="space-y-2 text-stone-700">
              <p>
                Signed in email: <strong className="text-stone-900">{customerSession.customer.email}</strong>
              </p>
              <p>
                Verification status:{' '}
                <strong
                  className={customerSession.customer.email_verified ? 'text-emerald-700' : 'text-amber-700'}
                >
                  {customerSession.customer.email_verified ? 'Verified' : 'Pending Verification'}
                </strong>
              </p>
            </div>
            {!customerSession.customer.email_verified && (
              <button
                type="button"
                disabled={resendingVerify}
                onClick={() => void handleResendVerification()}
                className="h-10 px-4 rounded-xl border border-stone-300 hover:bg-stone-50 font-semibold text-stone-800"
              >
                {resendingVerify ? 'Sending Email...' : 'Resend Verification Email'}
              </button>
            )}
            <div className="pt-3 border-t border-stone-100">
              <button
                type="button"
                onClick={onSignOut}
                className="h-10 px-4 rounded-xl border border-red-200 text-red-700 hover:bg-red-50 font-semibold inline-flex items-center gap-1.5"
              >
                <IconLogout size={15} />
                <span>Sign Out of This Device</span>
              </button>
            </div>
          </div>
        </div>
      )}
      {/* TAB 6: SAVED BOOKMARKS / WISHLIST */}
      {activeTab === 'saved' && (
        <SavedWishlistGrid
          items={items}
          wishlistIds={wishlistIds}
          onRemove={(id) => onRemoveWishlist?.(id)}
          onOpenProduct={(slug) => onOpenProduct?.(slug)}
          onAddToCart={onAddToCart}
          onBrowseCatalogue={onBrowseCatalogue}
        />
      )}
    </div>
  );
}

interface StoreWishlistViewProps {
  items: PublishedStoreItemRecord[];
  wishlistIds: string[];
  onRemove: (itemId: string) => void;
  onOpenProduct: (slug: string) => void;
  onAddToCart?: (line: StoreCartItem) => void;
  onBrowseCatalogue?: () => void;
}

function SavedWishlistGrid({
  items,
  wishlistIds,
  onRemove,
  onOpenProduct,
  onAddToCart,
  onBrowseCatalogue,
}: StoreWishlistViewProps) {
  const savedItems = items.filter((it) => wishlistIds.includes(it.id));

  if (savedItems.length === 0) {
    return (
      <div className="rounded-2xl border border-stone-200 bg-white p-12 text-center space-y-4">
        <p className="text-sm text-stone-600">
          Your wishlist is currently empty. Save designs while browsing to compare later.
        </p>
        {onBrowseCatalogue && (
          <button
            type="button"
            onClick={onBrowseCatalogue}
            className="h-10 px-5 rounded-xl bg-stone-900 hover:bg-stone-800 text-white text-xs font-semibold inline-flex items-center justify-center"
          >
            Browse Catalogue
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6">
      {savedItems.map((item) => (
        <div
          key={item.id}
          className="rounded-2xl border border-stone-200 bg-white overflow-hidden flex flex-col"
        >
          <button
            type="button"
            onClick={() => onOpenProduct(item.online_slug)}
            className="aspect-[4/3] bg-stone-100 overflow-hidden"
          >
            <StoreImage
              src={getProductImageSrc(item)}
              fallbackSrc={LINE_FALLBACK_IMAGES[item.product_line] || LINE_FALLBACK_IMAGES.tiles_slabs}
              alt={item.name}
              width={400}
              height={300}
              className="w-full h-full object-cover hover:scale-105 transition-transform"
            />
          </button>
          <div className="p-4 flex-1 flex flex-col justify-between gap-3">
            <div>
              <p className="text-[11px] text-stone-500 uppercase">{item.brand_name || 'Showroom'}</p>
              <button
                type="button"
                onClick={() => onOpenProduct(item.online_slug)}
                className="text-sm font-semibold text-stone-900 text-left hover:underline mt-0.5"
              >
                {item.name}
              </button>
            </div>
            <div className="space-y-2.5 pt-2 border-t border-stone-100">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-sm font-bold text-stone-900 tabular-nums">
                    {formatInr(item.effective_price)}
                  </div>
                  <div className="text-[11px] text-stone-500">
                    per {item.base_unit_code} ·{' '}
                    <span className={item.in_stock ? 'text-emerald-700 font-medium' : 'text-red-600 font-medium'}>
                      {item.in_stock ? 'In Stock' : 'Out of Stock'}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onRemove(item.id)}
                  className="text-xs text-stone-500 hover:text-red-600 inline-flex items-center gap-1 pt-0.5"
                >
                  <IconTrash size={14} />
                  <span>Remove</span>
                </button>
              </div>
              {item.in_stock ? (
                onAddToCart && (
                  <button
                    type="button"
                    onClick={() =>
                      onAddToCart({
                        key: `${item.id}:default`,
                        item,
                        variantId: null,
                        variantName: null,
                        unitPrice: Number(item.effective_price || 0),
                        mode: item.product_line === 'tiles_slabs' ? 'boxes' : 'base',
                        qty: 1,
                        baseQty: 1,
                        wastagePct: 0,
                        sqftCovered: null,
                      })
                    }
                    className="w-full h-9 rounded-lg bg-stone-900 hover:bg-stone-800 text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                  >
                    <IconShoppingBagPlus size={14} />
                    <span>Move to Bag</span>
                  </button>
                )
              ) : (
                <button
                  type="button"
                  onClick={() => onOpenProduct(item.online_slug)}
                  className="w-full h-9 rounded-lg border border-stone-300 bg-stone-50 hover:bg-stone-100 text-stone-700 text-xs font-semibold inline-flex items-center justify-center"
                >
                  Out of Stock — View Details
                </button>
              )}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

export function StoreWishlistView({
  items,
  wishlistIds,
  onRemove,
  onOpenProduct,
  onAddToCart,
  onBrowseCatalogue,
}: StoreWishlistViewProps) {
  const savedCount = items.filter((it) => wishlistIds.includes(it.id)).length;

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <div className="flex items-center gap-2.5 border-b border-stone-200 pb-4">
        <IconHeartFilled size={22} className="text-rose-600" />
        <div>
          <h1 className="text-2xl font-bold text-stone-900">Saved Bookmarks &amp; Wishlist</h1>
          <p className="text-xs text-stone-500">{savedCount} saved tile &amp; bathware selection(s)</p>
        </div>
      </div>

      <SavedWishlistGrid
        items={items}
        wishlistIds={wishlistIds}
        onRemove={onRemove}
        onOpenProduct={onOpenProduct}
        onAddToCart={onAddToCart}
        onBrowseCatalogue={onBrowseCatalogue}
      />
    </div>
  );
}
