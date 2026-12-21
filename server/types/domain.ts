export type DietaryPreference = 'veg' | 'nonveg' | 'jain' | 'eggetarian';
export type SpiceLevel = 'mild' | 'medium' | 'spicy' | 'extra_spicy';
export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'CONFIRMED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  isEvalUser: boolean;
}

export interface UserProfileRecord {
  userId: string;
  city: string;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  dietaryPreference: DietaryPreference;
  allergens: string[];
  defaultBudget: number;
}

export interface ApiErrorBody {
  error: {
    code:
      | 'DATABASE_NOT_CONNECTED'
      | 'NOT_IMPLEMENTED'
      | 'UNAUTHORIZED'
      | 'FORBIDDEN'
      | 'VALIDATION_ERROR'
      | 'SAFETY_VIOLATION'
      | 'CONFIG_MISSING'
      | 'NOT_FOUND'
      | 'CONFLICT'
      | 'RESTAURANT_CLOSED'
      | 'RESTAURANT_SWITCH_REQUIRED'
      | 'HIGH_VALUE_ACK_REQUIRED'
      | 'CONFIRMATION_REQUIRED'
      | 'INVALID_STATE'
      | 'INTERNAL_ERROR';
    message: string;
    phase?: string;
    details?: unknown;
  };
}

export const REQUIRED_MCP_TOOLS = [
  'search_restaurants',
  'get_menu',
  'add_to_cart',
  'view_cart',
  'preview_order',
  'place_order',
  'track_order',
  'cancel_order',
] as const;

export type McpToolName = (typeof REQUIRED_MCP_TOOLS)[number];
