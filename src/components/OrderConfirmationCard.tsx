import { useEffect, useState } from 'react';
import { ShieldCheck, MapPin, Clock, AlertTriangle, Check } from 'lucide-react';
import type { ClientSafePreview, OrderPreviewDto } from '../shared/types.ts';

interface OrderConfirmationCardProps {
  quote?: OrderPreviewDto | null;
  chatPreview?: ClientSafePreview | null;
  isSubmitting?: boolean;
  errorMessage?: string | null;
  onConfirm?: (payload: { confirmationId: string; highValueAckToken?: string }) => void;
  onConfirmChat?: () => void;
  onAckHighValue?: () => void;
  onEditCart?: () => void;
  onCancel?: () => void;
}

function formatAmount(amount: number): string {
  return `₹${amount.toLocaleString('en-IN')}`;
}

function useExpiryCountdown(expiresAt: string | undefined): {
  remainingSeconds: number | null;
  isExpired: boolean;
  label: string;
} {
  const computeRemaining = (iso: string | undefined): number | null => {
    if (!iso) return null;
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return null;
    return Math.max(0, Math.floor((ms - Date.now()) / 1000));
  };

  const [remaining, setRemaining] = useState<number | null>(() => computeRemaining(expiresAt));

  useEffect(() => {
    setRemaining(computeRemaining(expiresAt));
    if (!expiresAt) return;
    const timer = window.setInterval(() => {
      const next = computeRemaining(expiresAt);
      setRemaining(next);
      if (next === 0) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [expiresAt]);

  if (remaining === null) {
    return { remainingSeconds: null, isExpired: false, label: '' };
  }
  const mins = Math.floor(remaining / 60);
  const secs = remaining % 60;
  return {
    remainingSeconds: remaining,
    isExpired: remaining <= 0,
    label: remaining <= 0 ? 'Expired' : `Expires in ${mins}:${String(secs).padStart(2, '0')}`,
  };
}

export function OrderConfirmationCard({
  quote = null,
  chatPreview = null,
  isSubmitting = false,
  errorMessage,
  onConfirm,
  onConfirmChat,
  onAckHighValue,
  onEditCart,
  onCancel,
}: OrderConfirmationCardProps) {
  const [highValueChecked, setHighValueChecked] = useState(false);
  const activeExpiry = chatPreview?.expiresAt ?? quote?.expiresAt;
  const countdown = useExpiryCountdown(activeExpiry);

  useEffect(() => {
    setHighValueChecked(false);
  }, [quote?.confirmationId, chatPreview?.expiresAt]);

  if (chatPreview) {
    const needsHighValueAck =
      chatPreview.requiresHighValueAck && !chatPreview.highValueAcknowledged;
    const canConfirmChat = !isSubmitting && !countdown.isExpired && !needsHighValueAck;

    return (
      <section
        aria-label="Order confirmation"
        className={`rounded-2xl border bg-white p-5 sm:p-6 shadow-xs animate-gentle-in ${
          countdown.isExpired ? 'border-[#E5DDD0] opacity-85' : 'border-[#E05314]/45'
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-xs font-medium text-[#C5440C]">Explicit confirmation required</p>
            <h3 className="font-display text-lg font-semibold text-[#1F1A17] mt-0.5">
              {chatPreview.restaurantName}
            </h3>
          </div>
          {countdown.label && (
            <span
              className={`font-mono text-xs tabular-nums whitespace-nowrap ${
                countdown.isExpired || (countdown.remainingSeconds ?? 999) <= 30
                  ? 'text-[#C5440C] font-semibold'
                  : 'text-[#665B52]'
              }`}
            >
              {countdown.label}
            </span>
          )}
        </div>

        <ul className="mt-4 divide-y divide-[#E5DDD0]/70">
          {chatPreview.items.map((item) => (
            <li
              key={item.dishId}
              className="py-2 flex items-center justify-between gap-4 text-sm"
            >
              <span className="text-[#1F1A17]">
                <span className="font-mono text-xs text-[#665B52] mr-2 tabular-nums">
                  {item.quantity}x
                </span>
                {item.dishName}
              </span>
              <span className="font-mono text-sm text-[#1F1A17] tabular-nums shrink-0">
                {formatAmount(item.lineTotal)}
              </span>
            </li>
          ))}
        </ul>

        <div className="mt-4 pt-4 border-t border-[#E5DDD0] space-y-1.5 text-sm">
          <div className="flex justify-between text-[#665B52]">
            <span>Subtotal</span>
            <span className="font-mono tabular-nums">{formatAmount(chatPreview.subtotal)}</span>
          </div>
          <div className="flex justify-between text-[#665B52]">
            <span>Delivery fee</span>
            <span className="font-mono tabular-nums">{formatAmount(chatPreview.deliveryFee)}</span>
          </div>
          <div className="flex justify-between text-[#665B52]">
            <span>Taxes (5%)</span>
            <span className="font-mono tabular-nums">{formatAmount(chatPreview.taxes)}</span>
          </div>
          <div className="flex justify-between pt-2 border-t border-[#E5DDD0]/70 text-[#1F1A17] font-semibold">
            <span>Final payable amount</span>
            <span className="font-mono tabular-nums">{formatAmount(chatPreview.total)}</span>
          </div>
        </div>

        <div className="mt-4 space-y-1.5 text-xs text-[#665B52]">
          <div className="flex items-start gap-2">
            <Clock className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#8C8076]" aria-hidden="true" />
            <span>
              Estimated delivery{' '}
              <span className="font-mono text-[#1F1A17] tabular-nums">
                {chatPreview.etaMinutes} min
              </span>
            </span>
          </div>
          <div className="flex items-start gap-2">
            <MapPin className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#8C8076]" aria-hidden="true" />
            <span>
              {chatPreview.deliveryAddress
                ? `${chatPreview.deliveryAddress}, ${chatPreview.deliveryCity}`
                : `${chatPreview.deliveryCity} (no street address saved yet — city-center ETA estimate used)`}
            </span>
          </div>
        </div>

        {countdown.isExpired && (
          <div
            role="alert"
            className="mt-4 rounded-xl bg-[#FFF3ED] border border-[#F4C4AE] px-3.5 py-2.5 text-xs text-[#9C3409]"
          >
            This confirmation quote has expired and is disabled. Request a fresh order preview to
            continue safely.
          </div>
        )}

        {chatPreview.requiresHighValueAck && (
          <div className="mt-4 rounded-xl bg-[#FAF7F2] border border-[#E5DDD0] p-3.5 space-y-2.5 text-xs text-[#1F1A17]">
            <div className="flex items-start gap-2 leading-relaxed">
              <AlertTriangle className="w-4 h-4 text-[#C5440C] shrink-0 mt-0.5" aria-hidden="true" />
              <span>
                <span className="font-semibold text-[#C5440C]">
                  High-value order ({formatAmount(chatPreview.total)}):
                </span>{' '}
                Orders above {formatAmount(chatPreview.highValueThreshold)} require a separate
                explicit acknowledgement before you can place the order.
              </span>
            </div>
            {chatPreview.highValueAcknowledged ? (
              <div className="inline-flex items-center gap-1.5 text-xs font-medium text-[#2E6B4E]">
                <Check className="w-3.5 h-3.5" aria-hidden="true" />
                <span>High-value total acknowledged</span>
              </div>
            ) : (
              <button
                type="button"
                disabled={isSubmitting || countdown.isExpired}
                onClick={onAckHighValue}
                className="min-h-[40px] px-3.5 py-2 rounded-lg bg-white border border-[#E05314]/55 text-[#C5440C] hover:bg-[#FFF3ED] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E05314] disabled:opacity-50 text-xs font-medium transition-colors"
              >
                Acknowledge high-value total {formatAmount(chatPreview.total)}
              </button>
            )}
          </div>
        )}

        {errorMessage && (
          <div
            role="alert"
            className="mt-4 rounded-xl bg-[#FFF3ED] border border-[#F4C4AE] px-3.5 py-2.5 text-xs text-[#9C3409]"
          >
            {errorMessage}
          </div>
        )}

        <div className="mt-5 flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={!canConfirmChat}
            onClick={onConfirmChat}
            className="flex-1 min-w-[168px] min-h-[44px] px-4 py-2.5 rounded-xl bg-[#E05314] hover:bg-[#C5440C] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E05314] disabled:bg-[#E5DDD0] disabled:text-[#8C8076] disabled:cursor-not-allowed text-white text-sm font-medium transition-colors whitespace-nowrap"
          >
            {isSubmitting
              ? 'Placing order...'
              : countdown.isExpired
                ? 'Quote expired'
                : 'Confirm Order'}
          </button>
          {onEditCart && (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onEditCart}
              className="min-h-[44px] px-4 py-2.5 rounded-xl border border-[#E5DDD0] hover:bg-[#FAF7F2] text-[#1F1A17] text-sm font-medium disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              Edit Cart
            </button>
          )}
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onCancel}
            className="min-h-[44px] px-4 py-2.5 rounded-xl border border-[#E5DDD0] hover:bg-[#FAF7F2] text-[#665B52] text-sm font-medium disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            Cancel
          </button>
        </div>
      </section>
    );
  }

  if (!quote) {
    return (
      <div className="rounded-2xl border border-[#E5DDD0] bg-white p-5 sm:p-6">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h3 className="font-display text-base font-semibold text-[#1F1A17]">
              Order confirmation step
            </h3>
            <p className="text-sm text-[#665B52] mt-1 leading-relaxed max-w-xl">
              Before any order is placed, the server calculates the final total, enforces your
              diet, allergen, and budget rules, and holds a single-use quote for 5 minutes.
            </p>
          </div>
          <ShieldCheck className="w-5 h-5 text-[#E05314] shrink-0 mt-0.5" aria-hidden="true" />
        </div>
        <div className="mt-4 pt-4 border-t border-[#E5DDD0]/80 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#8C8076]">
          <span>No pending quote</span>
          <span aria-hidden="true">·</span>
          <span>5-minute quote expiry</span>
          <span aria-hidden="true">·</span>
          <span>Separate approval above ₹2,000</span>
        </div>
      </div>
    );
  }

  const requiresAck = quote.requiresHighValueAck;
  const canSubmit = !isSubmitting && !countdown.isExpired && (!requiresAck || highValueChecked);

  return (
    <section
      aria-label="Order confirmation"
      className={`rounded-2xl border bg-white p-5 sm:p-6 shadow-xs animate-gentle-in ${
        countdown.isExpired ? 'border-[#E5DDD0] opacity-85' : 'border-[#E05314]/45'
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-medium text-[#C5440C]">Review quote before placing</p>
          <h3 className="font-display text-lg font-semibold text-[#1F1A17] mt-0.5">
            {quote.restaurant.name}
          </h3>
        </div>
        {countdown.label && (
          <span
            className={`font-mono text-xs tabular-nums whitespace-nowrap ${
              countdown.isExpired || (countdown.remainingSeconds ?? 999) <= 30
                ? 'text-[#C5440C] font-semibold'
                : 'text-[#665B52]'
            }`}
          >
            {countdown.label}
          </span>
        )}
      </div>

      <ul className="mt-4 divide-y divide-[#E5DDD0]/70">
        {quote.items.map((item) => (
          <li
            key={item.dishId}
            className="py-2 flex items-center justify-between gap-4 text-sm"
          >
            <span className="text-[#1F1A17]">
              <span className="font-mono text-xs text-[#665B52] mr-2 tabular-nums">
                {item.quantity}x
              </span>
              {item.dishName}
            </span>
            <span className="font-mono text-sm text-[#1F1A17] tabular-nums shrink-0">
              {formatAmount(item.lineTotal)}
            </span>
          </li>
        ))}
      </ul>

      <div className="mt-4 pt-4 border-t border-[#E5DDD0] space-y-1.5 text-sm">
        <div className="flex justify-between text-[#665B52]">
          <span>Subtotal</span>
          <span className="font-mono tabular-nums">{formatAmount(quote.pricing.subtotal)}</span>
        </div>
        <div className="flex justify-between text-[#665B52]">
          <span>Delivery fee</span>
          <span className="font-mono tabular-nums">{formatAmount(quote.pricing.deliveryFee)}</span>
        </div>
        <div className="flex justify-between text-[#665B52]">
          <span>Taxes (5%)</span>
          <span className="font-mono tabular-nums">{formatAmount(quote.pricing.taxes)}</span>
        </div>
        <div className="flex justify-between pt-2 border-t border-[#E5DDD0]/70 text-[#1F1A17] font-semibold">
          <span>Final payable amount</span>
          <span className="font-mono tabular-nums">{formatAmount(quote.pricing.total)}</span>
        </div>
      </div>

      <div className="mt-4 space-y-1.5 text-xs text-[#665B52]">
        <div className="flex items-start gap-2">
          <Clock className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#8C8076]" aria-hidden="true" />
          <span>
            Estimated delivery{' '}
            <span className="font-mono text-[#1F1A17] tabular-nums">
              {quote.eta.totalEtaMinutes} min
            </span>{' '}
            (prep {quote.eta.prepTimeMinutes}m + travel {quote.eta.travelTimeMinutes}m ·{' '}
            {quote.eta.distanceKm.toFixed(2)} km
            {quote.eta.coordinateSource === 'city_centroid_fallback' ? ' from city center' : ''})
          </span>
        </div>
        <div className="flex items-start gap-2">
          <MapPin className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#8C8076]" aria-hidden="true" />
          <span>
            {quote.delivery.address
              ? `${quote.delivery.address}, ${quote.delivery.city}`
              : `${quote.delivery.city} (no street address saved yet — city-center ETA estimate used)`}
          </span>
        </div>
      </div>

      {countdown.isExpired && (
        <div
          role="alert"
          className="mt-4 rounded-xl bg-[#FFF3ED] border border-[#F4C4AE] px-3.5 py-2.5 text-xs text-[#9C3409]"
        >
          This quote has expired. Generate a fresh preview from your cart before confirming.
        </div>
      )}

      {requiresAck && (
        <label className="mt-4 flex items-start gap-2.5 rounded-xl bg-[#FAF7F2] border border-[#E5DDD0] p-3 text-xs text-[#1F1A17] cursor-pointer">
          <input
            type="checkbox"
            disabled={countdown.isExpired || isSubmitting}
            checked={highValueChecked}
            onChange={(e) => setHighValueChecked(e.target.checked)}
            className="mt-0.5 accent-[#E05314]"
          />
          <span className="leading-relaxed">
            <span className="inline-flex items-center gap-1 font-semibold text-[#C5440C]">
              <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
              High-value order acknowledgement:
            </span>{' '}
            This order exceeds {formatAmount(quote.highValueThreshold)}. I explicitly confirm
            placing an order for {formatAmount(quote.pricing.total)}.
          </span>
        </label>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="mt-4 rounded-xl bg-[#FFF3ED] border border-[#F4C4AE] px-3.5 py-2.5 text-xs text-[#9C3409]"
        >
          {errorMessage}
        </div>
      )}

      <div className="mt-5 flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          disabled={!canSubmit}
          onClick={() =>
            onConfirm?.({
              confirmationId: quote.confirmationId,
              ...(requiresAck && quote.highValueAckToken
                ? { highValueAckToken: quote.highValueAckToken }
                : {}),
            })
          }
          className="flex-1 min-w-[168px] min-h-[44px] px-4 py-2.5 rounded-xl bg-[#E05314] hover:bg-[#C5440C] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E05314] disabled:bg-[#E5DDD0] disabled:text-[#8C8076] disabled:cursor-not-allowed text-white text-sm font-medium transition-colors whitespace-nowrap"
        >
          {isSubmitting
            ? 'Placing order...'
            : countdown.isExpired
              ? 'Quote expired'
              : 'Confirm Order'}
        </button>
        <button
          type="button"
          disabled={isSubmitting}
          onClick={onCancel}
          className="min-h-[44px] px-4 py-2.5 rounded-xl border border-[#E5DDD0] hover:bg-[#FAF7F2] text-[#1F1A17] text-sm font-medium transition-colors whitespace-nowrap"
        >
          Cancel
        </button>
      </div>
    </section>
  );
}
