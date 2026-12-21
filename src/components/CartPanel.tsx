import {
  ShoppingBag,
  X,
  ArrowRight,
  Minus,
  Plus,
  Trash2,
  Clock,
  AlertTriangle,
  ShieldAlert,
} from 'lucide-react';
import type {
  AuthenticatedUser,
  CartDto,
  RestaurantSwitchPrompt,
} from '../shared/types.ts';

interface CartPanelProps {
  user: AuthenticatedUser | null;
  cart: CartDto | null;
  budgetLimit: number | null;
  isBusy: boolean;
  isOpenMobile: boolean;
  switchPrompt: RestaurantSwitchPrompt | null;
  errorMessage: string | null;
  onCloseMobile: () => void;
  onOpenAuth: () => void;
  onOpenBrowse: () => void;
  onUpdateQuantity: (cartItemId: string, nextQuantity: number) => void;
  onRemoveItem: (cartItemId: string) => void;
  onClearCart: () => void;
  onPreviewOrder: () => void;
  onConfirmSwitchRestaurant: () => void;
  onCancelSwitchRestaurant: () => void;
}

function formatAmount(amount: number): string {
  return `₹${amount.toLocaleString('en-IN')}`;
}

export function CartPanel({
  user,
  cart,
  budgetLimit,
  isBusy,
  isOpenMobile,
  switchPrompt,
  errorMessage,
  onCloseMobile,
  onOpenAuth,
  onOpenBrowse,
  onUpdateQuantity,
  onRemoveItem,
  onClearCart,
  onPreviewOrder,
  onConfirmSwitchRestaurant,
  onCancelSwitchRestaurant,
}: CartPanelProps) {
  const items = cart?.items ?? [];
  const hasItems = items.length > 0;
  const totalUnits = cart?.totalUnits ?? 0;
  const payableTotal = cart?.pricing.total ?? 0;
  const effectiveBudget = cart?.safety.budgetLimit ?? budgetLimit;
  const remainingBudget =
    typeof effectiveBudget === 'number' && effectiveBudget > 0
      ? effectiveBudget - payableTotal
      : null;
  const violations = cart?.safety.violations ?? [];

  const panelBody = (
    <aside
      aria-label="Live cart"
      className="flex flex-col h-full w-full max-w-[336px] xl:w-[324px] bg-white border-l border-[#E5DDD0] px-5 py-5"
    >
      <div className="flex items-center justify-between gap-3 pb-4 border-b border-[#E5DDD0]">
        <div className="flex items-center gap-2.5 min-w-0">
          <ShoppingBag className="w-4 h-4 text-[#E05314] shrink-0" aria-hidden="true" />
          <h2 className="font-display text-base font-semibold text-[#1F1A17] whitespace-nowrap">
            Live cart
          </h2>
          <span className="font-mono text-xs text-[#665B52] tabular-nums">
            {totalUnits} {totalUnits === 1 ? 'item' : 'items'}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {hasItems && (
            <button
              type="button"
              disabled={isBusy}
              onClick={onClearCart}
              className="text-xs text-[#8C8076] hover:text-[#C5440C] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E05314] transition-colors disabled:opacity-50"
            >
              Clear
            </button>
          )}
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close cart panel"
            className="xl:hidden p-2 rounded-lg text-[#665B52] hover:bg-[#FAF7F2] transition-colors"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto py-4 space-y-4">
        {switchPrompt && (
          <div
            role="alert"
            className="rounded-xl bg-[#FFF3ED] border border-[#F4C4AE] p-3.5 text-xs text-[#1F1A17] space-y-2.5"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-[#C5440C] shrink-0 mt-0.5" aria-hidden="true" />
              <p className="leading-relaxed">
                Your cart has {switchPrompt.existingItemCount} item(s) from{' '}
                <strong>{switchPrompt.currentRestaurantName}</strong>. Replace cart to add{' '}
                <strong>{switchPrompt.dishName}</strong> from{' '}
                <strong>{switchPrompt.requestedRestaurantName}</strong>?
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={isBusy}
                onClick={onConfirmSwitchRestaurant}
                className="flex-1 px-3 py-2 rounded-lg bg-[#E05314] hover:bg-[#C5440C] text-white font-medium transition-colors"
              >
                Replace cart
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={onCancelSwitchRestaurant}
                className="px-3 py-2 rounded-lg bg-white border border-[#E5DDD0] text-[#1F1A17] font-medium hover:bg-[#FAF7F2] transition-colors"
              >
                Keep
              </button>
            </div>
          </div>
        )}

        {errorMessage && (
          <div
            role="alert"
            className="rounded-xl bg-[#FFF3ED] border border-[#F4C4AE] px-3.5 py-2.5 text-xs text-[#9C3409] flex items-start gap-2 leading-relaxed"
          >
            <ShieldAlert className="w-4 h-4 text-[#C5440C] shrink-0 mt-0.5" aria-hidden="true" />
            <span>{errorMessage}</span>
          </div>
        )}

        {violations.length > 0 && (
          <div
            role="alert"
            className="rounded-xl bg-[#FFF3ED] border border-[#F4C4AE] px-3.5 py-2.5 text-xs text-[#9C3409] space-y-1"
          >
            <p className="font-semibold text-[#C5440C]">Safety check needs attention</p>
            {violations.map((v, i) => (
              <p key={`${v.code}-${i}`} className="leading-relaxed">
                {v.message}
              </p>
            ))}
          </div>
        )}

        {!hasItems ? (
          <div className="h-full min-h-[220px] flex flex-col items-center justify-center text-center px-3">
            <div className="w-12 h-12 rounded-2xl bg-[#FAF7F2] border border-[#E5DDD0] flex items-center justify-center mb-4">
              <ShoppingBag className="w-5 h-5 text-[#8C8076]" aria-hidden="true" />
            </div>
            <p className="font-display text-base font-semibold text-[#1F1A17]">
              Your cart is empty
            </p>
            <p className="text-xs text-[#665B52] mt-1.5 leading-relaxed">
              Every item added is checked server-side against your diet, allergen exclusions,
              restaurant hours, and budget cap.
            </p>
            <button
              type="button"
              onClick={() => {
                onCloseMobile();
                if (user) onOpenBrowse();
                else onOpenAuth();
              }}
              className="mt-5 inline-flex items-center gap-1.5 text-xs font-medium text-[#C5440C] hover:text-[#E05314] transition-colors whitespace-nowrap"
            >
              <span>{user ? 'Browse restaurants' : 'Sign in to sync your cart'}</span>
              <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {cart?.restaurant && (
              <div className="pb-2.5 border-b border-[#E5DDD0]/70">
                <p className="text-xs text-[#665B52]">
                  From <span className="font-semibold text-[#1F1A17]">{cart.restaurant.name}</span>
                </p>
                {cart.eta && (
                  <p className="inline-flex items-center gap-1 text-[11px] text-[#8C8076] mt-1">
                    <Clock className="w-3 h-3 shrink-0" aria-hidden="true" />
                    <span className="font-mono text-[#1F1A17] tabular-nums">
                      {cart.eta.totalEtaMinutes} min
                    </span>{' '}
                    est. ({cart.eta.prepTimeMinutes}m prep + {cart.eta.travelTimeMinutes}m travel)
                  </p>
                )}
              </div>
            )}

            <ul className="divide-y divide-[#E5DDD0]/70">
              {items.map((item) => (
                <li key={item.id} className="py-3 space-y-2">
                  <div className="flex items-start justify-between gap-2 text-sm">
                    <div className="min-w-0">
                      <p className="font-medium text-[#1F1A17] leading-snug">{item.dishName}</p>
                      <p className="text-[11px] text-[#665B52] mt-0.5">
                        {item.dietaryType}
                        {item.jainCompatible ? ' · Jain' : ''} · {formatAmount(item.unitPrice)}
                      </p>
                    </div>
                    <span className="font-mono text-sm text-[#1F1A17] tabular-nums shrink-0">
                      {formatAmount(item.lineTotal)}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <div className="inline-flex items-center rounded-lg border border-[#E5DDD0] bg-[#FAF7F2]">
                      <button
                        type="button"
                        disabled={isBusy}
                        aria-label={`Decrease quantity of ${item.dishName}`}
                        onClick={() => onUpdateQuantity(item.id, item.quantity - 1)}
                        className="w-8 h-8 flex items-center justify-center text-[#1F1A17] hover:bg-[#E5DDD0]/50 disabled:opacity-40 rounded-l-lg transition-colors"
                      >
                        <Minus className="w-3 h-3" aria-hidden="true" />
                      </button>
                      <span className="px-2.5 font-mono text-xs text-[#1F1A17] tabular-nums">
                        {item.quantity}
                      </span>
                      <button
                        type="button"
                        disabled={isBusy || item.quantity >= 20}
                        aria-label={`Increase quantity of ${item.dishName}`}
                        onClick={() => onUpdateQuantity(item.id, item.quantity + 1)}
                        className="w-8 h-8 flex items-center justify-center text-[#1F1A17] hover:bg-[#E5DDD0]/50 disabled:opacity-40 rounded-r-lg transition-colors"
                      >
                        <Plus className="w-3 h-3" aria-hidden="true" />
                      </button>
                    </div>
                    <button
                      type="button"
                      disabled={isBusy}
                      aria-label={`Remove ${item.dishName}`}
                      onClick={() => onRemoveItem(item.id)}
                      className="p-2 text-[#8C8076] hover:text-[#C5440C] disabled:opacity-40 rounded-lg transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      <div className="pt-4 border-t border-[#E5DDD0] space-y-2">
        <div className="flex justify-between text-xs text-[#665B52]">
          <span>Subtotal</span>
          <span className="font-mono tabular-nums">
            {formatAmount(cart?.pricing.subtotal ?? 0)}
          </span>
        </div>
        <div className="flex justify-between text-xs text-[#665B52]">
          <span>Delivery fee</span>
          <span className="font-mono tabular-nums">
            {formatAmount(cart?.pricing.deliveryFee ?? 0)}
          </span>
        </div>
        <div className="flex justify-between text-xs text-[#665B52]">
          <span>Taxes (5%)</span>
          <span className="font-mono tabular-nums">{formatAmount(cart?.pricing.taxes ?? 0)}</span>
        </div>
        <div className="flex justify-between pt-2 border-t border-[#E5DDD0]/80 text-sm font-semibold text-[#1F1A17]">
          <span>Total to pay</span>
          <span className="font-mono tabular-nums">{formatAmount(payableTotal)}</span>
        </div>
        {remainingBudget !== null && user && (
          <div className="flex justify-between text-xs pt-0.5">
            <span className="text-[#665B52]">Remaining budget</span>
            <span
              className={`font-mono font-medium tabular-nums ${
                remainingBudget < 0 ? 'text-[#C5440C]' : 'text-[#2E6B4E]'
              }`}
            >
              {remainingBudget < 0
                ? `Over by ${formatAmount(Math.abs(remainingBudget))}`
                : formatAmount(remainingBudget)}
            </span>
          </div>
        )}
        <button
          type="button"
          disabled={!hasItems || isBusy || violations.length > 0}
          onClick={() => {
            onCloseMobile();
            onPreviewOrder();
          }}
          className="mt-3 w-full min-h-[44px] px-4 py-2.5 rounded-xl bg-[#1F1A17] hover:bg-[#332B26] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E05314] text-white text-sm font-medium disabled:bg-[#E5DDD0] disabled:text-[#8C8076] disabled:cursor-not-allowed transition-colors whitespace-nowrap"
        >
          {isBusy ? 'Updating cart...' : 'Preview order'}
        </button>
      </div>
    </aside>
  );

  return (
    <>
      <div className="hidden xl:block h-full shrink-0">{panelBody}</div>

      {isOpenMobile && (
        <div className="fixed inset-0 z-50 xl:hidden flex justify-end">
          <div
            className="fixed inset-0 bg-[#1F1A17]/35 backdrop-blur-[1px]"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <div className="relative z-10 h-full w-full max-w-[336px] animate-gentle-in">
            {panelBody}
          </div>
        </div>
      )}
    </>
  );
}
