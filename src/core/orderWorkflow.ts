import type { StoreOrderStatus } from '../types/decorbiz.ts';

export type OrderFulfillmentType = 'delivery' | 'pickup';

export type OrderPipelineFilter =
  | 'all'
  | 'pending'
  | 'confirmed'
  | 'packing'
  | 'dispatched'
  | 'completed'
  | 'cancelled';

export interface OrderPipelineStageMeta {
  id: OrderPipelineFilter;
  stepNo?: number;
  label: string;
}

export const ORDER_PIPELINE_STAGES: readonly OrderPipelineStageMeta[] = [
  { id: 'all', label: 'All Orders' },
  { id: 'pending', stepNo: 1, label: 'Pending' },
  { id: 'confirmed', stepNo: 2, label: 'Confirmed' },
  { id: 'packing', stepNo: 3, label: 'Packed' },
  { id: 'dispatched', stepNo: 4, label: 'Out for Delivery / Pickup' },
  { id: 'completed', stepNo: 5, label: 'Completed' },
  { id: 'cancelled', label: 'Cancelled' },
];

export const VALID_ORDER_STATUSES: readonly StoreOrderStatus[] = [
  'pending',
  'confirmed',
  'packing',
  'out_for_delivery',
  'ready_for_pickup',
  'delivered',
  'picked_up',
  'cancelled',
];

export function getOrderStatusLabel(
  status: StoreOrderStatus,
  fulfillmentType?: OrderFulfillmentType
): string {
  switch (status) {
    case 'pending':
      return 'Pending Confirmation';
    case 'confirmed':
      return 'Confirmed';
    case 'packing':
      return 'Packed';
    case 'out_for_delivery':
      return 'Out for Delivery';
    case 'ready_for_pickup':
      return 'Ready for Pickup';
    case 'delivered':
      return 'Completed (Delivered)';
    case 'picked_up':
      return fulfillmentType === 'pickup' ? 'Completed (Picked Up)' : 'Completed';
    case 'cancelled':
      return 'Cancelled';
    default:
      return String(status);
  }
}

export function getAllowedNextOrderStatuses(
  currentStatus: StoreOrderStatus,
  fulfillmentType: OrderFulfillmentType
): StoreOrderStatus[] {
  switch (currentStatus) {
    case 'pending':
      return ['confirmed', 'cancelled'];
    case 'confirmed':
      return ['packing', 'cancelled'];
    case 'packing':
      return [
        fulfillmentType === 'pickup' ? 'ready_for_pickup' : 'out_for_delivery',
        'cancelled',
      ];
    case 'out_for_delivery':
      return ['delivered', 'cancelled'];
    case 'ready_for_pickup':
      return ['picked_up', 'cancelled'];
    case 'delivered':
    case 'picked_up':
    case 'cancelled':
    default:
      return [];
  }
}

export function isValidOrderTransition(
  currentStatus: StoreOrderStatus,
  targetStatus: StoreOrderStatus,
  fulfillmentType: OrderFulfillmentType
): boolean {
  if (currentStatus === targetStatus) return true;
  return getAllowedNextOrderStatuses(currentStatus, fulfillmentType).includes(targetStatus);
}

export interface OrderPrimaryAction {
  targetStatus: StoreOrderStatus;
  label: string;
  shortLabel: string;
}

export function getPrimaryNextOrderAction(
  currentStatus: StoreOrderStatus,
  fulfillmentType: OrderFulfillmentType
): OrderPrimaryAction | null {
  switch (currentStatus) {
    case 'pending':
      return {
        targetStatus: 'confirmed',
        label: 'Confirm Order',
        shortLabel: 'Confirm',
      };
    case 'confirmed':
      return {
        targetStatus: 'packing',
        label: 'Mark Packed',
        shortLabel: 'Mark Packed',
      };
    case 'packing':
      return fulfillmentType === 'pickup'
        ? {
            targetStatus: 'ready_for_pickup',
            label: 'Ready for Pickup',
            shortLabel: 'Ready Pickup',
          }
        : {
            targetStatus: 'out_for_delivery',
            label: 'Out for Delivery',
            shortLabel: 'Out for Delivery',
          };
    case 'out_for_delivery':
      return {
        targetStatus: 'delivered',
        label: 'Mark Completed',
        shortLabel: 'Complete',
      };
    case 'ready_for_pickup':
      return {
        targetStatus: 'picked_up',
        label: 'Mark Completed',
        shortLabel: 'Complete',
      };
    default:
      return null;
  }
}

export function matchesOrderPipelineFilter(
  status: StoreOrderStatus,
  filter: OrderPipelineFilter | string
): boolean {
  if (!filter || filter === 'all') return true;
  if (filter === 'dispatched') {
    return status === 'out_for_delivery' || status === 'ready_for_pickup';
  }
  if (filter === 'completed') {
    return status === 'delivered' || status === 'picked_up';
  }
  return status === filter;
}

export interface OrderTimelineStep {
  key: 'placed' | 'confirmed' | 'packed' | 'dispatched' | 'completed';
  number: number;
  label: string;
  timestamp: string | null;
  state: 'done' | 'current' | 'upcoming' | 'cancelled';
}

export interface OrderTimelineSummary {
  isCancelled: boolean;
  cancelledAt: string | null;
  steps: OrderTimelineStep[];
}

export function getOrderTimelineSteps(order: {
  status: StoreOrderStatus;
  fulfillment_type: OrderFulfillmentType;
  created_at?: string | null;
  confirmed_at?: string | null;
  packed_at?: string | null;
  dispatched_at?: string | null;
  delivered_at?: string | null;
  cancelled_at?: string | null;
}): OrderTimelineSummary {
  const dispatchLabel =
    order.fulfillment_type === 'pickup' ? 'Ready for Pickup' : 'Out for Delivery';
  const rawSteps: Array<{
    key: OrderTimelineStep['key'];
    number: number;
    label: string;
    timestamp: string | null;
  }> = [
    { key: 'placed', number: 1, label: 'Order Placed', timestamp: order.created_at || null },
    { key: 'confirmed', number: 2, label: 'Confirmed', timestamp: order.confirmed_at || null },
    { key: 'packed', number: 3, label: 'Packed', timestamp: order.packed_at || null },
    { key: 'dispatched', number: 4, label: dispatchLabel, timestamp: order.dispatched_at || null },
    { key: 'completed', number: 5, label: 'Completed', timestamp: order.delivered_at || null },
  ];

  if (order.status === 'cancelled') {
    const furthestIdx = order.dispatched_at
      ? 3
      : order.packed_at
        ? 2
        : order.confirmed_at
          ? 1
          : 0;
    return {
      isCancelled: true,
      cancelledAt: order.cancelled_at || null,
      steps: rawSteps.map((st, idx) => ({
        ...st,
        state: idx <= furthestIdx ? 'done' : 'cancelled',
      })),
    };
  }

  let currentIdx = 0;
  let allCompleted = false;
  switch (order.status) {
    case 'pending':
      currentIdx = 0;
      break;
    case 'confirmed':
      currentIdx = 1;
      break;
    case 'packing':
      currentIdx = 2;
      break;
    case 'out_for_delivery':
    case 'ready_for_pickup':
      currentIdx = 3;
      break;
    case 'delivered':
    case 'picked_up':
      currentIdx = 4;
      allCompleted = true;
      break;
    default:
      currentIdx = 0;
      break;
  }

  return {
    isCancelled: false,
    cancelledAt: null,
    steps: rawSteps.map((st, idx) => ({
      ...st,
      state: allCompleted
        ? 'done'
        : idx < currentIdx
          ? 'done'
          : idx === currentIdx
            ? 'current'
            : 'upcoming',
    })),
  };
}
