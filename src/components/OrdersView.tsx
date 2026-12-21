import { useEffect, useState } from 'react';
import { ReceiptText, ArrowRight, Ban } from 'lucide-react';
import { OrderTrackingTimeline } from './OrderTrackingTimeline.tsx';
import { OrderConfirmationCard } from './OrderConfirmationCard.tsx';
import { streamOrderStatus } from '../lib/api.ts';
import type {
  AuthenticatedUser,
  OrderDto,
  OrderPreviewDto,
  OrderStatusEvent,
} from '../shared/types.ts';

interface OrdersViewProps {
  user: AuthenticatedUser | null;
  orders: OrderDto[];
  pendingPreview: OrderPreviewDto | null;
  isPlacingOrder: boolean;
  isCancellingId: string | null;
  orderError: string | null;
  cancelError: string | null;
  onOpenAuth: () => void;
  onOpenBrowse: () => void;
  onConfirmOrder: (payload: { confirmationId: string; highValueAckToken?: string }) => void;
  onDismissPreview: () => void;
  onCancelOrder: (orderId: string) => void;
  onClearCancelError: () => void;
  onOrderStatusEvent: (event: OrderStatusEvent) => void;
}

function formatAmount(amount: number): string {
  return `₹${amount.toLocaleString('en-IN')}`;
}

export function OrdersView({
  user,
  orders,
  pendingPreview,
  isPlacingOrder,
  isCancellingId,
  orderError,
  cancelError,
  onOpenAuth,
  onOpenBrowse,
  onConfirmOrder,
  onDismissPreview,
  onCancelOrder,
  onClearCancelError,
  onOrderStatusEvent,
}: OrdersViewProps) {
  const [selectedOrderId, setSelectedOrderId] = useState<string | null>(orders[0]?.id ?? null);
  const [streamStatus, setStreamStatus] = useState<
    'idle' | 'connecting' | 'live' | 'reconnecting' | 'error'
  >('idle');
  const [streamNotice, setStreamNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedOrderId && orders.length > 0) {
      setSelectedOrderId(orders[0].id);
    } else if (
      selectedOrderId &&
      orders.length > 0 &&
      !orders.some((o) => o.id === selectedOrderId)
    ) {
      setSelectedOrderId(orders[0].id);
    }
  }, [orders, selectedOrderId]);

  const activeOrder = orders.find((o) => o.id === selectedOrderId) ?? orders[0] ?? null;
  const isTerminal =
    activeOrder?.status === 'DELIVERED' || activeOrder?.status === 'CANCELLED';

  // Open authenticated SSE stream for the selected active (non-terminal) order
  useEffect(() => {
    setStreamNotice(null);
    if (!user || !activeOrder || isTerminal) {
      setStreamStatus('idle');
      return;
    }

    let cancelled = false;
    let reconnectTimer: number | null = null;
    let stopCurrent: (() => void) | null = null;
    let attempts = 0;

    const connect = () => {
      if (cancelled) return;
      setStreamStatus(attempts === 0 ? 'connecting' : 'reconnecting');
      stopCurrent = streamOrderStatus(
        activeOrder.id,
        (event) => {
          if (cancelled) return;
          attempts = 0;
          setStreamStatus('live');
          setStreamNotice(null);
          onOrderStatusEvent(event);
        },
        (msg) => {
          if (cancelled) return;
          if (attempts < 2 && !/HTTP 40[134]/.test(msg)) {
            attempts += 1;
            setStreamStatus('reconnecting');
            setStreamNotice('Connection interrupted — reconnecting...');
            reconnectTimer = window.setTimeout(connect, 2500 * attempts);
          } else {
            setStreamStatus('error');
            setStreamNotice(msg);
          }
        },
      );
    };

    connect();

    return () => {
      cancelled = true;
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      stopCurrent?.();
    };
  }, [user?.id, activeOrder?.id, isTerminal]);

  return (
    <div className="h-full overflow-y-auto bg-[#FAF7F2] px-4 sm:px-8 py-6 sm:py-8">
      <div className="max-w-4xl mx-auto space-y-6 animate-gentle-in">
        <header>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#1F1A17] tracking-tight">
            Orders &amp; live tracking
          </h1>
          <p className="text-sm text-[#665B52] mt-1">
            Confirm pending quotes, track active orders over live SSE streams, and cancel eligible
            orders.
          </p>
        </header>

        {pendingPreview && (
          <OrderConfirmationCard
            quote={pendingPreview}
            isSubmitting={isPlacingOrder}
            errorMessage={orderError}
            onConfirm={onConfirmOrder}
            onCancel={onDismissPreview}
          />
        )}

        {!user ? (
          <div className="rounded-2xl border border-[#E5DDD0] bg-white p-8 text-center">
            <div className="w-12 h-12 rounded-2xl bg-[#FAF7F2] border border-[#E5DDD0] flex items-center justify-center mx-auto mb-4">
              <ReceiptText className="w-5 h-5 text-[#8C8076]" />
            </div>
            <h2 className="font-display text-lg font-semibold text-[#1F1A17]">
              Sign in to view your orders
            </h2>
            <p className="text-sm text-[#665B52] mt-1.5 max-w-md mx-auto leading-relaxed">
              Order history and authenticated live SSE tracking are strictly scoped to your
              account.
            </p>
            <button
              type="button"
              onClick={onOpenAuth}
              className="mt-5 inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#E05314] hover:bg-[#C5440C] text-white text-sm font-medium transition-colors whitespace-nowrap"
            >
              <span>Sign in to view orders</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        ) : orders.length === 0 ? (
          <div className="rounded-2xl border border-[#E5DDD0] bg-white p-8 text-center">
            <div className="w-12 h-12 rounded-2xl bg-[#FAF7F2] border border-[#E5DDD0] flex items-center justify-center mx-auto mb-4">
              <ReceiptText className="w-5 h-5 text-[#8C8076]" />
            </div>
            <h2 className="font-display text-lg font-semibold text-[#1F1A17]">No orders yet</h2>
            <p className="text-sm text-[#665B52] mt-1.5 max-w-md mx-auto leading-relaxed">
              Browse restaurants, add dishes to your cart, and preview an order to place your first
              Twiggy Genie order.
            </p>
            <button
              type="button"
              onClick={onOpenBrowse}
              className="mt-5 inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#E05314] hover:bg-[#C5440C] text-white text-sm font-medium transition-colors whitespace-nowrap"
            >
              <span>Browse restaurants</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-5 space-y-2.5">
              {orders.map((order) => {
                const selected = activeOrder?.id === order.id;
                return (
                  <button
                    key={order.id}
                    type="button"
                    onClick={() => {
                      onClearCancelError();
                      setSelectedOrderId(order.id);
                    }}
                    className={`w-full text-left rounded-2xl border p-4 transition-colors ${
                      selected
                        ? 'bg-white border-[#E05314]'
                        : 'bg-white border-[#E5DDD0] hover:border-[#C7BBAE]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-mono text-xs text-[#665B52]">
                        {order.orderNumber}
                      </span>
                      <span className="text-xs font-medium text-[#E05314]">
                        {order.status.replace(/_/g, ' ')}
                      </span>
                    </div>
                    <p className="font-display text-base font-semibold text-[#1F1A17] mt-1 truncate">
                      {order.restaurant.name}
                    </p>
                    <div className="mt-2 flex items-center justify-between text-xs text-[#665B52]">
                      <span>
                        {order.items.reduce((sum, i) => sum + i.quantity, 0)} item(s) ·{' '}
                        {order.delivery.city}
                      </span>
                      <span className="font-mono font-medium text-[#1F1A17] tabular-nums">
                        {formatAmount(order.pricing.total)}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>

            {activeOrder && (
              <div className="lg:col-span-7 space-y-4">
                <OrderTrackingTimeline
                  orderNumber={activeOrder.orderNumber}
                  currentStatus={activeOrder.status}
                  timestamps={activeOrder.timestamps}
                  cancelReason={activeOrder.cancelReason}
                  streamStatus={streamStatus}
                  streamMessage={streamNotice}
                />

                {(cancelError || (orderError && !pendingPreview)) && (
                  <div
                    role="alert"
                    className="rounded-xl bg-[#FFF3ED] border border-[#F4C4AE] px-4 py-2.5 text-xs text-[#9C3409]"
                  >
                    {cancelError ?? orderError}
                  </div>
                )}

                <div className="rounded-2xl border border-[#E5DDD0] bg-white p-6 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="font-mono text-xs text-[#8C8076]">{activeOrder.orderNumber}</p>
                      <h3 className="font-display text-lg font-semibold text-[#1F1A17]">
                        {activeOrder.restaurant.name}
                      </h3>
                      {activeOrder.eta.estimatedEtaMinutes != null && (
                        <p className="text-xs text-[#665B52] mt-0.5">
                          Estimated delivery: {activeOrder.eta.estimatedEtaMinutes} min (
                          {activeOrder.eta.prepTimeMinutes}m prep +{' '}
                          {activeOrder.eta.travelTimeMinutes}m travel
                          {activeOrder.eta.distanceKm != null
                            ? ` · ${activeOrder.eta.distanceKm.toFixed(2)} km`
                            : ''}
                          )
                        </p>
                      )}
                    </div>

                    {activeOrder.canCancel && (
                      <button
                        type="button"
                        disabled={isCancellingId === activeOrder.id}
                        onClick={() => onCancelOrder(activeOrder.id)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#E5DDD0] hover:bg-[#FFF3ED] hover:border-[#F4C4AE] text-xs font-medium text-[#9C3409] transition-colors disabled:opacity-50"
                      >
                        <Ban className="w-3.5 h-3.5" />
                        <span>
                          {isCancellingId === activeOrder.id ? 'Cancelling...' : 'Cancel order'}
                        </span>
                      </button>
                    )}
                  </div>

                  <ul className="divide-y divide-[#E5DDD0]/70">
                    {activeOrder.items.map((item) => (
                      <li
                        key={item.id}
                        className="py-2 flex items-center justify-between gap-4 text-sm"
                      >
                        <span className="text-[#1F1A17]">
                          <span className="font-mono text-xs text-[#665B52] mr-2 tabular-nums">
                            {item.quantity}x
                          </span>
                          {item.dishName}
                        </span>
                        <span className="font-mono text-sm text-[#1F1A17] tabular-nums">
                          {formatAmount(item.lineTotal)}
                        </span>
                      </li>
                    ))}
                  </ul>

                  <div className="pt-3 border-t border-[#E5DDD0] space-y-1 text-sm">
                    <div className="flex justify-between text-[#665B52]">
                      <span>Subtotal</span>
                      <span className="font-mono tabular-nums">
                        {formatAmount(activeOrder.pricing.subtotal)}
                      </span>
                    </div>
                    <div className="flex justify-between text-[#665B52]">
                      <span>Delivery fee</span>
                      <span className="font-mono tabular-nums">
                        {formatAmount(activeOrder.pricing.deliveryFee)}
                      </span>
                    </div>
                    <div className="flex justify-between text-[#665B52]">
                      <span>Taxes</span>
                      <span className="font-mono tabular-nums">
                        {formatAmount(activeOrder.pricing.taxes)}
                      </span>
                    </div>
                    <div className="flex justify-between pt-2 border-t border-[#E5DDD0]/70 font-semibold text-[#1F1A17]">
                      <span>Total</span>
                      <span className="font-mono tabular-nums">
                        {formatAmount(activeOrder.pricing.total)}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {!pendingPreview && <OrderConfirmationCard quote={null} />}
      </div>
    </div>
  );
}
