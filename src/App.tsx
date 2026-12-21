import { useEffect, useRef, useState } from 'react';
import { Menu, ShoppingBag } from 'lucide-react';
import { Sidebar } from './components/Sidebar.tsx';
import { ChatWorkspace } from './components/ChatWorkspace.tsx';
import { BrowseView } from './components/BrowseView.tsx';
import { GroupOrderView } from './components/GroupOrderView.tsx';
import { CartPanel } from './components/CartPanel.tsx';
import { OrdersView } from './components/OrdersView.tsx';
import { ProfileSettingsView } from './components/ProfileSettingsView.tsx';
import { AuthView } from './components/AuthView.tsx';
import { BrandMark } from './components/BrandMark.tsx';
import {
  addCartItemApi,
  cancelOrderApi,
  clearCartApi,
  deleteChatSession,
  fetchCart,
  fetchChatSession,
  fetchChatSessions,
  fetchHealth,
  fetchOrderApi,
  fetchOrders,
  fetchPersonalizedRecommendations,
  fetchTimeOfDayRecommendations,
  fetchWeatherRecommendations,
  logoutRequest,
  placeOrderApi,
  previewOrderApi,
  removeCartItemApi,
  setAccessToken,
  streamChatTurn,
  streamOrderStatus,
  updateCartItemApi,
} from './lib/api.ts';
import {
  loadPersonalizationEnabled,
  savePersonalizationEnabled,
} from './lib/preferences.ts';
import type {
  ActiveView,
  AuthenticatedUser,
  AuthSessionPayload,
  CartDto,
  ChatActionType,
  ChatSessionSummary,
  ChatTurn,
  ClientSafeAgentState,
  HealthReadiness,
  MenuDishDto,
  OrderDto,
  OrderPreviewDto,
  OrderStatusEvent,
  PersonalizedRecommendationsResponse,
  RecommendationDishCard,
  RestaurantSwitchPrompt,
  TimeOfDayRecommendationsResponse,
  ToolCallTraceEntry,
  UserProfileView,
  WeatherRecommendationsResponse,
} from './shared/types.ts';

function formatNow(): string {
  return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatIsoTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return formatNow();
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export default function App() {
  const [activeView, setActiveView] = useState<ActiveView>('chat');
  const [sidebarOpenMobile, setSidebarOpenMobile] = useState(false);
  const [cartOpenMobile, setCartOpenMobile] = useState(false);
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [toolTrace, setToolTrace] = useState<ToolCallTraceEntry[]>([]);
  const [health, setHealth] = useState<HealthReadiness | null>(null);
  const [isSending, setIsSending] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  // Persisted chat session state (PostgreSQL-backed; JWT stays strictly in JS memory)
  const [chatSessions, setChatSessions] = useState<ChatSessionSummary[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [agentState, setAgentState] = useState<ClientSafeAgentState | null>(null);
  const chatAbortRef = useRef<AbortController | null>(null);
  const inFlightTurnRef = useRef(false);

  // Authenticated state held strictly in memory
  const [user, setUser] = useState<AuthenticatedUser | null>(null);
  const [profile, setProfile] = useState<UserProfileView | null>(null);
  const [needsOnboarding, setNeedsOnboarding] = useState(false);

  // Commerce state synced directly with PostgreSQL APIs
  const [cart, setCart] = useState<CartDto | null>(null);
  const [orders, setOrders] = useState<OrderDto[]>([]);
  const [pendingPreview, setPendingPreview] = useState<OrderPreviewDto | null>(null);
  const [switchPrompt, setSwitchPrompt] = useState<RestaurantSwitchPrompt | null>(null);
  const [cartBusy, setCartBusy] = useState(false);
  const [addingDishId, setAddingDishId] = useState<string | null>(null);
  const [placingOrder, setPlacingOrder] = useState(false);
  const [cancellingOrderId, setCancellingOrderId] = useState<string | null>(null);
  const cancellingOrderRef = useRef<string | null>(null);
  const [cartError, setCartError] = useState<string | null>(null);
  const [orderError, setOrderError] = useState<string | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);

  // Bonus features: time-of-day picks, weather-aware picks & per-user past-order preference memory
  const [timeOfDay, setTimeOfDay] = useState<TimeOfDayRecommendationsResponse | null>(null);
  const [weatherRecommendations, setWeatherRecommendations] =
    useState<WeatherRecommendationsResponse | null>(null);
  const [personalized, setPersonalized] = useState<PersonalizedRecommendationsResponse | null>(null);
  const [personalizationEnabled, setPersonalizationEnabled] = useState(true);
  const [pendingInviteToken, setPendingInviteToken] = useState<string | null>(null);

  // Detect ?groupInvite=<token> cleanly on load and clean the URL bar
  useEffect(() => {
    try {
      const url = new URL(window.location.href);
      const invite = url.searchParams.get('groupInvite')?.trim();
      if (invite) {
        setPendingInviteToken(invite);
        setActiveView('groups');
        url.searchParams.delete('groupInvite');
        window.history.replaceState({}, '', url.pathname + url.search + url.hash);
      }
    } catch {
      // Ignore malformed URL
    }
  }, []);

  useEffect(() => {
    let active = true;
    fetchHealth().then((result) => {
      if (active && result.ok && result.data) {
        setHealth(result.data);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const syncRecommendations = async (
    currentUser: AuthenticatedUser | null,
    enabled: boolean,
    city?: string,
  ) => {
    const todPromise = fetchTimeOfDayRecommendations({ city });
    const wxPromise = fetchWeatherRecommendations({ city });
    const persPromise = currentUser ? fetchPersonalizedRecommendations(enabled) : Promise.resolve(null);
    const [todRes, wxRes, persRes] = await Promise.all([todPromise, wxPromise, persPromise]);
    if (todRes.ok && todRes.data) {
      setTimeOfDay(todRes.data);
    }
    if (wxRes.ok && wxRes.data) {
      setWeatherRecommendations(wxRes.data);
    }
    if (persRes && persRes.ok && persRes.data) {
      setPersonalized(persRes.data);
    } else if (!currentUser) {
      setPersonalized(null);
    }
  };

  useEffect(() => {
    void syncRecommendations(user, personalizationEnabled, profile?.city);
  }, [
    user?.id,
    profile?.city,
    profile?.dietaryPreference,
    profile?.defaultBudget,
    profile?.allergens.join(','),
    personalizationEnabled,
    orders.filter((o) => o.status === 'DELIVERED').length,
  ]);

  const syncCommerceData = async () => {
    const [cartRes, ordersRes] = await Promise.all([fetchCart(), fetchOrders()]);
    if (cartRes.ok && cartRes.data) {
      setCart(cartRes.data.cart);
    }
    if (ordersRes.ok && ordersRes.data) {
      setOrders(ordersRes.data.orders);
    }
  };

  const syncChatSessions = async () => {
    const sessionsRes = await fetchChatSessions();
    if (sessionsRes.ok && sessionsRes.data) {
      setChatSessions(sessionsRes.data.sessions);
    }
  };

  const handleAuthenticated = (session: AuthSessionPayload) => {
    setUser(session.user);
    setProfile(session.profile);
    setNeedsOnboarding(session.needsOnboarding);
    setPersonalizationEnabled(loadPersonalizationEnabled(session.user.id));
    setCartError(null);
    setOrderError(null);
    setCancelError(null);
    setChatError(null);
    setPendingPreview(null);
    setSwitchPrompt(null);
    void syncCommerceData();
    void syncChatSessions();
    if (pendingInviteToken) {
      setActiveView('groups');
    } else {
      setActiveView(session.needsOnboarding ? 'profile' : 'chat');
    }
  };

  const handleLogout = async () => {
    chatAbortRef.current?.abort();
    await logoutRequest();
    setAccessToken(null);
    setUser(null);
    setProfile(null);
    setNeedsOnboarding(false);
    setCart(null);
    setOrders([]);
    setPendingPreview(null);
    setSwitchPrompt(null);
    setCartError(null);
    setOrderError(null);
    setCancelError(null);
    setChatError(null);
    setChatSessions([]);
    setActiveSessionId(null);
    setAgentState(null);
    setTurns([]);
    setToolTrace([]);
    setPersonalized(null);
    setPersonalizationEnabled(true);
    setActiveView('chat');
  };

  const handleTogglePersonalization = (enabled: boolean) => {
    setPersonalizationEnabled(enabled);
    if (user) {
      savePersonalizationEnabled(user.id, enabled);
    }
  };

  const handleProfileSaved = (updatedProfile: UserProfileView) => {
    setProfile(updatedProfile);
    setPendingPreview(null);
    setUser((prev) => (prev ? { ...prev, fullName: updatedProfile.fullName } : prev));
    if (updatedProfile.address) {
      setNeedsOnboarding(false);
    }
    void syncCommerceData();
  };

  const handleNewChat = () => {
    chatAbortRef.current?.abort();
    setIsSending(false);
    setChatError(null);
    setActiveSessionId(null);
    setAgentState(null);
    setTurns([]);
    setToolTrace([]);
    setActiveView('chat');
  };

  const handleSelectSession = async (sessionId: string) => {
    chatAbortRef.current?.abort();
    setIsSending(false);
    setChatError(null);
    const result = await fetchChatSession(sessionId);
    if (!result.ok || !result.data) {
      setChatError(result.error?.message ?? 'Could not load that conversation.');
      return;
    }

    const detail = result.data.session;
    setActiveSessionId(detail.id);
    setAgentState(detail.agentState);
    const restoredTurns: ChatTurn[] = detail.messages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => ({
        id: m.id,
        role: m.role === 'user' ? 'user' : 'assistant',
        content: m.content,
        timestamp: formatIsoTime(m.createdAt),
        toolCalls: m.toolCalls,
      }));
    const restoredTrace = detail.messages.flatMap((m) => m.toolCalls ?? []);
    setTurns(restoredTurns);
    setToolTrace(restoredTrace);
    setActiveView('chat');
    void syncCommerceData();
  };

  const handleDeleteSession = async (sessionId: string) => {
    const result = await deleteChatSession(sessionId);
    if (!result.ok) {
      setChatError(result.error?.message ?? 'Could not delete conversation.');
      return;
    }
    setChatSessions((prev) => prev.filter((s) => s.id !== sessionId));
    if (activeSessionId === sessionId) {
      handleNewChat();
    }
  };

  const runStreamingTurn = async (payload: { prompt?: string; action?: ChatActionType }) => {
    if (!user) {
      setActiveView('auth');
      return;
    }
    if (inFlightTurnRef.current) {
      return;
    }
    inFlightTurnRef.current = true;

    chatAbortRef.current?.abort();
    const controller = new AbortController();
    chatAbortRef.current = controller;

    setChatError(null);
    setIsSending(true);

    if (payload.prompt) {
      const userTurn: ChatTurn = {
        id: `user-${Date.now()}`,
        role: 'user',
        content: payload.prompt,
        timestamp: formatNow(),
      };
      setTurns((prev) => [...prev, userTurn]);
    }

    const assistantTurnId = `assistant-${Date.now()}`;
    setTurns((prev) => [
      ...prev,
      {
        id: assistantTurnId,
        role: 'assistant',
        content: '',
        timestamp: formatNow(),
        streaming: true,
      },
    ]);

    const result = await streamChatTurn(
      {
        ...(activeSessionId ? { sessionId: activeSessionId } : {}),
        ...(payload.prompt ? { prompt: payload.prompt } : {}),
        ...(payload.action ? { action: payload.action } : {}),
        personalizationEnabled,
      },
      (event) => {
        switch (event.type) {
          case 'session':
            setActiveSessionId(event.sessionId);
            setAgentState(event.state);
            break;
          case 'state':
            setAgentState(event.state);
            break;
          case 'text_delta':
            setTurns((prev) =>
              prev.map((t) =>
                t.id === assistantTurnId ? { ...t, content: t.content + event.text } : t,
              ),
            );
            break;
          case 'tool_start':
            setToolTrace((prev) => [
              ...prev,
              {
                id: event.id,
                toolName: event.toolName,
                state: 'running',
                summary: event.argsSummary,
                timestamp: formatIsoTime(event.timestamp),
              },
            ]);
            break;
          case 'tool_end':
            setToolTrace((prev) =>
              prev.map((entry) =>
                entry.id === event.id
                  ? {
                      ...entry,
                      state: event.state,
                      summary: event.summary,
                      durationMs: event.durationMs,
                      timestamp: formatIsoTime(event.timestamp),
                    }
                  : entry,
              ),
            );
            break;
          case 'cart_update':
            setCart(event.cart);
            break;
          case 'recommendations':
            setTurns((prev) =>
              prev.map((t) => {
                if (t.id !== assistantTurnId) return t;
                const existing = t.recommendations ?? [];
                const seen = new Set(existing.map((item) => item.dishId));
                const next = [...existing];
                for (const item of event.items) {
                  if (!seen.has(item.dishId)) {
                    seen.add(item.dishId);
                    next.push(item);
                  }
                }
                return { ...t, recommendations: next };
              }),
            );
            break;
          case 'order_placed':
            setOrders((prev) => [
              event.order,
              ...prev.filter((o) => o.id !== event.order.id),
            ]);
            void syncCommerceData();
            break;
          case 'order_updated':
            setOrders((prev) => {
              const exists = prev.some((o) => o.id === event.order.id);
              if (!exists) return [event.order, ...prev];
              return prev.map((o) => (o.id === event.order.id ? event.order : o));
            });
            setCancelError(null);
            break;
          case 'done':
            setActiveSessionId(event.sessionId);
            setAgentState(event.state);
            setTurns((prev) =>
              prev.map((t) =>
                t.id === assistantTurnId
                  ? { ...t, content: event.reply, streaming: false }
                  : t,
              ),
            );
            break;
          case 'error':
            setChatError(event.message);
            setTurns((prev) =>
              prev.map((t) =>
                t.id === assistantTurnId
                  ? {
                      ...t,
                      role: t.content ? 'assistant' : 'notice',
                      content: t.content || event.message,
                      errorCode: event.code,
                      streaming: false,
                    }
                  : t,
              ),
            );
            break;
        }
      },
      controller.signal,
    );

    if (chatAbortRef.current === controller) {
      chatAbortRef.current = null;
      setIsSending(false);
    }
    inFlightTurnRef.current = false;

    setTurns((prev) =>
      prev.map((t) => (t.id === assistantTurnId ? { ...t, streaming: false } : t)),
    );

    if (!result.ok) {
      if (result.errorCode === 'CANCELLED') {
        setTurns((prev) =>
          prev.map((t) =>
            t.id === assistantTurnId && !t.content
              ? { ...t, role: 'notice', content: 'Response stopped.', errorCode: 'CANCELLED' }
              : t,
          ),
        );
      } else {
        const friendlyMsg =
          result.errorCode === 'UNAUTHORIZED'
            ? 'Your session expired. Please sign in again to continue.'
            : result.errorCode === 'RATE_LIMITED'
              ? 'Genie is temporarily rate-limited. Please wait a moment and try again.'
              : result.errorMessage ?? 'Could not complete chat turn.';
        setChatError(friendlyMsg);
        setTurns((prev) =>
          prev.map((t) =>
            t.id === assistantTurnId && !t.content
              ? {
                  ...t,
                  role: 'notice',
                  content: friendlyMsg,
                  errorCode: result.errorCode ?? 'REQUEST_FAILED',
                }
              : t,
          ),
        );
      }
    }

    void syncChatSessions();
  };

  const handleSendPrompt = async (prompt: string) => {
    await runStreamingTurn({ prompt });
  };

  const handleChatAction = async (action: ChatActionType) => {
    await runStreamingTurn({ action });
  };

  const handleStopStream = () => {
    chatAbortRef.current?.abort();
    inFlightTurnRef.current = false;
    setIsSending(false);
  };

  const handleAddDish = async (
    dish: MenuDishDto,
    restaurantName: string,
    confirmReplaceRestaurant = false,
  ) => {
    setCartError(null);
    setAddingDishId(dish.id);
    setCartBusy(true);
    const result = await addCartItemApi({
      dishId: dish.id,
      quantity: 1,
      confirmReplaceRestaurant,
    });
    setAddingDishId(null);
    setCartBusy(false);

    if (result.ok && result.data) {
      setCart(result.data.cart);
      setPendingPreview(null);
      setSwitchPrompt(null);
      return;
    }

    if (result.status === 409 && result.error?.code === 'RESTAURANT_SWITCH_REQUIRED') {
      const details = result.error.details as
        | {
            currentRestaurantName?: string;
            requestedRestaurantName?: string;
            existingItemCount?: number;
          }
        | undefined;
      setSwitchPrompt({
        dishId: dish.id,
        dishName: dish.name,
        currentRestaurantName:
          details?.currentRestaurantName ?? cart?.restaurant?.name ?? 'current restaurant',
        requestedRestaurantName: details?.requestedRestaurantName ?? restaurantName,
        existingItemCount: details?.existingItemCount ?? cart?.items.length ?? 0,
      });
      setCartOpenMobile(true);
      return;
    }

    setCartError(
      result.status === 401
        ? 'Your session expired. Please sign in again to modify your cart.'
        : result.error?.message ?? 'Could not add dish to cart.',
    );
  };

  const handleAddRecommendation = async (rec: RecommendationDishCard) => {
    if (!user) {
      setActiveView('auth');
      return;
    }
    setCartError(null);
    setAddingDishId(rec.dishId);
    setCartBusy(true);
    const result = await addCartItemApi({
      dishId: rec.dishId,
      quantity: 1,
    });
    setAddingDishId(null);
    setCartBusy(false);

    if (result.ok && result.data) {
      setCart(result.data.cart);
      setPendingPreview(null);
      setSwitchPrompt(null);
      return;
    }

    if (result.status === 409 && result.error?.code === 'RESTAURANT_SWITCH_REQUIRED') {
      const details = result.error.details as
        | {
            currentRestaurantName?: string;
            requestedRestaurantName?: string;
            existingItemCount?: number;
          }
        | undefined;
      setSwitchPrompt({
        dishId: rec.dishId,
        dishName: rec.dishName,
        currentRestaurantName:
          details?.currentRestaurantName ?? cart?.restaurant?.name ?? 'current restaurant',
        requestedRestaurantName: details?.requestedRestaurantName ?? rec.restaurantName,
        existingItemCount: details?.existingItemCount ?? cart?.items.length ?? 0,
      });
      setCartOpenMobile(true);
      return;
    }

    const msg =
      result.status === 401
        ? 'Your session expired. Please sign in again.'
        : result.error?.message ?? 'Could not add dish to cart.';
    setCartError(msg);
    setCartOpenMobile(true);
  };

  const handleConfirmSwitchRestaurant = async () => {
    if (!switchPrompt) return;
    setCartBusy(true);
    setCartError(null);
    const result = await addCartItemApi({
      dishId: switchPrompt.dishId,
      quantity: 1,
      confirmReplaceRestaurant: true,
    });
    setCartBusy(false);

    if (result.ok && result.data) {
      setCart(result.data.cart);
      setPendingPreview(null);
      setSwitchPrompt(null);
    } else {
      setCartError(result.error?.message ?? 'Could not switch restaurant.');
    }
  };

  const handleUpdateQuantity = async (cartItemId: string, nextQuantity: number) => {
    setCartError(null);
    setCartBusy(true);
    const result = await updateCartItemApi(cartItemId, { quantity: nextQuantity });
    setCartBusy(false);
    if (result.ok && result.data) {
      setCart(result.data.cart);
      setPendingPreview(null);
    } else {
      setCartError(
        result.status === 401
          ? 'Your session expired. Please sign in again to update your cart.'
          : result.error?.message ?? 'Could not update cart item.',
      );
    }
  };

  const handleRemoveItem = async (cartItemId: string) => {
    setCartError(null);
    setCartBusy(true);
    const result = await removeCartItemApi(cartItemId);
    setCartBusy(false);
    if (result.ok && result.data) {
      setCart(result.data.cart);
      setPendingPreview(null);
    } else {
      setCartError(
        result.status === 401
          ? 'Your session expired. Please sign in again to modify your cart.'
          : result.error?.message ?? 'Could not remove item.',
      );
    }
  };

  const handleClearCart = async () => {
    setCartError(null);
    setCartBusy(true);
    const result = await clearCartApi();
    setCartBusy(false);
    if (result.ok && result.data) {
      setCart(result.data.cart);
      setPendingPreview(null);
      setSwitchPrompt(null);
    } else {
      setCartError(
        result.status === 401
          ? 'Your session expired. Please sign in again to clear your cart.'
          : result.error?.message ?? 'Could not clear cart.',
      );
    }
  };

  const handlePreviewOrder = async () => {
    if (!user) {
      setActiveView('auth');
      return;
    }
    setCartError(null);
    setOrderError(null);
    setCartBusy(true);
    const result = await previewOrderApi();
    setCartBusy(false);

    if (result.ok && result.data) {
      setPendingPreview(result.data.preview);
      setActiveView('orders');
    } else {
      setCartError(
        result.status === 401
          ? 'Your session expired. Please sign in again to preview your order.'
          : result.error?.message ?? 'Could not preview order.',
      );
    }
  };

  const handleConfirmOrder = async (payload: {
    confirmationId: string;
    highValueAckToken?: string;
  }) => {
    setOrderError(null);
    setPlacingOrder(true);
    const result = await placeOrderApi(payload);
    setPlacingOrder(false);

    if (result.ok && result.data) {
      setPendingPreview(null);
      setOrders((prev) => [
        result.data!.order,
        ...prev.filter((o) => o.id !== result.data!.order.id),
      ]);
      void syncCommerceData();
    } else {
      setOrderError(
        result.status === 401
          ? 'Your session expired. Your order was not retried — please sign in and check Past orders.'
          : result.error?.message ?? 'Could not place order.',
      );
    }
  };

  const handleCancelOrder = async (orderId: string) => {
    if (cancellingOrderRef.current) {
      return;
    }
    cancellingOrderRef.current = orderId;
    setCancelError(null);
    setOrderError(null);
    setCancellingOrderId(orderId);

    const result = await cancelOrderApi(orderId, 'Cancelled by customer in web app');
    cancellingOrderRef.current = null;
    setCancellingOrderId(null);

    if (result.ok && result.data) {
      const updatedOrder = result.data.order;
      setOrders((prev) => prev.map((o) => (o.id === updatedOrder.id ? updatedOrder : o)));
      if (turns.length > 0 && agentState?.recentOrderId === updatedOrder.id) {
        setTurns((prev) => [
          ...prev,
          {
            id: `cancel-${Date.now()}`,
            role: 'assistant',
            content: `Order **${updatedOrder.orderNumber}** has been cancelled.`,
            timestamp: formatNow(),
          },
        ]);
      }
      return;
    }

    const details = result.error?.details as { order?: OrderDto } | undefined;
    if (details?.order) {
      const latestOrder = details.order;
      setOrders((prev) => prev.map((o) => (o.id === latestOrder.id ? latestOrder : o)));
    } else if (result.status !== 401 && result.status !== 0) {
      const refreshed = await fetchOrderApi(orderId);
      if (refreshed.ok && refreshed.data?.order) {
        const latestOrder = refreshed.data.order;
        setOrders((prev) => prev.map((o) => (o.id === latestOrder.id ? latestOrder : o)));
      }
    }

    const message =
      result.status === 401
        ? 'Your session expired. Please sign in again to cancel this order.'
        : result.error?.message ?? 'Could not cancel order. Please refresh and check its status.';
    setCancelError(message);
  };

  const handleOrderStatusEvent = (event: OrderStatusEvent) => {
    setOrders((prev) =>
      prev.map((order) => {
        if (order.id !== event.orderId) return order;
        // Prevent out-of-order non-terminal SSE events from overwriting terminal state
        if (
          (order.status === 'CANCELLED' || order.status === 'DELIVERED') &&
          event.status !== 'CANCELLED' &&
          event.status !== 'DELIVERED'
        ) {
          return order;
        }
        const timestamps = { ...order.timestamps };
        if (event.status === 'ACCEPTED') timestamps.acceptedAt = event.timestamp;
        if (event.status === 'PREPARING') timestamps.preparingAt = event.timestamp;
        if (event.status === 'OUT_FOR_DELIVERY') timestamps.outForDeliveryAt = event.timestamp;
        if (event.status === 'DELIVERED') timestamps.deliveredAt = event.timestamp;
        if (event.status === 'CANCELLED') timestamps.cancelledAt = event.timestamp;

        return {
          ...order,
          status: event.status,
          canCancel: event.canCancel,
          nextStatusAt: event.nextStatusAt,
          timestamps,
          ...(event.status === 'CANCELLED' ? { cancelReason: event.note } : {}),
        };
      }),
    );
  };

  const recentChatOrder =
    agentState?.recentOrderId
      ? (orders.find((o) => o.id === agentState.recentOrderId) ?? null)
      : null;

  // Keep inline chat order tracking live via the authenticated SSE stream
  useEffect(() => {
    if (!user || !recentChatOrder) return;
    if (recentChatOrder.status === 'DELIVERED' || recentChatOrder.status === 'CANCELLED') {
      return;
    }
    const close = streamOrderStatus(recentChatOrder.id, handleOrderStatusEvent);
    return close;
  }, [user, recentChatOrder?.id, recentChatOrder?.status]);

  const cartUnitCount = cart?.totalUnits ?? 0;

  return (
    <div className="h-screen w-full overflow-hidden flex bg-[#FAF7F2] text-[#1F1A17]">
      <Sidebar
        activeView={activeView}
        user={user}
        profile={profile}
        chatSessions={chatSessions}
        activeSessionId={activeSessionId}
        onSelectView={setActiveView}
        onSelectSession={(id) => void handleSelectSession(id)}
        onDeleteSession={(id) => void handleDeleteSession(id)}
        onNewChat={handleNewChat}
        onLogout={() => void handleLogout()}
        isOpenMobile={sidebarOpenMobile}
        onCloseMobile={() => setSidebarOpenMobile(false)}
      />

      <div className="flex-1 min-w-0 flex flex-col h-full">
        <header className="lg:hidden flex items-center justify-between gap-4 px-4 h-14 bg-white border-b border-[#E5DDD0] shrink-0">
          <button
            type="button"
            onClick={() => setSidebarOpenMobile(true)}
            aria-label="Open navigation menu"
            className="min-h-[44px] min-w-[44px] -ml-2 flex items-center justify-center rounded-lg text-[#1F1A17] hover:bg-[#FAF7F2] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E05314] transition-colors"
          >
            <Menu className="w-5 h-5" />
          </button>

          <button
            type="button"
            onClick={() => setActiveView('chat')}
            className="flex items-center gap-2 whitespace-nowrap shrink-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E05314]"
          >
            <BrandMark className="w-6 h-6" />
            <span className="font-display text-base font-bold tracking-tight text-[#1F1A17]">
              Twiggy Genie
            </span>
          </button>

          <button
            type="button"
            onClick={() => setCartOpenMobile(true)}
            aria-label={cartUnitCount > 0 ? `Open live cart (${cartUnitCount} items)` : 'Open live cart'}
            className="min-h-[44px] min-w-[44px] -mr-2 px-2 flex items-center justify-center gap-1.5 rounded-lg text-[#1F1A17] hover:bg-[#FAF7F2] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E05314] transition-colors"
          >
            <ShoppingBag className="w-5 h-5 shrink-0" />
            {cartUnitCount > 0 && (
              <span className="text-xs font-semibold text-[#E05314] tabular-nums">
                {cartUnitCount}
              </span>
            )}
          </button>
        </header>

        <div className="hidden lg:flex xl:hidden items-center justify-end px-6 py-2.5 bg-white border-b border-[#E5DDD0] shrink-0">
          <button
            type="button"
            onClick={() => setCartOpenMobile(true)}
            aria-label={cartUnitCount > 0 ? `Open live cart (${cartUnitCount} items)` : 'Open live cart'}
            className="inline-flex items-center gap-2 min-h-[38px] px-3.5 py-1.5 rounded-lg border border-[#E5DDD0] hover:bg-[#FAF7F2] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E05314] text-xs font-medium text-[#1F1A17] transition-colors whitespace-nowrap"
          >
            <ShoppingBag className="w-3.5 h-3.5 text-[#E05314]" />
            <span className="tabular-nums">Cart ({cartUnitCount})</span>
          </button>
        </div>

        <main className="flex-1 min-h-0">
          {activeView === 'chat' && (
            <ChatWorkspace
              user={user}
              profile={profile}
              chatSessions={chatSessions}
              orders={orders}
              turns={turns}
              toolTrace={toolTrace}
              agentState={agentState}
              recentOrder={recentChatOrder}
              health={health}
              timeOfDay={timeOfDay}
              weatherRecommendations={weatherRecommendations}
              personalized={personalized}
              personalizationEnabled={personalizationEnabled}
              isSending={isSending}
              isAddingDishId={addingDishId}
              isCancellingOrder={Boolean(recentChatOrder && cancellingOrderId === recentChatOrder.id)}
              cancelError={cancelError}
              chatError={chatError}
              onSendPrompt={handleSendPrompt}
              onStopStream={handleStopStream}
              onChatAction={handleChatAction}
              onAddRecommendation={(item) => void handleAddRecommendation(item)}
              onSelectSession={(id) => void handleSelectSession(id)}
              onCancelOrder={(orderId) => void handleCancelOrder(orderId)}
              onOpenProfile={() => setActiveView(user ? 'profile' : 'auth')}
              onOpenAuth={() => setActiveView('auth')}
              onOpenOrders={() => setActiveView('orders')}
            />
          )}
          {activeView === 'browse' && (
            <BrowseView
              user={user}
              profile={profile}
              isAddingDishId={addingDishId}
              actionError={cartError}
              onClearError={() => setCartError(null)}
              onAddDish={(dish, name) => void handleAddDish(dish, name)}
              onOpenAuth={() => setActiveView('auth')}
            />
          )}
          {activeView === 'groups' && (
            <GroupOrderView
              user={user}
              profile={profile}
              pendingInviteToken={pendingInviteToken}
              onClearPendingInvite={() => setPendingInviteToken(null)}
              onOpenAuth={() => setActiveView('auth')}
              onGroupOrderPlaced={() => {
                void syncCommerceData();
                setActiveView('orders');
              }}
            />
          )}
          {activeView === 'orders' && (
            <OrdersView
              user={user}
              orders={orders}
              pendingPreview={pendingPreview}
              isPlacingOrder={placingOrder}
              isCancellingId={cancellingOrderId}
              orderError={orderError}
              cancelError={cancelError}
              onOpenAuth={() => setActiveView('auth')}
              onOpenBrowse={() => setActiveView('browse')}
              onConfirmOrder={(payload) => void handleConfirmOrder(payload)}
              onDismissPreview={() => setPendingPreview(null)}
              onCancelOrder={(orderId) => void handleCancelOrder(orderId)}
              onClearCancelError={() => setCancelError(null)}
              onOrderStatusEvent={handleOrderStatusEvent}
            />
          )}
          {activeView === 'profile' && (
            <ProfileSettingsView
              user={user}
              profile={profile}
              needsOnboarding={needsOnboarding}
              personalizationEnabled={personalizationEnabled}
              onTogglePersonalization={handleTogglePersonalization}
              onProfileSaved={handleProfileSaved}
              onOpenAuth={() => setActiveView('auth')}
            />
          )}
          {activeView === 'auth' && (
            <AuthView
              onBackToChat={() => setActiveView('chat')}
              onAuthenticated={handleAuthenticated}
            />
          )}
        </main>
      </div>

      <CartPanel
        user={user}
        cart={cart}
        budgetLimit={profile?.defaultBudget ?? null}
        isBusy={cartBusy}
        isOpenMobile={cartOpenMobile}
        switchPrompt={switchPrompt}
        errorMessage={cartError}
        onCloseMobile={() => setCartOpenMobile(false)}
        onOpenAuth={() => setActiveView('auth')}
        onOpenBrowse={() => setActiveView('browse')}
        onUpdateQuantity={(id, qty) => void handleUpdateQuantity(id, qty)}
        onRemoveItem={(id) => void handleRemoveItem(id)}
        onClearCart={() => void handleClearCart()}
        onPreviewOrder={() => void handlePreviewOrder()}
        onConfirmSwitchRestaurant={() => void handleConfirmSwitchRestaurant()}
        onCancelSwitchRestaurant={() => setSwitchPrompt(null)}
      />
    </div>
  );
}
