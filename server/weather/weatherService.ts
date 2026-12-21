import { z } from 'zod';
import { CITY_FALLBACK_COORDINATES, normalizeCity } from '../profiles/validation.ts';
import type { SpiceLevel } from '../types/domain.ts';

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

export interface WeatherRecommendationGuidance {
  category: WeatherCategory;
  headline: string;
  rationale: string;
  preferredCuisines: string[];
  preferredSpiceLevels: SpiceLevel[];
  keywords: string[];
}

export type WeatherFetchResult =
  | {
      available: true;
      weather: WeatherSnapshot;
      guidance: WeatherRecommendationGuidance;
    }
  | {
      available: false;
      reason: string;
      weather: null;
      guidance: null;
    };

const WEATHER_CACHE_TTL_MS = 15 * 60 * 1000;
const WEATHER_TIMEOUT_MS = 4000;

/**
 * Strict schema for Open-Meteo `/v1/forecast` current weather response.
 * External API payloads are treated strictly as untrusted data.
 */
export const openMeteoResponseSchema = z.object({
  latitude: z.number().finite(),
  longitude: z.number().finite(),
  current: z.object({
    time: z.string().min(1).max(64),
    temperature_2m: z.number().finite().min(-50).max(65),
    relative_humidity_2m: z.number().finite().min(0).max(100),
    apparent_temperature: z.number().finite().min(-60).max(75),
    precipitation: z.number().finite().min(0).max(500),
    rain: z.number().finite().min(0).max(500).optional().default(0),
    weather_code: z.number().int().min(0).max(99),
    wind_speed_10m: z.number().finite().min(0).max(300),
  }),
});

interface CacheEntry {
  snapshot: WeatherSnapshot;
  guidance: WeatherRecommendationGuidance;
  expiresAtMs: number;
}

const weatherCache = new Map<string, CacheEntry>();

export function clearWeatherCache(): void {
  weatherCache.clear();
}

export function describeWmoWeatherCode(code: number): string {
  if (code === 0) return 'Clear sky';
  if (code === 1) return 'Mainly clear';
  if (code === 2) return 'Partly cloudy';
  if (code === 3) return 'Overcast';
  if (code === 45 || code === 48) return 'Foggy';
  if (code >= 51 && code <= 57) return 'Light drizzle';
  if (code >= 61 && code <= 65) return 'Rain';
  if (code === 66 || code === 67) return 'Freezing rain';
  if (code >= 71 && code <= 77) return 'Snow';
  if (code >= 80 && code <= 82) return 'Rain showers';
  if (code === 85 || code === 86) return 'Snow showers';
  if (code >= 95 && code <= 99) return 'Thunderstorm';
  return 'Mild conditions';
}

export function classifyWeatherCategory(input: {
  weatherCode: number;
  temperatureC: number;
  precipitationMm: number;
  rainMm: number;
}): WeatherCategory {
  const isRainCode =
    (input.weatherCode >= 51 && input.weatherCode <= 67) ||
    (input.weatherCode >= 80 && input.weatherCode <= 82) ||
    (input.weatherCode >= 95 && input.weatherCode <= 99);

  if (isRainCode || input.precipitationMm >= 0.3 || input.rainMm >= 0.3) {
    return 'rainy';
  }
  if (input.temperatureC >= 31) {
    return 'hot';
  }
  if (input.temperatureC <= 18) {
    return 'cold';
  }
  return 'pleasant';
}

export function buildWeatherGuidance(
  category: WeatherCategory,
  temperatureC: number,
  city: string,
): WeatherRecommendationGuidance {
  const rounded = Math.round(temperatureC);
  switch (category) {
    case 'rainy':
      return {
        category,
        headline: `Rainy in ${city} (${rounded}°C) — warm comfort picks`,
        rationale:
          'Cozy, hot dishes like soups, noodles, pakoras, biryani, and spiced curries pair well with wet weather.',
        preferredCuisines: ['North Indian', 'Chinese', 'South Indian', 'Street Food', 'Biryani'],
        preferredSpiceLevels: ['medium', 'spicy'],
        keywords: ['soup', 'noodle', 'masala', 'pakora', 'biryani', 'khichdi', 'dal', 'chai'],
      };
    case 'hot':
      return {
        category,
        headline: `Warm day in ${city} (${rounded}°C) — cool, light picks`,
        rationale:
          'Lighter meals, fresh bowls, raita, chaat, salads, and cooling drinks help beat the heat.',
        preferredCuisines: ['Healthy', 'Salads', 'South Indian', 'Beverages', 'Continental'],
        preferredSpiceLevels: ['mild', 'medium'],
        keywords: ['salad', 'bowl', 'idli', 'dosa', 'lassi', 'juice', 'curd', 'wrap', 'shake'],
      };
    case 'cold':
      return {
        category,
        headline: `Cool weather in ${city} (${rounded}°C) — hearty warm bowls`,
        rationale:
          'Steaming curries, ramen, thalis, tandoori dishes, and comforting rice bowls hit the spot when it is chilly.',
        preferredCuisines: ['North Indian', 'Mughlai', 'Chinese', 'Biryani', 'Tibetan'],
        preferredSpiceLevels: ['medium', 'spicy'],
        keywords: ['soup', 'ramen', 'curry', 'paneer', 'dal', 'biryani', 'thali', 'noodle'],
      };
    case 'pleasant':
    default:
      return {
        category: 'pleasant',
        headline: `Pleasant in ${city} (${rounded}°C) — crowd-favorite picks`,
        rationale:
          'Great weather for top-rated local favorites across cuisines inside your safety preferences.',
        preferredCuisines: ['North Indian', 'South Indian', 'Italian', 'Chinese', 'Biryani'],
        preferredSpiceLevels: ['mild', 'medium'],
        keywords: [],
      };
  }
}

export async function getWeatherForCity(
  rawCity: string,
  options?: {
    fetchImpl?: typeof fetch;
    nowMs?: number;
    bypassCache?: boolean;
  },
): Promise<WeatherFetchResult> {
  const canonicalCity = normalizeCity(rawCity);
  if (!canonicalCity) {
    return {
      available: false,
      reason: `No weather coordinates configured for "${rawCity}".`,
      weather: null,
      guidance: null,
    };
  }

  const coords = CITY_FALLBACK_COORDINATES[canonicalCity];
  if (!coords) {
    return {
      available: false,
      reason: `No weather coordinates configured for ${canonicalCity}.`,
      weather: null,
      guidance: null,
    };
  }

  const nowMs = options?.nowMs ?? Date.now();
  const cacheKey = canonicalCity.toLowerCase();
  if (!options?.bypassCache) {
    const cached = weatherCache.get(cacheKey);
    if (cached && cached.expiresAtMs > nowMs) {
      return {
        available: true,
        weather: { ...cached.snapshot, cached: true },
        guidance: cached.guidance,
      };
    }
  }

  const url = new URL('https://api.open-meteo.com/v1/forecast');
  url.searchParams.set('latitude', String(coords.latitude));
  url.searchParams.set('longitude', String(coords.longitude));
  url.searchParams.set(
    'current',
    'temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,rain,weather_code,wind_speed_10m',
  );
  url.searchParams.set('timezone', 'Asia/Kolkata');

  const fetchImpl = options?.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), WEATHER_TIMEOUT_MS);

  try {
    const response = await fetchImpl(url.toString(), {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) {
      return {
        available: false,
        reason: `Weather service returned HTTP ${response.status}.`,
        weather: null,
        guidance: null,
      };
    }

    const json: unknown = await response.json();
    const parsed = openMeteoResponseSchema.safeParse(json);
    if (!parsed.success) {
      return {
        available: false,
        reason: 'Weather response failed validation.',
        weather: null,
        guidance: null,
      };
    }

    const current = parsed.data.current;
    const category = classifyWeatherCategory({
      weatherCode: current.weather_code,
      temperatureC: current.temperature_2m,
      precipitationMm: current.precipitation,
      rainMm: current.rain,
    });
    const snapshot: WeatherSnapshot = {
      city: canonicalCity,
      temperatureC: Number(current.temperature_2m.toFixed(1)),
      apparentTemperatureC: Number(current.apparent_temperature.toFixed(1)),
      relativeHumidityPercent: Math.round(current.relative_humidity_2m),
      precipitationMm: Number(current.precipitation.toFixed(1)),
      rainMm: Number(current.rain.toFixed(1)),
      weatherCode: current.weather_code,
      windSpeedKmh: Number(current.wind_speed_10m.toFixed(1)),
      conditionLabel: describeWmoWeatherCode(current.weather_code),
      category,
      observedAt: current.time,
      source: 'open-meteo',
      cached: false,
    };
    const guidance = buildWeatherGuidance(category, snapshot.temperatureC, canonicalCity);

    if (!options?.bypassCache) {
      weatherCache.set(cacheKey, {
        snapshot,
        guidance,
        expiresAtMs: nowMs + WEATHER_CACHE_TTL_MS,
      });
    }

    return {
      available: true,
      weather: snapshot,
      guidance,
    };
  } catch (err: unknown) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    return {
      available: false,
      reason: isAbort
        ? 'Weather service request timed out.'
        : 'Weather service is currently unreachable.',
      weather: null,
      guidance: null,
    };
  } finally {
    clearTimeout(timer);
  }
}
