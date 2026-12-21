export type DietaryPreference = 'veg' | 'nonveg' | 'jain' | 'eggetarian';

export const SUPPORTED_CITIES = [
  'Bengaluru',
  'Chennai',
  'Delhi',
  'Hyderabad',
  'Mumbai',
  'Pune',
] as const;

export type SupportedCity = (typeof SUPPORTED_CITIES)[number];

export const DATASET_ALLERGENS = [
  { token: 'peanut', label: 'Peanut' },
  { token: 'dairy', label: 'Dairy' },
  { token: 'gluten', label: 'Gluten' },
  { token: 'soy', label: 'Soy' },
  { token: 'tree_nut', label: 'Tree nut' },
  { token: 'shellfish', label: 'Shellfish' },
  { token: 'egg', label: 'Egg' },
] as const;

export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'CONFIRMED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

export type ActiveView = 'chat' | 'browse' | 'groups' | 'orders' | 'profile' | 'auth';

export type AuthMode = 'login' | 'signup';

export interface McpToolContract {
  name: string;
  label: string;
  description: string;
  mutating: boolean;
}

export const MCP_TOOLS: readonly McpToolContract[] = [
  {
    name: 'search_restaurants',
    label: 'Search restaurants',
    description: 'City, cuisine, Jain compatibility, budget, and rating filters',
    mutating: false,
  },
  {
    name: 'get_menu',
    label: 'Get menu',
    description: 'Dish catalog with dietary, allergen, and spice filtering',
    mutating: false,
  },
  {
    name: 'add_to_cart',
    label: 'Add to cart',
    description: 'Server-validated cart mutation enforcing user diet and allergens',
    mutating: true,
  },
  {
    name: 'view_cart',
    label: 'View cart',
    description: 'Current cart lines, totals, and active safety checks',
    mutating: false,
  },
  {
    name: 'preview_order',
    label: 'Preview order',
    description: 'Authoritative quote with single-use confirmation token',
    mutating: true,
  },
  {
    name: 'place_order',
    label: 'Place order',
    description: 'Commits order using a verified, unconsumed confirmation token',
    mutating: true,
  },
  {
    name: 'track_order',
    label: 'Track order',
    description: 'Reads live order milestone status owned by the signed-in user',
    mutating: false,
  },
  {
    name: 'cancel_order',
    label: 'Cancel order',
    description: 'Cancels orders still within the eligible kitchen window',
    mutating: true,
  },
] as const;

export interface ToolCallTraceEntry {
  id: string;
  toolName: string;
  state: 'running' | 'completed' | 'error' | 'pending';
  summary: string;
  timestamp: string;
  durationMs?: number;
}

export interface RecommendationDishCard {
  dishId: string;
  dishName: string;
  restaurantId: string;
  restaurantName: string;
  cuisine: string;
  price: number;
  rating: number | null;
  dietaryType: DietaryPreference;
  jainCompatible: boolean;
  spiceLevel: SpiceLevel;
  etaMinutes: number | null;
  allergens: string[];
  isAvailable: boolean;
}

export interface ChatTurn {
  id: string;
  role: 'user' | 'assistant' | 'notice';
  content: string;
  timestamp: string;
  errorCode?: string;
  toolCalls?: ToolCallTraceEntry[];
  recommendations?: RecommendationDishCard[];
  streaming?: boolean;
}

export type AgentOrchestrationState =
  | 'IDLE'
  | 'SEARCHING'
  | 'CART_READY'
  | 'AWAITING_CONFIRMATION'
  | 'AWAITING_HIGH_VALUE_ACK'
  | 'ORDER_PLACED';

export type ChatActionType =
  | 'confirm_order'
  | 'ack_high_value'
  | 'cancel_confirmation'
  | 'edit_cart';

export interface ClientSafePreview {
  expiresAt: string;
  total: number;
  subtotal: number;
  deliveryFee: number;
  taxes: number;
  etaMinutes: number;
  requiresHighValueAck: boolean;
  highValueThreshold: number;
  restaurantId: string;
  restaurantName: string;
  deliveryCity: string;
  deliveryAddress: string | null;
  items: Array<{
    dishId: string;
    dishName: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  }>;
  userConfirmedOrder: boolean;
  highValueAcknowledged: boolean;
}

export interface ClientSafeAgentState {
  state: AgentOrchestrationState;
  constraints: {
    cuisine: string | null;
    diet: DietaryPreference | null;
    jainOnly: boolean;
    allergens: string[];
    maxBudget: number | null;
    maxEta: number | null;
    spiceLevel: SpiceLevel | null;
    preferredRestaurantId: string | null;
    preferredRestaurantName: string | null;
    preferredDishName: string | null;
  };
  selectedRestaurant: { id: string; name: string } | null;
  selectedDishes: Array<{ id: string; name: string }>;
  pendingClarification: string | null;
  pendingPreview: ClientSafePreview | null;
  recentOrderId: string | null;
  recentOrderNumber: string | null;
}

export interface ChatSessionSummary {
  id: string;
  title: string;
  state: AgentOrchestrationState;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface ChatSessionMessageDto {
  id: string;
  role: 'user' | 'assistant' | 'tool' | 'system';
  content: string;
  toolCalls: ToolCallTraceEntry[];
  createdAt: string;
}

export interface ChatSessionDetail {
  id: string;
  title: string;
  agentState: ClientSafeAgentState;
  createdAt: string;
  updatedAt: string;
  messages: ChatSessionMessageDto[];
}

export interface AgentTurnMetricsView {
  model: string;
  latencyMs: number;
  iterations: number;
  toolCalls: number;
  usage: Record<string, unknown> | null;
}

export type AgentStreamEvent =
  | { type: 'session'; sessionId: string; state: ClientSafeAgentState }
  | { type: 'state'; state: ClientSafeAgentState }
  | { type: 'text_delta'; text: string }
  | { type: 'tool_start'; id: string; toolName: string; argsSummary: string; timestamp: string }
  | {
      type: 'tool_end';
      id: string;
      toolName: string;
      state: 'completed' | 'error';
      summary: string;
      durationMs: number;
      timestamp: string;
    }
  | { type: 'cart_update'; cart: CartDto }
  | { type: 'recommendations'; items: RecommendationDishCard[] }
  | { type: 'order_preview'; preview: ClientSafePreview }
  | {
      type: 'confirmation_required';
      preview: ClientSafePreview;
      requiresHighValueAck: boolean;
      message: string;
    }
  | { type: 'order_placed'; order: OrderDto }
  | { type: 'order_updated'; order: OrderDto }
  | {
      type: 'done';
      sessionId: string;
      reply: string;
      state: ClientSafeAgentState;
      metrics: AgentTurnMetricsView;
    }
  | { type: 'error'; code: string; message: string };

export interface CartItemView {
  id: string;
  dishId: string;
  name: string;
  quantity: number;
  unitPrice: number;
  dietaryType: DietaryPreference;
}

export interface CartState {
  restaurantName: string | null;
  items: CartItemView[];
  subtotal: number;
  deliveryFee: number;
  taxes: number;
  total: number;
}

export interface OrderQuote {
  confirmationToken: string;
  restaurantName: string;
  items: Array<{ name: string; quantity: number; lineTotal: number }>;
  subtotal: number;
  deliveryFee: number;
  taxes: number;
  total: number;
  deliveryAddress: string;
  expiresAt: string;
}

export interface OrderMilestone {
  status: OrderStatus;
  label: string;
  description: string;
  timestamp?: string;
}

export interface AuthenticatedUser {
  id: string;
  email: string;
  fullName: string;
  isEvalUser: boolean;
}

export interface UserProfileView {
  userId: string;
  fullName: string;
  email: string;
  isEvalUser: boolean;
  city: SupportedCity;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  fallbackCoordinates: { latitude: number; longitude: number } | null;
  dietaryPreference: DietaryPreference;
  allergens: string[];
  defaultBudget: number;
}

export interface UserProfilePatchPayload {
  fullName?: string;
  city?: SupportedCity;
  address?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  dietaryPreference?: DietaryPreference;
  allergens?: string[];
  defaultBudget?: number;
}

export interface AuthSessionPayload {
  token: string;
  user: AuthenticatedUser;
  profile: UserProfileView;
  needsOnboarding: boolean;
}

export interface HealthReadiness {
  service: string;
  phase: string;
  database: {
    configured: boolean;
    connected: boolean;
    provider: string;
    orm: string;
    tableCount?: number;
    dataset?: {
      restaurants: number;
      dishes: number;
      cities: number;
    };
    message: string;
  };
  auth: {
    jwtConfigured: boolean;
    status: string;
  };
  layers: {
    commerceApi: { status: string };
    mcpServer: { status: string; endpoint: string; transport: string; tools: string[] };
    genieAgent: { status: string; geminiConfigured: boolean; model: string };
  };
  evalTokenEndpoint: {
    endpoint: string;
    status: string;
  };
}

export interface ApiResult<T> {
  ok: boolean;
  status: number;
  data?: T;
  error?: {
    code: string;
    message: string;
    phase?: string;
    details?: unknown;
  };
}

export type SpiceLevel = 'mild' | 'medium' | 'spicy' | 'extra_spicy';

export interface EtaBreakdown {
  distanceKm: number;
  prepTimeMinutes: number;
  travelTimeMinutes: number;
  totalEtaMinutes: number;
  coordinateSource: 'profile' | 'city_centroid_fallback';
  speedKmh: number;
}

export interface DishSummaryDto {
  id: string;
  restaurantId: string;
  name: string;
  cuisine: string;
  dietaryType: DietaryPreference;
  jainCompatible: boolean;
  spiceLevel: SpiceLevel;
  spiceScore: number;
  allergens: string[];
  price: number;
  prepTimeMinutes: number;
  rating: number;
  isAvailable: boolean;
  etaMinutes: number;
}

export interface RestaurantSummaryDto {
  id: string;
  name: string;
  description: string | null;
  city: string;
  cuisines: string[];
  rating: number;
  openHours: string | null;
  openTime: string | null;
  closeTime: string | null;
  priceBand: number | null;
  isOpen: boolean;
  latitude: number | null;
  longitude: number | null;
  matchingDishCount: number;
  minMatchingDishPrice: number;
  maxMatchingDishPrice: number;
  eta: EtaBreakdown;
  sampleMatchingDishes: DishSummaryDto[];
}

export interface RestaurantSearchResponse {
  filtersApplied: {
    city: string | null;
    cuisine: string | null;
    diet: DietaryPreference;
    jainOnly: boolean;
    excludedAllergens: string[];
    minPrice: number | null;
    maxPrice: number | null;
    minRating: number | null;
    spiceLevel: SpiceLevel | null;
    minSpice: number | null;
    maxSpice: number | null;
    maxEta: number | null;
    includeClosed: boolean;
    query: string | null;
    sortBy: string;
  };
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
  restaurants: RestaurantSummaryDto[];
}

export interface MenuDishDto {
  id: string;
  restaurantId: string;
  name: string;
  cuisine: string;
  dietaryType: DietaryPreference;
  jainCompatible: boolean;
  spiceLevel: SpiceLevel;
  spiceScore: number;
  allergens: string[];
  price: number;
  prepTimeMinutes: number;
  rating: number;
  isAvailable: boolean;
  eta: EtaBreakdown;
  safeForProfile: boolean;
}

export interface RestaurantMenuResponse {
  restaurant: {
    id: string;
    name: string;
    description: string | null;
    city: string;
    cuisines: string[];
    rating: number;
    openHours: string | null;
    openTime: string | null;
    closeTime: string | null;
    priceBand: number | null;
    isOpen: boolean;
  };
  totalDishes: number;
  dishes: MenuDishDto[];
}

export interface CartItemDto {
  id: string;
  dishId: string;
  dishName: string;
  cuisine: string;
  dietaryType: DietaryPreference;
  jainCompatible: boolean;
  spiceLevel: SpiceLevel;
  allergens: string[];
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  prepTimeMinutes: number;
  isAvailable: boolean;
  specialInstructions: string | null;
}

export interface CartDto {
  id: string;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisines: string[];
    rating: number;
    isOpen: boolean;
    openHours: string | null;
  } | null;
  items: CartItemDto[];
  itemCount: number;
  totalUnits: number;
  pricing: {
    subtotal: number;
    deliveryFee: number;
    taxes: number;
    total: number;
  };
  eta: EtaBreakdown | null;
  safety: {
    allowed: boolean;
    violations: Array<{ code: string; message: string; dishId?: string }>;
    budgetLimit: number;
    dietaryPreference: DietaryPreference;
    allergens: string[];
  };
  updatedAt: string;
}

export interface OrderPreviewDto {
  confirmationId: string;
  expiresAt: string;
  ttlSeconds: number;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisines: string[];
    rating: number;
  };
  items: Array<{
    dishId: string;
    dishName: string;
    dietaryType: DietaryPreference;
    jainCompatible: boolean;
    allergens: string[];
    quantity: number;
    unitPrice: number;
    lineTotal: number;
    prepTimeMinutes: number;
  }>;
  pricing: {
    subtotal: number;
    deliveryFee: number;
    taxes: number;
    total: number;
  };
  eta: EtaBreakdown;
  delivery: {
    city: string;
    address: string | null;
  };
  budgetLimit: number;
  requiresHighValueAck: boolean;
  highValueThreshold: number;
  highValueAckToken: string | null;
}

export interface OrderDto {
  id: string;
  orderNumber: string;
  status: OrderStatus;
  canCancel: boolean;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisines: string[];
    rating: number;
  };
  items: Array<{
    id: string;
    dishId: string;
    dishName: string;
    dietaryType: DietaryPreference;
    jainCompatible: boolean;
    allergens: string[];
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  }>;
  pricing: {
    subtotal: number;
    deliveryFee: number;
    taxes: number;
    total: number;
  };
  delivery: {
    city: string;
    address: string | null;
  };
  eta: {
    distanceKm: number | null;
    prepTimeMinutes: number | null;
    travelTimeMinutes: number | null;
    estimatedEtaMinutes: number | null;
    estimatedDeliveryAt: string | null;
  };
  highValueAcknowledged: boolean;
  simIntervalSeconds: number;
  nextStatusAt: string | null;
  timestamps: {
    placedAt: string;
    acceptedAt: string | null;
    preparingAt: string | null;
    outForDeliveryAt: string | null;
    deliveredAt: string | null;
    cancelledAt: string | null;
  };
  cancelReason: string | null;
}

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

export interface RestaurantSwitchPrompt {
  dishId: string;
  dishName: string;
  currentRestaurantName: string;
  requestedRestaurantName: string;
  existingItemCount: number;
}

export type MealSlot =
  | 'breakfast'
  | 'lunch'
  | 'evening_snacks'
  | 'dinner'
  | 'late_night';

export interface TimeOfDayDishCard extends RecommendationDishCard {
  isOpen: boolean;
}

export interface TimeOfDayRecommendationsResponse {
  greeting: string;
  city: string;
  personalizedToProfile: boolean;
  mealSlot: {
    slot: MealSlot;
    label: string;
    subtitle: string;
    hour: number;
    timezone: string;
    maxEta: number;
    suggestedPrompts: Array<{ title: string; prompt: string }>;
  };
  totalOpenMatchingRestaurants: number;
  dishes: TimeOfDayDishCard[];
}

export interface PreferenceExclusionReason {
  dishId: string;
  dishName: string;
  restaurantName: string;
  reasonCodes: string[];
  message: string;
}

export interface ReorderCandidateDto extends RecommendationDishCard {
  estimatedSingleOrderTotal: number;
  orderCount: number;
  lastOrderedAt: string;
  requiresConfirmation: true;
}

export interface PersonalizedRecommendationsResponse {
  enabled: boolean;
  deliveredOrderCount: number;
  ignoredNonDeliveredCount: number;
  topCuisines: string[];
  preferredSpiceLevel: SpiceLevel | null;
  averageOrderTotal: number | null;
  favoriteRestaurantNames: string[];
  reorderCandidates: ReorderCandidateDto[];
  excludedForSafety: PreferenceExclusionReason[];
  notice: string;
}

export type GroupOrderStatus = 'OPEN' | 'CHECKOUT_READY' | 'PLACED' | 'CLOSED';
export type GroupMemberRole = 'HOST' | 'PARTICIPANT';

export interface GroupOrderSummaryDto {
  id: string;
  name: string;
  status: GroupOrderStatus;
  role: GroupMemberRole;
  restaurant: {
    id: string;
    name: string;
    city: string;
    isOpen: boolean;
  };
  deliveryCity: string;
  memberCount: number;
  itemCount: number;
  total: number;
  placedOrderId: string | null;
  updatedAt: string;
}

export interface GroupMemberItemDto {
  id: string;
  dishId: string;
  dishName: string;
  cuisine: string;
  dietaryType: DietaryPreference;
  spiceLevel: SpiceLevel;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  specialInstructions: string | null;
  isAvailable: boolean;
}

export interface GroupMemberViewDto {
  id: string;
  role: GroupMemberRole;
  displayName: string;
  isSelf: boolean;
  contributionBudget: number | null;
  effectiveBudgetLimit: number | null;
  joinedAt: string;
  itemCount: number;
  subtotal: number;
  deliveryFeeShare: number;
  taxShare: number;
  totalShare: number;
  withinBudget: boolean;
  safetyAllowed: boolean;
  violationCount: number;
  hostSafeNotice: string | null;
  selfViolationMessages: string[];
  items: GroupMemberItemDto[];
}

export interface GroupOrderDetailDto {
  id: string;
  name: string;
  status: GroupOrderStatus;
  myRole: GroupMemberRole;
  myMemberId: string;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisines: string[];
    rating: number;
    openHours: string;
    isOpen: boolean;
  };
  delivery: {
    city: string;
    address: string | null;
  };
  groupBudgetLimit: number | null;
  withinGroupBudget: boolean;
  invite: {
    enabled: boolean;
    usable: boolean;
    reason: string | null;
    expiresAt: string | null;
    revokedAt: string | null;
  };
  pricing: {
    subtotal: number;
    deliveryFee: number;
    taxes: number;
    total: number;
  };
  readyForCheckout: boolean;
  blockingIssues: Array<{
    code: string;
    memberId?: string;
    displayName?: string;
    message: string;
  }>;
  members: GroupMemberViewDto[];
  combinedCart: Array<{
    dishId: string;
    dishName: string;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
    orderedBy: string[];
  }>;
  placedOrder: {
    id: string;
    orderNumber: string;
    status: OrderStatus;
    total: number;
  } | null;
  hasActiveConfirmation: boolean;
  activeConfirmationExpiresAt: string | null;
  sharedPrepDisclaimer: string;
  allergenDisclaimer: string;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
}

export interface GroupOrderPreviewDto {
  groupOrderId: string;
  confirmationId: string;
  expiresAt: string;
  ttlSeconds: number;
  restaurant: {
    id: string;
    name: string;
    city: string;
  };
  delivery: {
    city: string;
    address: string | null;
  };
  pricing: {
    subtotal: number;
    deliveryFee: number;
    taxes: number;
    total: number;
  };
  groupBudgetLimit: number | null;
  memberShares: Array<{
    memberId: string;
    displayName: string;
    role: GroupMemberRole;
    itemCount: number;
    subtotal: number;
    deliveryFeeShare: number;
    taxShare: number;
    totalShare: number;
  }>;
  eta: {
    distanceKm: number;
    prepTimeMinutes: number;
    travelTimeMinutes: number;
    totalEtaMinutes: number;
  };
  requiresHighValueAck: boolean;
  highValueThreshold: number;
  highValueAckToken: string | null;
  sharedPrepDisclaimer: string;
  allergenDisclaimer: string;
}

export interface GroupStreamEvent {
  type:
    | 'snapshot'
    | 'user_joined'
    | 'user_left'
    | 'cart_updated'
    | 'invite_updated'
    | 'confirmation_invalidated'
    | 'order_placed'
    | 'group_closed';
  groupOrderId: string;
  timestamp: string;
  actorDisplayName?: string;
  summary: string;
}

export type WeatherCategory = 'rainy' | 'hot' | 'cold' | 'pleasant';

export interface WeatherSnapshot {
  city: string;
  temperatureC: number;
  apparentTemperatureC: number;
  relativeHumidityPercent: number;
  precipitationMm: number;
  rainMm: number;
  weatherCode: number;
  windSpeedKmh: number;
  conditionLabel: string;
  category: WeatherCategory;
  observedAt: string;
  source: 'open-meteo';
  cached: boolean;
}

export interface WeatherRecommendationsResponse {
  city: string;
  weatherAvailable: boolean;
  fallbackReason: string | null;
  weather: WeatherSnapshot | null;
  headline: string;
  rationale: string;
  personalizedToProfile: boolean;
  dishes: TimeOfDayDishCard[];
}


