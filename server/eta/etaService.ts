import { env } from '../config/env.ts';
import { CITY_FALLBACK_COORDINATES, normalizeCity } from '../profiles/validation.ts';

export interface EtaBreakdown {
  distanceKm: number;
  prepTimeMinutes: number;
  travelTimeMinutes: number;
  totalEtaMinutes: number;
  coordinateSource: 'profile' | 'city_centroid_fallback';
  speedKmh: number;
}

const EARTH_RADIUS_KM = 6371;
const MIN_TRAVEL_MINUTES = 5;
const EXTRA_ITEM_PREP_BUFFER_MIN = 2;
const MAX_PREP_BUFFER_MIN = 10;

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Computes great-circle distance in kilometers using the Haversine formula.
 */
export function haversineDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number,
): number {
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Number((EARTH_RADIUS_KM * c).toFixed(3));
}

export function resolveUserCoordinates(input: {
  city: string;
  latitude?: number | null;
  longitude?: number | null;
}): { latitude: number; longitude: number; source: 'profile' | 'city_centroid_fallback' } {
  if (
    typeof input.latitude === 'number' &&
    typeof input.longitude === 'number' &&
    Number.isFinite(input.latitude) &&
    Number.isFinite(input.longitude)
  ) {
    return {
      latitude: input.latitude,
      longitude: input.longitude,
      source: 'profile',
    };
  }

  const canonicalCity = normalizeCity(input.city);
  const fallback = canonicalCity ? CITY_FALLBACK_COORDINATES[canonicalCity] : null;
  if (!fallback) {
    return {
      latitude: CITY_FALLBACK_COORDINATES.Bengaluru.latitude,
      longitude: CITY_FALLBACK_COORDINATES.Bengaluru.longitude,
      source: 'city_centroid_fallback',
    };
  }
  return {
    latitude: fallback.latitude,
    longitude: fallback.longitude,
    source: 'city_centroid_fallback',
  };
}

/**
 * Deterministic multi-item preparation time model (same restaurant):
 *   prepTimeMinutes = max(item.prepTimeMinutes) + min(10, max(0, totalUnits - 1) * 2)
 * Kitchen prepares items in parallel anchored by the longest dish, adding a
 * 2-minute batching buffer per additional unit capped at 10 minutes.
 */
export function calculateCartPrepMinutes(items: Array<{ prepTimeMinutes: number; quantity: number }>): number {
  if (items.length === 0) return 0;
  const maxDishPrep = Math.max(...items.map((item) => item.prepTimeMinutes));
  const totalUnits = items.reduce((sum, item) => sum + item.quantity, 0);
  const batchBuffer = Math.min(
    MAX_PREP_BUFFER_MIN,
    Math.max(0, totalUnits - 1) * EXTRA_ITEM_PREP_BUFFER_MIN,
  );
  return maxDishPrep + batchBuffer;
}

export function calculateDeliveryEta(input: {
  restaurantLat: number | null;
  restaurantLng: number | null;
  userCity: string;
  userLat?: number | null;
  userLng?: number | null;
  prepTimeMinutes: number;
  speedKmh?: number;
}): EtaBreakdown {
  const speedKmh = input.speedKmh ?? env.ETA_SPEED_KMH;
  const userCoords = resolveUserCoordinates({
    city: input.userCity,
    latitude: input.userLat,
    longitude: input.userLng,
  });

  const restLat = input.restaurantLat ?? userCoords.latitude;
  const restLng = input.restaurantLng ?? userCoords.longitude;
  const distanceKm = haversineDistanceKm(restLat, restLng, userCoords.latitude, userCoords.longitude);
  const travelTimeMinutes = Math.max(MIN_TRAVEL_MINUTES, Math.ceil((distanceKm / speedKmh) * 60));

  return {
    distanceKm,
    prepTimeMinutes: input.prepTimeMinutes,
    travelTimeMinutes,
    totalEtaMinutes: input.prepTimeMinutes + travelTimeMinutes,
    coordinateSource: userCoords.source,
    speedKmh,
  };
}
