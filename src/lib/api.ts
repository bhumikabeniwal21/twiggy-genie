import type {
  AgentStreamEvent,
  ApiResult,
  AuthenticatedUser,
  AuthMode,
  AuthSessionPayload,
  CartDto,
  ChatActionType,
  ChatSessionDetail,
  ChatSessionSummary,
  DietaryPreference,
  GroupOrderDetailDto,
  GroupOrderPreviewDto,
  GroupOrderSummaryDto,
  GroupStreamEvent,
  HealthReadiness,
  OrderDto,
  OrderPreviewDto,
  OrderStatusEvent,
  PersonalizedRecommendationsResponse,
  RestaurantMenuResponse,
  RestaurantSearchResponse,
  SpiceLevel,
  TimeOfDayRecommendationsResponse,
  UserProfilePatchPayload,
  UserProfileView,
  WeatherRecommendationsResponse,
} from '../shared/types.ts';

// Keep Bearer tokens strictly in JS memory (never localStorage or sessionStorage).
let memoryAccessToken: string | null = null;

export function setAccessToken(token: string | null): void {
  memoryAccessToken = token;
}

export function getAccessToken(): string | null {
  return memoryAccessToken;
}

async function apiRequest<T>(path: string, init?: RequestInit): Promise<ApiResult<T>> {
  const headers = new Headers(init?.headers);
  if (!headers.has('Content-Type') && init?.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (memoryAccessToken) {
    headers.set('Authorization', `Bearer ${memoryAccessToken}`);
  }

  try {
    const response = await fetch(path, {
      ...init,
      headers,
    });
    const payload = (await response.json().catch(() => null)) as
      | (T & { error?: { code: string; message: string; phase?: string; details?: unknown } })
      | null;

    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error: payload?.error ?? {
          code: 'REQUEST_FAILED',
          message: `Request failed with status ${response.status}.`,
        },
      };
    }

    return {
      ok: true,
      status: response.status,
      data: payload as T,
    };
  } catch {
    return {
      ok: false,
      status: 0,
      error: {
        code: 'NETWORK_ERROR',
        message: 'Could not reach the Twiggy Genie server. Ensure the backend is running.',
      },
    };
  }
}

export async function submitAuthRequest(
  mode: AuthMode,
  payload: { fullName?: string; email: string; password: string },
) {
  return apiRequest<AuthSessionPayload>(`/api/auth/${mode}`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchCurrentSession() {
  return apiRequest<{
    user: AuthenticatedUser;
    profile: UserProfileView;
    needsOnboarding: boolean;
  }>('/api/auth/me');
}

export async function logoutRequest() {
  return apiRequest<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
}

export async function fetchUserProfile() {
  return apiRequest<{ profile: UserProfileView }>('/api/profile');
}

export async function saveUserProfile(patch: UserProfilePatchPayload) {
  return apiRequest<{ profile: UserProfileView }>('/api/profile', {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function fetchChatSessions() {
  return apiRequest<{ sessions: ChatSessionSummary[] }>('/api/chat/sessions');
}

export async function createChatSession(title?: string) {
  return apiRequest<{ session: ChatSessionDetail }>('/api/chat/sessions', {
    method: 'POST',
    body: JSON.stringify(title ? { title } : {}),
  });
}

export async function fetchChatSession(sessionId: string) {
  return apiRequest<{ session: ChatSessionDetail }>(
    `/api/chat/sessions/${encodeURIComponent(sessionId)}`,
  );
}

export async function deleteChatSession(sessionId: string) {
  return apiRequest<{ deleted: boolean; sessionId: string }>(
    `/api/chat/sessions/${encodeURIComponent(sessionId)}`,
    { method: 'DELETE' },
  );
}

export async function sendChatPrompt(
  prompt: string,
  sessionId?: string,
  personalizationEnabled?: boolean,
) {
  return apiRequest<{ reply: string; sessionId: string }>('/api/chat/message', {
    method: 'POST',
    body: JSON.stringify({
      prompt,
      sessionId,
      ...(personalizationEnabled !== undefined ? { personalizationEnabled } : {}),
    }),
  });
}

/**
 * Authenticated SSE chat turn runner via fetch() + ReadableStream so the JWT
 * stays strictly in the Authorization header and AbortController supports Stop.
 */
export async function streamChatTurn(
  payload: {
    sessionId?: string;
    prompt?: string;
    action?: ChatActionType;
    personalizationEnabled?: boolean;
  },
  onEvent: (event: AgentStreamEvent) => void,
  signal?: AbortSignal,
): Promise<{ ok: boolean; errorCode?: string; errorMessage?: string }> {
  const headers = new Headers({
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  });
  if (memoryAccessToken) {
    headers.set('Authorization', `Bearer ${memoryAccessToken}`);
  }

  try {
    const response = await fetch('/api/chat/stream', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal,
    });

    if (!response.ok || !response.body) {
      const errBody = (await response.json().catch(() => null)) as {
        error?: { code?: string; message?: string };
      } | null;
      return {
        ok: false,
        errorCode: errBody?.error?.code ?? 'REQUEST_FAILED',
        errorMessage:
          errBody?.error?.message ?? `Chat request failed with status ${response.status}.`,
      };
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const chunks = buffer.split('\n\n');
      buffer = chunks.pop() ?? '';

      for (const chunk of chunks) {
        const lines = chunk.split('\n');
        let dataLine = '';
        for (const line of lines) {
          if (line.startsWith('data:')) {
            dataLine += line.slice(5).trim();
          }
        }
        if (!dataLine) continue;
        try {
          const parsed = JSON.parse(dataLine) as AgentStreamEvent;
          onEvent(parsed);
        } catch {
          // Ignore malformed SSE frames
        }
      }
    }

    return { ok: true };
  } catch (err: unknown) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return { ok: false, errorCode: 'CANCELLED', errorMessage: 'Response stopped.' };
    }
    return {
      ok: false,
      errorCode: 'NETWORK_ERROR',
      errorMessage: 'Connection interrupted while streaming response.',
    };
  }
}

export interface SearchRestaurantsParams {
  city?: string;
  cuisine?: string;
  diet?: DietaryPreference;
  jainOnly?: boolean;
  allergens?: string[];
  minPrice?: number;
  maxPrice?: number;
  minRating?: number;
  spiceLevel?: SpiceLevel;
  maxEta?: number;
  includeClosed?: boolean;
  query?: string;
  sortBy?: 'rating' | 'eta' | 'price_asc' | 'price_desc' | 'name';
  limit?: number;
}

export async function searchRestaurantsApi(params: SearchRestaurantsParams) {
  const qs = new URLSearchParams();
  if (params.city) qs.set('city', params.city);
  if (params.cuisine) qs.set('cuisine', params.cuisine);
  if (params.diet) qs.set('diet', params.diet);
  if (params.jainOnly) qs.set('jainOnly', 'true');
  if (params.allergens && params.allergens.length > 0) {
    qs.set('allergens', params.allergens.join(','));
  }
  if (params.minPrice !== undefined) qs.set('minPrice', String(params.minPrice));
  if (params.maxPrice !== undefined) qs.set('maxPrice', String(params.maxPrice));
  if (params.minRating !== undefined) qs.set('minRating', String(params.minRating));
  if (params.spiceLevel) qs.set('spiceLevel', params.spiceLevel);
  if (params.maxEta !== undefined) qs.set('maxEta', String(params.maxEta));
  if (params.includeClosed) qs.set('includeClosed', 'true');
  if (params.query) qs.set('query', params.query);
  if (params.sortBy) qs.set('sortBy', params.sortBy);
  if (params.limit !== undefined) qs.set('limit', String(params.limit));

  const queryString = qs.toString();
  return apiRequest<RestaurantSearchResponse>(
    `/api/restaurants${queryString ? `?${queryString}` : ''}`,
  );
}

export async function fetchRestaurantMenuApi(
  restaurantId: string,
  params?: {
    diet?: DietaryPreference;
    jainOnly?: boolean;
    spiceLevel?: SpiceLevel;
    maxPrice?: number;
    query?: string;
  },
) {
  const qs = new URLSearchParams();
  if (params?.diet) qs.set('diet', params.diet);
  if (params?.jainOnly) qs.set('jainOnly', 'true');
  if (params?.spiceLevel) qs.set('spiceLevel', params.spiceLevel);
  if (params?.maxPrice !== undefined) qs.set('maxPrice', String(params.maxPrice));
  if (params?.query) qs.set('query', params.query);

  const queryString = qs.toString();
  return apiRequest<RestaurantMenuResponse>(
    `/api/restaurants/${encodeURIComponent(restaurantId)}/menu${queryString ? `?${queryString}` : ''}`,
  );
}

export async function fetchCart() {
  return apiRequest<{ cart: CartDto }>('/api/cart');
}

export async function addCartItemApi(input: {
  dishId: string;
  quantity: number;
  specialInstructions?: string;
  confirmReplaceRestaurant?: boolean;
}) {
  return apiRequest<{ cart: CartDto }>('/api/cart/items', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function updateCartItemApi(
  itemId: string,
  patch: { quantity?: number; replaceDishId?: string; specialInstructions?: string | null },
) {
  return apiRequest<{ cart: CartDto }>(`/api/cart/items/${encodeURIComponent(itemId)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function removeCartItemApi(itemId: string) {
  return apiRequest<{ cart: CartDto }>(`/api/cart/items/${encodeURIComponent(itemId)}`, {
    method: 'DELETE',
  });
}

export async function clearCartApi() {
  return apiRequest<{ cart: CartDto }>('/api/cart', {
    method: 'DELETE',
  });
}

export async function previewOrderApi() {
  return apiRequest<{ preview: OrderPreviewDto }>('/api/orders/preview', {
    method: 'POST',
  });
}

export async function placeOrderApi(input: {
  confirmationId: string;
  highValueAckToken?: string;
}) {
  return apiRequest<{ order: OrderDto }>('/api/orders/place', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function fetchOrders() {
  return apiRequest<{ orders: OrderDto[] }>('/api/orders');
}

export async function fetchOrderApi(orderId: string) {
  return apiRequest<{ order: OrderDto }>(`/api/orders/${encodeURIComponent(orderId)}`);
}

export async function cancelOrderApi(orderId: string, reason?: string) {
  const trimmedReason = reason?.trim();
  return apiRequest<{ order: OrderDto }>(`/api/orders/${encodeURIComponent(orderId)}/cancel`, {
    method: 'POST',
    body: JSON.stringify(trimmedReason ? { reason: trimmedReason } : {}),
  });
}

/**
 * Authenticated Server-Sent Events reader using fetch() + ReadableStream so the
 * JWT stays exclusively in the Authorization header (never in URL query params).
 */
export function streamOrderStatus(
  orderId: string,
  onEvent: (event: OrderStatusEvent) => void,
  onError?: (message: string) => void,
): () => void {
  const controller = new AbortController();
  const headers = new Headers();
  if (memoryAccessToken) {
    headers.set('Authorization', `Bearer ${memoryAccessToken}`);
  }
  headers.set('Accept', 'text/event-stream');

  (async () => {
    try {
      const response = await fetch(`/api/orders/${encodeURIComponent(orderId)}/stream`, {
        headers,
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        onError?.(`Unable to open live tracking stream (HTTP ${response.status}).`);
        return;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const chunks = buffer.split('\n\n');
        buffer = chunks.pop() ?? '';

        for (const chunk of chunks) {
          const lines = chunk.split('\n');
          let dataLine = '';
          for (const line of lines) {
            if (line.startsWith('data:')) {
              dataLine += line.slice(5).trim();
            }
          }
          if (!dataLine) continue;
          try {
            const parsed = JSON.parse(dataLine) as OrderStatusEvent;
            onEvent(parsed);
          } catch {
            // Ignore malformed SSE frames
          }
        }
      }
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      onError?.('Live tracking stream disconnected.');
    }
  })();

  return () => controller.abort();
}

export async function fetchHealth() {
  return apiRequest<HealthReadiness>('/api/health');
}

export async function fetchTimeOfDayRecommendations(params?: {
  city?: string;
  timezone?: string;
}) {
  const qs = new URLSearchParams();
  if (params?.city) qs.set('city', params.city);
  qs.set('timezone', params?.timezone ?? 'Asia/Kolkata');
  return apiRequest<TimeOfDayRecommendationsResponse>(
    `/api/recommendations/time-of-day?${qs.toString()}`,
  );
}

export async function fetchPersonalizedRecommendations(enabled: boolean) {
  return apiRequest<PersonalizedRecommendationsResponse>(
    `/api/recommendations/personalized?enabled=${enabled ? 'true' : 'false'}`,
  );
}

export async function fetchWeatherRecommendations(params?: {
  city?: string;
  timezone?: string;
}) {
  const qs = new URLSearchParams();
  if (params?.city) qs.set('city', params.city);
  qs.set('timezone', params?.timezone ?? 'Asia/Kolkata');
  return apiRequest<WeatherRecommendationsResponse>(
    `/api/recommendations/weather?${qs.toString()}`,
  );
}

export async function listGroupsApi() {
  return apiRequest<{ groups: GroupOrderSummaryDto[] }>('/api/groups');
}

export async function createGroupApi(payload: {
  name: string;
  restaurantId: string;
  groupBudgetLimit?: number | null;
  inviteTtlHours?: number;
}) {
  return apiRequest<{
    group: GroupOrderDetailDto;
    inviteToken: string;
    inviteUrl: string;
  }>('/api/groups', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export async function fetchGroupApi(groupId: string) {
  return apiRequest<{ group: GroupOrderDetailDto }>(
    `/api/groups/${encodeURIComponent(groupId)}`,
  );
}

export async function updateGroupApi(
  groupId: string,
  payload: {
    name?: string;
    restaurantId?: string;
    groupBudgetLimit?: number | null;
    inviteEnabled?: boolean;
  },
) {
  return apiRequest<{ group: GroupOrderDetailDto }>(
    `/api/groups/${encodeURIComponent(groupId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    },
  );
}

export async function rotateGroupInviteApi(groupId: string, ttlHours?: number) {
  return apiRequest<{
    group: GroupOrderDetailDto;
    inviteToken: string;
    inviteUrl: string;
  }>(`/api/groups/${encodeURIComponent(groupId)}/invite/rotate`, {
    method: 'POST',
    body: JSON.stringify(ttlHours ? { ttlHours } : {}),
  });
}

export async function revokeGroupInviteApi(groupId: string) {
  return apiRequest<{ group: GroupOrderDetailDto }>(
    `/api/groups/${encodeURIComponent(groupId)}/invite/revoke`,
    {
      method: 'POST',
      body: JSON.stringify({}),
    },
  );
}

export async function joinGroupApi(token: string) {
  return apiRequest<{ group: GroupOrderDetailDto }>('/api/groups/join', {
    method: 'POST',
    body: JSON.stringify({ token }),
  });
}

export async function upsertGroupItemApi(
  groupId: string,
  payload: { dishId: string; quantity: number; specialInstructions?: string | null },
) {
  return apiRequest<{ group: GroupOrderDetailDto }>(
    `/api/groups/${encodeURIComponent(groupId)}/items`,
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
  );
}

export async function updateGroupItemApi(
  groupId: string,
  itemId: string,
  payload: { quantity?: number; specialInstructions?: string | null },
) {
  return apiRequest<{ group: GroupOrderDetailDto }>(
    `/api/groups/${encodeURIComponent(groupId)}/items/${encodeURIComponent(itemId)}`,
    {
      method: 'PATCH',
      body: JSON.stringify(payload),
    },
  );
}

export async function removeGroupItemApi(groupId: string, itemId: string) {
  return apiRequest<{ group: GroupOrderDetailDto }>(
    `/api/groups/${encodeURIComponent(groupId)}/items/${encodeURIComponent(itemId)}`,
    {
      method: 'DELETE',
    },
  );
}

export async function updateGroupBudgetApi(groupId: string, contributionBudget: number | null) {
  return apiRequest<{ group: GroupOrderDetailDto }>(
    `/api/groups/${encodeURIComponent(groupId)}/budget`,
    {
      method: 'PATCH',
      body: JSON.stringify({ contributionBudget }),
    },
  );
}

export async function leaveGroupApi(groupId: string) {
  return apiRequest<{ left: true; groupOrderId: string }>(
    `/api/groups/${encodeURIComponent(groupId)}/leave`,
    {
      method: 'POST',
      body: JSON.stringify({}),
    },
  );
}

export async function closeGroupApi(groupId: string) {
  return apiRequest<{ group: GroupOrderDetailDto }>(
    `/api/groups/${encodeURIComponent(groupId)}/close`,
    {
      method: 'POST',
      body: JSON.stringify({}),
    },
  );
}

export async function previewGroupOrderApi(groupId: string) {
  return apiRequest<{ preview: GroupOrderPreviewDto }>(
    `/api/groups/${encodeURIComponent(groupId)}/preview`,
    {
      method: 'POST',
      body: JSON.stringify({}),
    },
  );
}

export async function placeGroupOrderApi(
  groupId: string,
  payload: { confirmationId: string; highValueAckToken?: string },
) {
  return apiRequest<{
    group: GroupOrderDetailDto;
    order: { id: string; orderNumber: string; status: string; total: number };
  }>(`/api/groups/${encodeURIComponent(groupId)}/place`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

export function streamGroupUpdates(
  groupId: string,
  onEvent: (event: GroupStreamEvent) => void,
): () => void {
  const controller = new AbortController();
  const headers = new Headers();
  if (memoryAccessToken) {
    headers.set('Authorization', `Bearer ${memoryAccessToken}`);
  }
  headers.set('Accept', 'text/event-stream');

  (async () => {
    try {
      const response = await fetch(`/api/groups/${encodeURIComponent(groupId)}/stream`, {
        headers,
        signal: controller.signal,
      });
      if (!response.ok || !response.body) return;

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const chunks = buffer.split('\n\n');
        buffer = chunks.pop() ?? '';

        for (const chunk of chunks) {
          const lines = chunk.split('\n');
          let dataLine = '';
          for (const line of lines) {
            if (line.startsWith('data:')) {
              dataLine += line.slice(5).trim();
            }
          }
          if (!dataLine) continue;
          try {
            const parsed = JSON.parse(dataLine) as GroupStreamEvent;
            onEvent(parsed);
          } catch {
            // Ignore malformed SSE frames
          }
        }
      }
    } catch {
      // Aborted or disconnected
    }
  })();

  return () => controller.abort();
}


