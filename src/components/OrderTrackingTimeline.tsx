import {
  Check,
  Clock,
  PackageCheck,
  Bike,
  UtensilsCrossed,
  Ban,
  RefreshCw,
} from 'lucide-react';
import type { OrderMilestone, OrderStatus } from '../shared/types.ts';

interface OrderTrackingTimelineProps {
  orderNumber?: string;
  currentStatus: OrderStatus | null;
  timestamps?: {
    placedAt: string;
    acceptedAt: string | null;
    preparingAt: string | null;
    outForDeliveryAt: string | null;
    deliveredAt: string | null;
    cancelledAt: string | null;
  };
  cancelReason?: string | null;
  canCancel?: boolean;
  isCancelling?: boolean;
  onCancel?: () => void;
  streamStatus?: 'idle' | 'connecting' | 'live' | 'reconnecting' | 'error';
  streamMessage?: string | null;
  milestones?: OrderMilestone[];
}

function formatTime(iso: string | null | undefined): string | undefined {
  if (!iso) return undefined;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return undefined;
  return parsed.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function StageIcon({ status, active }: { status: OrderStatus; active: boolean }) {
  const cls = `w-4 h-4 ${active ? 'text-white' : 'text-[#8C8076]'}`;
  switch (status) {
    case 'PLACED':
      return <Clock className={cls} aria-hidden="true" />;
    case 'ACCEPTED':
    case 'CONFIRMED':
      return <PackageCheck className={cls} aria-hidden="true" />;
    case 'PREPARING':
      return <UtensilsCrossed className={cls} aria-hidden="true" />;
    case 'OUT_FOR_DELIVERY':
      return <Bike className={cls} aria-hidden="true" />;
    case 'DELIVERED':
      return <Check className={cls} aria-hidden="true" />;
    default:
      return <Ban className={cls} aria-hidden="true" />;
  }
}

export function OrderTrackingTimeline({
  orderNumber,
  currentStatus,
  timestamps,
  cancelReason,
  canCancel,
  isCancelling = false,
  onCancel,
  streamStatus = 'idle',
  streamMessage,
  milestones,
}: OrderTrackingTimelineProps) {
  const stages: OrderMilestone[] = milestones ?? [
    {
      status: 'PLACED',
      label: 'Placed',
      description: 'Order recorded with verified confirmation token',
      timestamp: formatTime(timestamps?.placedAt),
    },
    {
      status: 'ACCEPTED',
      label: 'Accepted',
      description: 'Restaurant accepted order (cancellable before preparation)',
      timestamp: formatTime(timestamps?.acceptedAt),
    },
    {
      status: 'PREPARING',
      label: 'Preparing',
      description: 'Kitchen is preparing your dishes',
      timestamp: formatTime(timestamps?.preparingAt),
    },
    {
      status: 'OUT_FOR_DELIVERY',
      label: 'Out for delivery',
      description: 'Delivery partner is on the way to your address',
      timestamp: formatTime(timestamps?.outForDeliveryAt),
    },
    {
      status: 'DELIVERED',
      label: 'Delivered',
      description: 'Order completed and handed off',
      timestamp: formatTime(timestamps?.deliveredAt),
    },
  ];

  const activeIndex =
    currentStatus && currentStatus !== 'CANCELLED'
      ? stages.findIndex((m) => m.status === currentStatus)
      : -1;

  return (
    <section
      aria-label="Live order tracking"
      className="rounded-2xl border border-[#E5DDD0] bg-white p-5 sm:p-6 shadow-xs"
    >
      <div className="flex flex-wrap items-start justify-between gap-2 mb-4">
        <div>
          <h3 className="font-display text-base font-semibold text-[#1F1A17]">
            Order tracking
            {orderNumber && (
              <span className="font-mono text-xs font-normal text-[#665B52] ml-2">
                {orderNumber}
              </span>
            )}
          </h3>
          <p className="text-[11px] text-[#8C8076] mt-0.5">
            Demonstration simulator · simulated stage timing is separate from real-world delivery
            ETA
          </p>
        </div>

        <div className="flex items-center gap-2 text-xs text-[#665B52]">
          {streamStatus === 'reconnecting' || streamStatus === 'connecting' ? (
            <span className="inline-flex items-center gap-1.5 text-[#C5440C]">
              <RefreshCw className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              <span>{streamStatus === 'reconnecting' ? 'Reconnecting...' : 'Connecting...'}</span>
            </span>
          ) : streamStatus === 'error' ? (
            <span className="text-[#9C3409]">{streamMessage ?? 'Stream disconnected'}</span>
          ) : (
            <span>
              {currentStatus === 'CANCELLED'
                ? 'Cancelled'
                : currentStatus
                  ? stages[activeIndex]?.label ?? currentStatus
                  : 'Waiting for updates'}
            </span>
          )}
        </div>
      </div>

      {currentStatus === 'CANCELLED' ? (
        <div className="flex items-start gap-3 rounded-xl bg-[#FAF7F2] border border-[#E5DDD0] px-4 py-3 text-sm text-[#1F1A17]">
          <Ban className="w-4 h-4 text-[#E05314] shrink-0 mt-0.5" aria-hidden="true" />
          <div>
            <p className="font-medium">This order was cancelled.</p>
            <p className="text-xs text-[#665B52] mt-0.5">
              {cancelReason || 'Cancelled before kitchen handoff.'}
              {timestamps?.cancelledAt ? ` · ${formatTime(timestamps.cancelledAt)}` : ''}
            </p>
          </div>
        </div>
      ) : (
        <ol className="space-y-4">
          {stages.map((stage, index) => {
            const reached = activeIndex >= index && activeIndex !== -1;
            const isLast = index === stages.length - 1;

            return (
              <li key={stage.status} className="relative flex items-start gap-4">
                {!isLast && (
                  <span
                    aria-hidden="true"
                    className={`absolute left-[15px] top-8 h-6 w-px ${
                      activeIndex > index ? 'bg-[#E05314]' : 'bg-[#E5DDD0]'
                    }`}
                  />
                )}
                <div
                  className={`relative z-10 w-8 h-8 rounded-full flex items-center justify-center shrink-0 transition-colors ${
                    reached ? 'bg-[#E05314]' : 'bg-[#F2ECE3] border border-[#E5DDD0]'
                  }`}
                >
                  <StageIcon status={stage.status} active={reached} />
                </div>
                <div className="min-w-0 pt-0.5 flex-1">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span
                      className={`text-sm font-medium ${
                        reached ? 'text-[#1F1A17]' : 'text-[#665B52]'
                      }`}
                    >
                      {stage.label}
                    </span>
                    {stage.timestamp && (
                      <span className="font-mono text-xs text-[#8C8076] tabular-nums">
                        {stage.timestamp}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[#665B52] mt-0.5">{stage.description}</p>
                </div>
              </li>
            );
          })}
        </ol>
      )}

      {canCancel && onCancel && currentStatus !== 'CANCELLED' && (
        <div className="mt-4 pt-3 border-t border-[#E5DDD0]/80 flex items-center justify-between gap-3">
          <span className="text-[11px] text-[#8C8076]">
            Cancellation available before preparation begins.
          </span>
          <button
            type="button"
            disabled={isCancelling}
            onClick={onCancel}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E5DDD0] bg-white hover:bg-[#FFF3ED] hover:border-[#F4C4AE] text-xs font-medium text-[#9C3409] disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            <Ban className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{isCancelling ? 'Cancelling...' : 'Cancel order'}</span>
          </button>
        </div>
      )}
    </section>
  );
}
