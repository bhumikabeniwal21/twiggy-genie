import { EventEmitter } from 'node:events';
import { getPrismaClient } from '../db/client.ts';
import type { OrderStatus } from '../types/domain.ts';

export const ORDER_LIFECYCLE: readonly OrderStatus[] = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
] as const;

export const CANCELLABLE_STATUSES: ReadonlySet<OrderStatus> = new Set([
  'PLACED',
  'ACCEPTED',
]);

export interface OrderStatusEvent {
  orderId: string;
  orderNumber: string;
  userId: string;
  status: OrderStatus;
  timestamp: string;
  note: string;
  nextStatusAt: string | null;
  canCancel: boolean;
}

const STATUS_NOTES: Readonly<Record<OrderStatus, string>> = {
  PLACED: 'Order placed and sent to the restaurant.',
  ACCEPTED: 'Restaurant accepted your order.',
  CONFIRMED: 'Order confirmed by the restaurant.',
  PREPARING: 'Kitchen is preparing your dishes.',
  OUT_FOR_DELIVERY: 'Delivery partner is on the way.',
  DELIVERED: 'Order delivered. Enjoy your meal!',
  CANCELLED: 'Order was cancelled.',
};

export const orderEventBus = new EventEmitter();
orderEventBus.setMaxListeners(200);

let simulatorTimer: NodeJS.Timeout | null = null;
let isSweeping = false;

export function getNextOrderStatus(current: OrderStatus): OrderStatus | null {
  if (current === 'CANCELLED' || current === 'DELIVERED') {
    return null;
  }
  const index = ORDER_LIFECYCLE.indexOf(current);
  if (index === -1 || index >= ORDER_LIFECYCLE.length - 1) {
    return null;
  }
  return ORDER_LIFECYCLE[index + 1];
}

export function canCancelOrder(status: OrderStatus): boolean {
  return CANCELLABLE_STATUSES.has(status);
}

export function getStatusNote(status: OrderStatus): string {
  return STATUS_NOTES[status] ?? `Order status updated to ${status}.`;
}

export function emitOrderStatusEvent(event: OrderStatusEvent): void {
  orderEventBus.emit(`order:${event.orderId}`, event);
}

function getTimestampUpdate(nextStatus: OrderStatus, now: Date) {
  switch (nextStatus) {
    case 'ACCEPTED':
      return { acceptedAt: now };
    case 'PREPARING':
      return { preparingAt: now };
    case 'OUT_FOR_DELIVERY':
      return { outForDeliveryAt: now };
    case 'DELIVERED':
      return { deliveredAt: now };
    default:
      return {};
  }
}

/**
 * Atomically advances a single persisted order by one lifecycle step using an
 * optimistic conditional updateMany so duplicate or raced transitions cannot happen.
 */
export async function advanceOrderOnce(
  orderId: string,
  options?: { force?: boolean },
): Promise<{ transitioned: boolean; orderStatus: OrderStatus | null }> {
  const prisma = getPrismaClient();
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: {
      id: true,
      orderNumber: true,
      userId: true,
      status: true,
      simIntervalSeconds: true,
      nextStatusAt: true,
    },
  });

  if (!order) return { transitioned: false, orderStatus: null };

  const currentStatus = order.status as OrderStatus;
  const nextStatus = getNextOrderStatus(currentStatus);
  if (!nextStatus) return { transitioned: false, orderStatus: currentStatus };

  const now = new Date();
  if (!options?.force && order.nextStatusAt && order.nextStatusAt.getTime() > now.getTime()) {
    return { transitioned: false, orderStatus: currentStatus };
  }

  const nextSchedule =
    nextStatus === 'DELIVERED'
      ? null
      : new Date(now.getTime() + Math.max(1, order.simIntervalSeconds) * 1000);

  const updated = await prisma.order.updateMany({
    where: {
      id: order.id,
      status: currentStatus,
      ...(options?.force ? {} : { nextStatusAt: { lte: now } }),
    },
    data: {
      status: nextStatus,
      nextStatusAt: nextSchedule,
      ...getTimestampUpdate(nextStatus, now),
    },
  });

  if (updated.count !== 1) {
    return { transitioned: false, orderStatus: currentStatus };
  }

  emitOrderStatusEvent({
    orderId: order.id,
    orderNumber: order.orderNumber,
    userId: order.userId,
    status: nextStatus,
    timestamp: now.toISOString(),
    note: getStatusNote(nextStatus),
    nextStatusAt: nextSchedule ? nextSchedule.toISOString() : null,
    canCancel: canCancelOrder(nextStatus),
  });

  return { transitioned: true, orderStatus: nextStatus };
}

/**
 * Sweeps PostgreSQL for all active orders whose scheduled transition time has passed.
 * Because schedules live in `orders.next_status_at`, simulation resumes cleanly after restart.
 */
export async function sweepDueOrders(): Promise<number> {
  if (isSweeping) return 0;
  isSweeping = true;
  let transitionedCount = 0;

  try {
    const prisma = getPrismaClient();
    const now = new Date();
    const dueOrders = await prisma.order.findMany({
      where: {
        status: { in: ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY'] },
        nextStatusAt: { lte: now },
      },
      select: { id: true },
      take: 50,
      orderBy: { nextStatusAt: 'asc' },
    });

    for (const row of dueOrders) {
      const result = await advanceOrderOnce(row.id);
      if (result.transitioned) transitionedCount += 1;
    }
  } catch (err: unknown) {
    console.error(
      '[simulator] Sweep error:',
      err instanceof Error ? err.message : 'unknown error',
    );
  } finally {
    isSweeping = false;
  }

  return transitionedCount;
}

export function startOrderSimulator(pollIntervalMs = 2000): void {
  if (simulatorTimer) return;
  simulatorTimer = setInterval(() => {
    void sweepDueOrders();
  }, pollIntervalMs);
  simulatorTimer.unref?.();
  // Run an immediate catch-up sweep so orders resume cleanly after restarts
  void sweepDueOrders();
}

export function stopOrderSimulator(): void {
  if (simulatorTimer) {
    clearInterval(simulatorTimer);
    simulatorTimer = null;
  }
}
