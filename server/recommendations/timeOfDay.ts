export type MealSlot =
  | 'breakfast'
  | 'lunch'
  | 'evening_snacks'
  | 'dinner'
  | 'late_night';

export interface MealSlotConfig {
  slot: MealSlot;
  label: string;
  greetingPrefix: string;
  subtitle: string;
  hour: number;
  timezone: string;
  preferredCuisines: string[];
  preferredSpiceLevels: Array<'mild' | 'medium' | 'spicy' | 'extra_spicy'>;
  maxEta: number;
  suggestedPrompts: Array<{ title: string; prompt: string }>;
}

const DEFAULT_TIMEZONE = 'Asia/Kolkata';

const SLOT_DEFINITIONS: Readonly<
  Record<
    MealSlot,
    Omit<MealSlotConfig, 'hour' | 'timezone'>
  >
> = {
  breakfast: {
    slot: 'breakfast',
    label: 'Breakfast',
    greetingPrefix: 'Good morning',
    subtitle: 'Fresh morning picks from open kitchens near you.',
    preferredCuisines: ['South Indian', 'Cafe', 'Healthy', 'Gujarati'],
    preferredSpiceLevels: ['mild', 'medium'],
    maxEta: 35,
    suggestedPrompts: [
      { title: 'Light breakfast under ₹250', prompt: 'Suggest a light breakfast under ₹250.' },
      { title: 'South Indian under 30 min', prompt: 'South Indian breakfast within 30 minutes.' },
    ],
  },
  lunch: {
    slot: 'lunch',
    label: 'Lunch',
    greetingPrefix: 'Good afternoon',
    subtitle: 'Filling midday meals from open restaurants.',
    preferredCuisines: ['North Indian', 'South Indian', 'Biryani', 'Healthy', 'Punjabi'],
    preferredSpiceLevels: ['medium', 'spicy'],
    maxEta: 40,
    suggestedPrompts: [
      { title: 'Quick lunch under ₹300', prompt: 'Quick lunch under ₹300.' },
      { title: 'Jain thali ya lunch', prompt: 'Mujhe Jain lunch chahiye 35 minute mein.' },
    ],
  },
  evening_snacks: {
    slot: 'evening_snacks',
    label: 'Evening snacks',
    greetingPrefix: 'Good evening',
    subtitle: 'Warm chai-time bites and quick plates open right now.',
    preferredCuisines: ['Chaat', 'Street Food', 'Cafe', 'Fast Food', 'Chinese'],
    preferredSpiceLevels: ['medium', 'spicy'],
    maxEta: 35,
    suggestedPrompts: [
      { title: 'Chatpata snack under ₹220', prompt: 'Kuch chatpata veg snack under ₹220.' },
      { title: 'Mild cafe bite', prompt: 'Something mild from a cafe under ₹300.' },
    ],
  },
  dinner: {
    slot: 'dinner',
    label: 'Dinner',
    greetingPrefix: 'Good evening',
    subtitle: 'Tonight’s safest, fastest dinner picks from open kitchens.',
    preferredCuisines: ['North Indian', 'Mughlai', 'Biryani', 'Tandoor', 'Italian', 'Chinese'],
    preferredSpiceLevels: ['medium', 'spicy'],
    maxEta: 45,
    suggestedPrompts: [
      { title: 'Spicy dinner under ₹350', prompt: 'Bhai kuch spicy veg dinner 350 ke andar.' },
      { title: 'Jain dinner within 30 min', prompt: 'Jain dinner within 30 minutes.' },
    ],
  },
  late_night: {
    slot: 'late_night',
    label: 'Late-night cravings',
    greetingPrefix: 'Still up',
    subtitle: 'Late-night open spots ready for fast delivery.',
    preferredCuisines: ['Fast Food', 'Biryani', 'Chinese', 'Street Food', 'North Indian'],
    preferredSpiceLevels: ['medium', 'spicy', 'extra_spicy'],
    maxEta: 40,
    suggestedPrompts: [
      { title: 'Late-night bite under ₹300', prompt: 'Something tasty open right now under ₹300.' },
      { title: 'Mild comfort meal', prompt: 'Comforting mild dinner under ₹350.' },
    ],
  },
};

export function sanitizeTimezone(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return DEFAULT_TIMEZONE;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64) return DEFAULT_TIMEZONE;
  try {
    new Intl.DateTimeFormat('en-IN', { timeZone: trimmed });
    return trimmed;
  } catch {
    return DEFAULT_TIMEZONE;
  }
}

export function getLocalHourAndMinute(
  now: Date = new Date(),
  timezone: string = DEFAULT_TIMEZONE,
): { hour: number; minute: number; timezone: string } {
  const safeTz = sanitizeTimezone(timezone);
  const formatter = new Intl.DateTimeFormat('en-IN', {
    timeZone: safeTz,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = formatter.formatToParts(now);
  const rawHour = Number.parseInt(parts.find((p) => p.type === 'hour')?.value ?? '12', 10);
  const rawMinute = Number.parseInt(parts.find((p) => p.type === 'minute')?.value ?? '0', 10);
  const hour = Number.isFinite(rawHour) ? rawHour % 24 : 12;
  const minute = Number.isFinite(rawMinute) ? rawMinute : 0;
  return { hour, minute, timezone: safeTz };
}

export function resolveMealSlot(
  now: Date = new Date(),
  timezone: string = DEFAULT_TIMEZONE,
): MealSlotConfig {
  const { hour, minute, timezone: safeTz } = getLocalHourAndMinute(now, timezone);
  const totalMinutes = hour * 60 + minute;

  let slot: MealSlot;
  if (totalMinutes >= 5 * 60 && totalMinutes < 11 * 60) {
    slot = 'breakfast';
  } else if (totalMinutes >= 11 * 60 && totalMinutes < 15 * 60 + 30) {
    slot = 'lunch';
  } else if (totalMinutes >= 15 * 60 + 30 && totalMinutes < 19 * 60) {
    slot = 'evening_snacks';
  } else if (totalMinutes >= 19 * 60 && totalMinutes < 23 * 60) {
    slot = 'dinner';
  } else {
    slot = 'late_night';
  }

  return {
    ...SLOT_DEFINITIONS[slot],
    hour,
    timezone: safeTz,
  };
}

export function buildPersonalizedGreeting(
  config: MealSlotConfig,
  fullName?: string | null,
): string {
  const first = fullName?.trim().split(/\s+/)[0];
  if (!first) return 'What sounds good right now?';
  if (config.slot === 'late_night') return `${config.greetingPrefix}, ${first}?`;
  return `${config.greetingPrefix}, ${first}.`;
}
