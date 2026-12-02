import {
  IconBell,
  IconCheck,
  IconCopy,
  IconPackage,
  IconSparkles,
  IconTag,
  IconTruck,
  IconX,
} from '@tabler/icons-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  buildPublicStoreNotifications,
  type StoreNotificationEntry,
} from '../../core/storeCatalog';
import { getOrderStatusLabel } from '../../core/orderWorkflow';
import type {
  PublishedStoreItemRecord,
  StoreOrderRecord,
  StoreQuotationRequestRecord,
} from '../../types/decorbiz';
import { formatInr, type StoreConfigPayload, type StoreCustomerSession, type StoreStockAlertRecord } from './storeTypes';

export const STORE_READ_NOTIFICATIONS_KEY = 'decorbiz_store_read_notifications_v1';

export { buildPublicStoreNotifications, type StoreNotificationEntry };

interface StoreNotificationsDrawerProps {
  open: boolean;
  onClose: () => void;
  config: StoreConfigPayload;
  items: PublishedStoreItemRecord[];
  customerSession: StoreCustomerSession | null;
  onNavigate: (path: string) => void;
  onRequireAuth: () => void;
  onUnreadCountChange?: (count: number) => void;
}

export function loadReadNotificationIds(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(STORE_READ_NOTIFICATIONS_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function saveReadNotificationIds(ids: string[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORE_READ_NOTIFICATIONS_KEY, JSON.stringify(ids.slice(-100)));
  } catch {
    // ignore storage quota errors
  }
}

export function StoreNotificationsDrawer({
  open,
  onClose,
  config,
  items,
  customerSession,
  onNavigate,
  onRequireAuth,
  onUnreadCountChange,
}: StoreNotificationsDrawerProps) {
  const [readIds, setReadIds] = useState<string[]>(() => loadReadNotificationIds());
  const [customerEntries, setCustomerEntries] = useState<StoreNotificationEntry[]>([]);
  const [loadingCustomerFeed, setLoadingCustomerFeed] = useState(false);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  const fetchCustomerNotifications = useCallback(async () => {
    if (!customerSession?.access_token) {
      setCustomerEntries([]);
      return;
    }
    setLoadingCustomerFeed(true);
    try {
      const headers = { Authorization: `Bearer ${customerSession.access_token}` };
      const [ordRes, qtRes, alertRes] = await Promise.all([
        fetch('/api/store/orders', { headers }).catch(() => null),
        fetch('/api/store/quotations', { headers }).catch(() => null),
        fetch('/api/store/stock-alerts', { headers }).catch(() => null),
      ]);

      const next: StoreNotificationEntry[] = [];

      if (ordRes && ordRes.ok) {
        const ordData = (await ordRes.json()) as { orders?: StoreOrderRecord[] };
        for (const ord of (ordData.orders || []).slice(0, 5)) {
          if (ord.status === 'cancelled') continue;
          const label = getOrderStatusLabel(ord.status, ord.fulfillment_type);
          next.push({
            id: `order:${ord.id}:${ord.status}`,
            category: 'order',
            title: `Order ${ord.order_number} · ${label}`,
            body:
              ord.status === 'delivered'
                ? 'Delivered — tax invoice & reorder ready.'
                : `Total ${formatInr(ord.grand_total)} · Track dispatch progress.`,
            timestampLabel: ord.updated_at ? new Date(ord.updated_at).toLocaleDateString('en-IN') : undefined,
            actionLabel: ord.status === 'delivered' ? 'View Order & Invoice' : 'Track Order',
            actionPath: `/orders/${encodeURIComponent(ord.order_number)}`,
          });
        }
      }

      if (qtRes && qtRes.ok) {
        const qtData = (await qtRes.json()) as { quotations?: StoreQuotationRequestRecord[] };
        for (const qt of (qtData.quotations || []).slice(0, 3)) {
          if (qt.status === 'reviewed' || qt.status === 'converted') {
            next.push({
              id: `quote:${qt.id}:${qt.status}`,
              category: 'quote',
              title: `Quotation ${qt.quotation_number} ${qt.status === 'reviewed' ? 'Reviewed' : 'Converted'}`,
              body: qt.admin_notes?.trim() || 'Showroom pricing & project notes updated on your profile.',
              actionLabel: 'Open Quotations',
              actionPath: '/profile',
            });
          }
        }
      }

      if (alertRes && alertRes.ok) {
        const alertData = (await alertRes.json()) as { alerts?: StoreStockAlertRecord[] };
        for (const al of alertData.alerts || []) {
          if (al.status === 'notified') {
            const matched = items.find((i) => i.id === al.item_id);
            next.push({
              id: `stock:${al.id}:${al.notified_at || 'ready'}`,
              category: 'stock',
              title: `${matched?.name || 'Saved Product'} is Back in Stock`,
              body: 'Fresh stock arrived in the showroom inventory.',
              actionLabel: 'View Product',
              actionPath: matched ? `/product/${encodeURIComponent(matched.online_slug)}` : '/catalogue',
            });
          }
        }
      }

      setCustomerEntries(next);
    } catch {
      setCustomerEntries([]);
    } finally {
      setLoadingCustomerFeed(false);
    }
  }, [customerSession?.access_token, items]);

  useEffect(() => {
    void fetchCustomerNotifications();
  }, [fetchCustomerNotifications]);

  useEffect(() => {
    if (open) {
      void fetchCustomerNotifications();
    }
  }, [open, fetchCustomerNotifications]);

  const notifications = useMemo(() => {
    const pub = buildPublicStoreNotifications(config);
    return [...customerEntries, ...pub];
  }, [config, customerEntries]);

  const unreadCount = useMemo(
    () => notifications.filter((n) => !readIds.includes(n.id)).length,
    [notifications, readIds]
  );

  useEffect(() => {
    onUnreadCountChange?.(unreadCount);
  }, [unreadCount, onUnreadCountChange]);

  const markRead = (id: string) => {
    if (readIds.includes(id)) return;
    const next = [...readIds, id];
    setReadIds(next);
    saveReadNotificationIds(next);
  };

  const markAllRead = () => {
    const merged = Array.from(new Set([...readIds, ...notifications.map((n) => n.id)]));
    setReadIds(merged);
    saveReadNotificationIds(merged);
  };

  const handleCopyCoupon = async (code: string, id: string) => {
    markRead(id);
    try {
      await navigator.clipboard?.writeText(code);
      setCopiedCode(code);
      window.setTimeout(() => setCopiedCode(null), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true" aria-label="Notifications">
      <button
        type="button"
        onClick={onClose}
        aria-label="Close notifications backdrop"
        className="flex-1 bg-stone-950/40 backdrop-blur-[2px]"
      />
      <div className="w-full max-w-md bg-[#FAF9F6] border-l border-stone-200 h-full flex flex-col shadow-2xl">
        <div className="px-5 py-4 bg-white border-b border-stone-200 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <IconBell size={18} className="text-stone-900" />
            <div>
              <h2 className="text-sm font-bold text-stone-900">Notifications &amp; Offers</h2>
              <p className="text-[11px] text-stone-500 tabular-nums">
                {unreadCount > 0 ? `${unreadCount} unread update(s)` : 'All caught up'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {unreadCount > 0 && (
              <button
                type="button"
                onClick={markAllRead}
                className="text-xs font-medium text-sky-700 hover:underline px-2 py-1"
              >
                Mark all read
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close notifications"
              className="h-9 w-9 rounded-lg border border-stone-200 bg-white text-stone-700 inline-flex items-center justify-center hover:bg-stone-50"
            >
              <IconX size={16} />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {!customerSession && (
            <div className="rounded-xl border border-stone-200 bg-white p-3.5 flex items-center justify-between gap-3">
              <div className="text-xs text-stone-600">
                <p className="font-semibold text-stone-900">Sign in for live order &amp; stock alerts</p>
                <p className="text-[11px] mt-0.5">Get notified when orders ship or saved items restock.</p>
              </div>
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onRequireAuth();
                }}
                className="h-9 px-3.5 rounded-lg bg-stone-900 text-white text-xs font-semibold shrink-0"
              >
                Sign In
              </button>
            </div>
          )}

          {loadingCustomerFeed && notifications.length === 0 && (
            <div className="rounded-xl border border-stone-200 bg-white p-6 text-center text-xs text-stone-500">
              Checking your order &amp; showroom updates...
            </div>
          )}

          {notifications.length === 0 ? (
            <div className="rounded-xl border border-stone-200 bg-white p-8 text-center space-y-2">
              <p className="text-sm font-semibold text-stone-900">No active notifications</p>
              <p className="text-xs text-stone-500">
                Showroom announcements, seasonal offers, and order updates will appear here.
              </p>
            </div>
          ) : (
            notifications.map((entry) => {
              const isRead = readIds.includes(entry.id);
              const Icon =
                entry.category === 'order'
                  ? IconTruck
                  : entry.category === 'offer'
                    ? IconTag
                    : entry.category === 'stock'
                      ? IconPackage
                      : IconSparkles;
              return (
                <div
                  key={entry.id}
                  className={`rounded-xl border p-3.5 transition-colors space-y-2 ${
                    isRead ? 'border-stone-200 bg-white/80' : 'border-stone-300 bg-white'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <div className="h-8 w-8 rounded-lg bg-stone-100 text-stone-700 flex items-center justify-center shrink-0 mt-0.5">
                        <Icon size={15} />
                      </div>
                      <div className="min-w-0">
                        <p className={`text-xs ${isRead ? 'font-medium text-stone-800' : 'font-semibold text-stone-900'}`}>
                          {entry.title}
                        </p>
                        <p className="text-xs text-stone-600 mt-0.5 leading-relaxed">{entry.body}</p>
                        {entry.timestampLabel && (
                          <p className="text-[11px] text-stone-400 mt-1 tabular-nums">{entry.timestampLabel}</p>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                    {entry.couponCode && (
                      <button
                        type="button"
                        onClick={() => void handleCopyCoupon(entry.couponCode!, entry.id)}
                        className="h-8 px-2.5 rounded-lg border border-stone-200 bg-stone-50 hover:bg-stone-100 text-[11px] font-semibold text-stone-800 inline-flex items-center gap-1"
                      >
                        {copiedCode === entry.couponCode ? (
                          <>
                            <IconCheck size={13} className="text-emerald-700" />
                            <span>Copied</span>
                          </>
                        ) : (
                          <>
                            <IconCopy size={13} />
                            <span>Copy {entry.couponCode}</span>
                          </>
                        )}
                      </button>
                    )}
                    {entry.actionPath && entry.actionLabel && (
                      <button
                        type="button"
                        onClick={() => {
                          markRead(entry.id);
                          onClose();
                          onNavigate(entry.actionPath!);
                        }}
                        className="h-8 px-3 rounded-lg bg-stone-900 hover:bg-stone-800 text-white text-[11px] font-semibold"
                      >
                        {entry.actionLabel}
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
