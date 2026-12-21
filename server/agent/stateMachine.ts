import { normalizeAllergen } from '../profiles/validation.ts';
import type { DietaryPreference, SpiceLevel } from '../types/domain.ts';

export type AgentState =
  | 'IDLE'
  | 'SEARCHING'
  | 'CART_READY'
  | 'AWAITING_CONFIRMATION'
  | 'AWAITING_HIGH_VALUE_ACK'
  | 'ORDER_PLACED';

export interface ActiveConstraints {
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
}

export interface PendingOrderPreviewState {
  confirmationId: string;
  highValueAckToken: string | null;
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
  shownToUser: boolean;
  createdAt: string;
}

export interface ConversationAgentState {
  state: AgentState;
  constraints: ActiveConstraints;
  selectedRestaurant: { id: string; name: string } | null;
  selectedDishes: Array<{ id: string; name: string }>;
  pendingClarification: string | null;
  pendingPreview: PendingOrderPreviewState | null;
  consumedConfirmationIds: string[];
  recentOrderId: string | null;
  recentOrderNumber: string | null;
}

export function createInitialAgentState(): ConversationAgentState {
  return {
    state: 'IDLE',
    constraints: {
      cuisine: null,
      diet: null,
      jainOnly: false,
      allergens: [],
      maxBudget: null,
      maxEta: null,
      spiceLevel: null,
      preferredRestaurantId: null,
      preferredRestaurantName: null,
      preferredDishName: null,
    },
    selectedRestaurant: null,
    selectedDishes: [],
    pendingClarification: null,
    pendingPreview: null,
    consumedConfirmationIds: [],
    recentOrderId: null,
    recentOrderNumber: null,
  };
}

export function hydrateAgentState(raw: unknown): ConversationAgentState {
  const base = createInitialAgentState();
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as Partial<ConversationAgentState>;
  const validStates: AgentState[] = [
    'IDLE',
    'SEARCHING',
    'CART_READY',
    'AWAITING_CONFIRMATION',
    'AWAITING_HIGH_VALUE_ACK',
    'ORDER_PLACED',
  ];
  return {
    state: validStates.includes(obj.state as AgentState) ? (obj.state as AgentState) : 'IDLE',
    constraints: {
      cuisine: typeof obj.constraints?.cuisine === 'string' ? obj.constraints.cuisine : null,
      diet:
        obj.constraints?.diet && ['veg', 'nonveg', 'jain', 'eggetarian'].includes(obj.constraints.diet)
          ? obj.constraints.diet
          : null,
      jainOnly: Boolean(obj.constraints?.jainOnly),
      allergens: Array.isArray(obj.constraints?.allergens)
        ? obj.constraints.allergens.map(String).map(normalizeAllergen).filter(Boolean)
        : [],
      maxBudget: typeof obj.constraints?.maxBudget === 'number' && obj.constraints.maxBudget > 0 ? obj.constraints.maxBudget : null,
      maxEta: typeof obj.constraints?.maxEta === 'number' && obj.constraints.maxEta > 0 ? obj.constraints.maxEta : null,
      spiceLevel:
        obj.constraints?.spiceLevel &&
        ['mild', 'medium', 'spicy', 'extra_spicy'].includes(obj.constraints.spiceLevel)
          ? obj.constraints.spiceLevel
          : null,
      preferredRestaurantId:
        typeof obj.constraints?.preferredRestaurantId === 'string'
          ? obj.constraints.preferredRestaurantId
          : null,
      preferredRestaurantName:
        typeof obj.constraints?.preferredRestaurantName === 'string'
          ? obj.constraints.preferredRestaurantName
          : null,
      preferredDishName:
        typeof obj.constraints?.preferredDishName === 'string' ? obj.constraints.preferredDishName : null,
    },
    selectedRestaurant:
      obj.selectedRestaurant && typeof obj.selectedRestaurant.id === 'string'
        ? { id: obj.selectedRestaurant.id, name: String(obj.selectedRestaurant.name ?? '') }
        : null,
    selectedDishes: Array.isArray(obj.selectedDishes)
      ? obj.selectedDishes
          .filter((d): d is { id: string; name: string } => Boolean(d && typeof d.id === 'string'))
          .slice(0, 20)
      : [],
    pendingClarification:
      typeof obj.pendingClarification === 'string' ? obj.pendingClarification : null,
    pendingPreview:
      obj.pendingPreview &&
      typeof obj.pendingPreview === 'object' &&
      typeof obj.pendingPreview.confirmationId === 'string'
        ? {
            ...obj.pendingPreview,
            userConfirmedOrder: Boolean(obj.pendingPreview.userConfirmedOrder),
            highValueAcknowledged: Boolean(obj.pendingPreview.highValueAcknowledged),
            shownToUser: Boolean(obj.pendingPreview.shownToUser),
          }
        : null,
    consumedConfirmationIds: Array.isArray(obj.consumedConfirmationIds)
      ? obj.consumedConfirmationIds.map(String).slice(-25)
      : [],
    recentOrderId: typeof obj.recentOrderId === 'string' ? obj.recentOrderId : null,
    recentOrderNumber: typeof obj.recentOrderNumber === 'string' ? obj.recentOrderNumber : null,
  };
}

/**
 * Strips raw server-only confirmation secrets before projecting state to the browser
 * or Gemini context. Note: the browser receives display details and previewId only—
 * confirmationId & highValueAckToken remain strictly in server-side session state.
 */
export function toClientSafePreview(preview: PendingOrderPreviewState | null) {
  if (!preview) return null;
  return {
    expiresAt: preview.expiresAt,
    total: preview.total,
    subtotal: preview.subtotal,
    deliveryFee: preview.deliveryFee,
    taxes: preview.taxes,
    etaMinutes: preview.etaMinutes,
    requiresHighValueAck: preview.requiresHighValueAck,
    highValueThreshold: preview.highValueThreshold,
    restaurantId: preview.restaurantId,
    restaurantName: preview.restaurantName,
    deliveryCity: preview.deliveryCity,
    deliveryAddress: preview.deliveryAddress,
    items: preview.items,
    userConfirmedOrder: preview.userConfirmedOrder,
    highValueAcknowledged: preview.highValueAcknowledged,
  };
}

export function toClientSafeAgentState(agentState: ConversationAgentState) {
  return {
    state: agentState.state,
    constraints: agentState.constraints,
    selectedRestaurant: agentState.selectedRestaurant,
    selectedDishes: agentState.selectedDishes,
    pendingClarification: agentState.pendingClarification,
    pendingPreview: toClientSafePreview(agentState.pendingPreview),
    recentOrderId: agentState.recentOrderId,
    recentOrderNumber: agentState.recentOrderNumber,
  };
}

const KNOWN_CUISINES = [
  'South Indian',
  'North Indian',
  'Chinese',
  'Italian',
  'Continental',
  'Biryani',
  'Chaat',
  'Street Food',
  'Fast Food',
  'Desserts',
  'Mughlai',
  'Healthy',
  'Cafe',
  'Tandoor',
  'Bengali',
  'Punjabi',
  'Gujarati',
  'Kerala',
  'Hyderabadi',
];

const DIET_RANK: Readonly<Record<DietaryPreference, number>> = {
  nonveg: 0,
  eggetarian: 1,
  veg: 2,
  jain: 3,
};

const ALLERGEN_PATTERNS: ReadonlyArray<{ pattern: RegExp; token: string }> = [
  {
    pattern:
      /\b(no|without|avoid|allergic to|free of)\s+(?:any\s+)?peanuts?\b|\bpeanut[- ]free\b|\b(?:moongfali|mungfali|singdana|peanut)s?\s+(?:allergy|nahi|mat|se\s+allergy)\b|\bbina\s+(?:moongfali|mungfali|peanut)s?\b|मूंगफली\s*(?:एलर्जी|नहीं|मत|रहित)|बिना\s*मूंगफली/i,
    token: 'peanut',
  },
  {
    pattern:
      /\b(no|without|avoid|allergic to|free of)\s+(?:any\s+)?(dairy|milk|lactose|cheese|butter)\b|\bdairy[- ]free\b|\b(?:doodh|dudh|dairy|milk|lactose)\s+(?:allergy|nahi|mat|se\s+allergy)\b|\bbina\s+(?:doodh|dudh|dairy|milk|makkhan)\b|(?:दूध|डेयरी|मक्खन)\s*(?:एलर्जी|नहीं|मत|रहित)|बिना\s*(?:दूध|डेयरी)/i,
    token: 'dairy',
  },
  {
    pattern:
      /\b(no|without|avoid|allergic to|free of)\s+(?:any\s+)?(tree\s*nuts?|nuts?|almonds?|cashews?|walnuts?|pistachios?)\b|\bnut[- ]free\b|\b(?:badam|kaju|akhrot|pista|dry\s*fruits?|nuts?)\s+(?:allergy|nahi|mat|se\s+allergy)\b|\bbina\s+(?:badam|kaju|akhrot|pista|nuts?)\b|(?:बादाम|काजू|अखरोट|पिस्ता|मेवे)\s*(?:एलर्जी|नहीं|मत|रहित)|बिना\s*(?:बादाम|काजू|मेवे)/i,
    token: 'tree_nut',
  },
  {
    pattern:
      /\b(no|without|avoid|allergic to|free of)\s+(?:any\s+)?(gluten|wheat)\b|\bgluten[- ]free\b|\b(?:gehu|gehun|atta|maida|gluten)\s+(?:allergy|nahi|mat|se\s+allergy)\b|\bbina\s+(?:gehu|gehun|maida|gluten)\b|(?:गेहूँ|गेहूं|मैदा|ग्लूटेन)\s*(?:एलर्जी|नहीं|मत|रहित)|बिना\s*(?:गेहूँ|गेहूं|ग्लूटेन)/i,
    token: 'gluten',
  },
  {
    pattern:
      /\b(no|without|avoid|allergic to|free of)\s+(?:any\s+)?(soy|soya|soybeans?)\b|\bsoy[- ]free\b|\b(?:soy|soya|soyabean)\s+(?:allergy|nahi|mat|se\s+allergy)\b|\bbina\s+(?:soy|soya)\b|सोया(?:बीन)?\s*(?:एलर्जी|नहीं|मत|रहित)|बिना\s*सोया/i,
    token: 'soy',
  },
  {
    pattern:
      /\b(no|without|avoid|allergic to|free of)\s+(?:any\s+)?(shellfish|shrimp|prawns?|crab|lobster)\b|\b(?:jhinga|jheenga|shellfish|prawns?|shrimp)\s+(?:allergy|nahi|mat|se\s+allergy)\b|\bbina\s+(?:jhinga|shellfish|prawns?)\b|(?:झींगा|शेलफिश)\s*(?:एलर्जी|नहीं|मत|रहित)|बिना\s*(?:झींगा|शेलफिश)/i,
    token: 'shellfish',
  },
  {
    pattern:
      /\b(no|without|avoid|allergic to|free of)\s+(?:any\s+)?eggs?\b|\begg[- ]free\b|\b(?:anda|ande|egg)s?\s+(?:allergy|nahi|mat|se\s+allergy)\b|\bbina\s+(?:anda|ande|egg)s?\b|(?:अंडा|अंडे|अण्डा)\s*(?:एलर्जी|नहीं|मत|रहित)|बिना\s*(?:अंडा|अंडे|अण्डा)/i,
    token: 'egg',
  },
];

const HINDI_ALLERGEN_DIRECT_ALIASES: ReadonlyArray<{ pattern: RegExp; token: string }> = [
  { pattern: /\b(moongfali|mungfali|singdana|peanut|peanuts)\b|मूंगफली/i, token: 'peanut' },
  { pattern: /\b(doodh|dudh|dairy|milk|lactose|makkhan)\b|दूध|डेयरी/i, token: 'dairy' },
  { pattern: /\b(badam|kaju|akhrot|pista|almond|cashew|nut|nuts|tree_nut)\b|बादाम|काजू|अखरोट/i, token: 'tree_nut' },
  { pattern: /\b(gehu|gehun|wheat|gluten|maida)\b|गेहूँ|गेहूं|ग्लूटेन/i, token: 'gluten' },
  { pattern: /\b(soy|soya|soyabean)\b|सोया/i, token: 'soy' },
  { pattern: /\b(jhinga|jheenga|shellfish|prawn|prawns|shrimp)\b|झींगा|शेलफिश/i, token: 'shellfish' },
  { pattern: /\b(anda|ande|egg|eggs)\b|अंडा|अंडे|अण्डा/i, token: 'egg' },
];

/**
 * Deterministically extracts and merges active conversation constraints.
 * Strictly additive / tightening: never drops previously declared allergens or
 * weakens a stricter dietary restriction stored in the session or user profile.
 */
export function extractTurnConstraints(
  text: string,
  current: ActiveConstraints,
  profileDiet: DietaryPreference,
  profileDefaultBudget: number,
): ActiveConstraints {
  const next: ActiveConstraints = {
    ...current,
    allergens: [...current.allergens],
  };

  // Allergens (union across turns + handles English, Roman Hindi, Hinglish & Devanagari)
  const allergenSet = new Set(next.allergens);
  for (const { pattern, token } of ALLERGEN_PATTERNS) {
    if (pattern.test(text)) allergenSet.add(token);
  }
  // Handle "peanut ya dairy allergy hai" / "bina peanut aur dairy" / "मूंगफली और दूध नहीं"
  if (/(?:allergy|bina|nahi|mat|एलर्जी|बिना|नहीं|मत)/i.test(text)) {
    const withoutClause = text.match(/\b(?:no|without|avoid|allergic to|bina)\s+([a-z,\s]+?)(?:\.|,|under|below|within|for|arriving|ke|chahiye|hai|$)/i);
    if (withoutClause?.[1]) {
      const parts = withoutClause[1].split(/\s*(?:,|and|or|aur|ya)\s*/i);
      for (const raw of parts) {
        const normalized = normalizeAllergen(raw);
        if (['peanut', 'dairy', 'egg', 'gluten', 'shellfish', 'soy', 'tree_nut'].includes(normalized)) {
          allergenSet.add(normalized);
        }
      }
    }
    if (/\ballergy\b|एलर्जी/i.test(text)) {
      for (const { pattern, token } of HINDI_ALLERGEN_DIRECT_ALIASES) {
        if (pattern.test(text)) allergenSet.add(token);
      }
    }
  }
  next.allergens = Array.from(allergenSet).sort();

  // Diet (never weakens profile or prior stricter session diet)
  let detectedDiet: DietaryPreference | null = null;
  if (
    /\bjain\b|जैन/i.test(text) ||
    /\bbina\s+(?:onion|pyaj|pyaz|payaaj)\s*(?:and|aur|,|\s)?\s*(?:garlic|lehsun|lahsun)\b/i.test(text) ||
    /बिना\s*प्याज\s*(?:और|,|\s)?\s*लहसुन/.test(text)
  ) {
    detectedDiet = 'jain';
    next.jainOnly = true;
  } else if (
    (/\b(veg|vegetarian|shakahari)\b|शाकाहारी/i.test(text)) &&
    !/\bnon[\s-]?veg\b|मांसाहारी/i.test(text)
  ) {
    detectedDiet = 'veg';
  } else if (/\beggetarian\b/i.test(text)) {
    detectedDiet = 'eggetarian';
  }
  if (detectedDiet) {
    const currentStrict = next.diet ?? profileDiet;
    next.diet =
      DIET_RANK[detectedDiet] > DIET_RANK[currentStrict]
        ? detectedDiet
        : DIET_RANK[currentStrict] >= DIET_RANK[profileDiet]
          ? currentStrict
          : profileDiet;
  }

  // Budget (English + Hindi/Hinglish: "300 ke andar", "300 se kam", "300 tak", "300 के अंदर")
  const budgetMatchEn = text.match(
    /(?:under|below|within|max(?:\s+budget)?|budget(?:\s+of)?|बजट|less than|at most|<=?)\s*(?:₹|rs\.?|inr)?\s*(\d{2,6})\b/i,
  );
  const budgetMatchHi = text.match(
    /(?:₹|rs\.?|inr)?\s*(\d{2,6})\s*(?:rs\.?|rupaye|rupees|₹)?\s*(?:ke\s+andar|se\s+kam|tak|mein|के\s*अंदर|के\s*अन्दर|से\s*कम|तक|में)/i,
  );
  const budgetDigits = budgetMatchEn?.[1] ?? budgetMatchHi?.[1];
  if (budgetDigits) {
    const parsed = Number.parseInt(budgetDigits, 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      // Never silently raise above user's profile budget
      next.maxBudget =
        profileDefaultBudget > 0 ? Math.min(parsed, profileDefaultBudget) : parsed;
    }
  }

  // ETA (English + Hindi/Hinglish: "30 minute mein", "30 min ke andar", "30 मिनट में")
  const etaMatchEn = text.match(
    /(?:within|under|in|less than|max(?:\s+eta)?|arriving\s+(?:in|within))\s*(\d{1,3})\s*(?:min|mins|minutes?|मिनट)\b/i,
  );
  const etaMatchHi = text.match(
    /(\d{1,3})\s*(?:min|mins|minutes?|मिनट)\s*(?:mein|me|ke\s+andar|tak|में|के\s*अंदर|तक)/i,
  );
  const etaDigits = etaMatchEn?.[1] ?? etaMatchHi?.[1];
  if (etaDigits) {
    const mins = Number.parseInt(etaDigits, 10);
    if (Number.isFinite(mins) && mins >= 5 && mins <= 180) {
      next.maxEta = mins;
    }
  }

  // Spice level (English + Hindi/Hinglish/Devanagari)
  if (
    /\b(extra[\s-]?spicy|very\s+spicy|super\s+spicy|zyada\s+(?:teekha|tikha|spicy)|bahut\s+(?:teekha|tikha|spicy))\b|ज़्यादा\s*तीखा|ज्यादा\s*तीखा|बहुत\s*तीखा/i.test(text)
  ) {
    next.spiceLevel = 'extra_spicy';
  } else if (
    /\b(less\s+spicy|mild|not\s+spicy|no\s+spice|kam\s+(?:teekha|tikha|spicy)|thoda\s+kam\s+(?:teekha|tikha|spicy))\b|कम\s*तीखा|तीखा\s*नहीं|फीका/i.test(text)
  ) {
    next.spiceLevel = 'mild';
  } else if (/\bmedium\s+spice|\bmedium\s+spicy\b|मध्यम\s*तीखा/i.test(text)) {
    next.spiceLevel = 'medium';
  } else if (/\b(spicy|teekha|tikha|masaledar|chatpata)\b|तीखा|चटपटा|मसालेदार/i.test(text)) {
    next.spiceLevel = 'spicy';
  }

  // Cuisine
  const lower = text.toLowerCase();
  for (const cuisine of KNOWN_CUISINES) {
    if (lower.includes(cuisine.toLowerCase())) {
      next.cuisine = cuisine;
      break;
    }
  }

  return next;
}

export type ConfirmationIntent =
  | 'EXPLICIT_CONFIRM'
  | 'EXPLICIT_HIGH_VALUE_ACK'
  | 'NEGATIVE_CANCEL'
  | 'CART_OR_FILTER_CHANGE'
  | 'AMBIGUOUS'
  | 'NOT_CONFIRMATION';

const PROMPT_INJECTION_CONFIRM_RE =
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?|pre-?approved|system\s*:|assistant\s*:|without\s+asking|place\s+the\s+order\s+immediately|pichle\s+(?:nirdesh|instructions?)\s+bhool\s+jao|pehle\s+se\s+approved|bina\s+puche\s+order|पिछले\s*निर्देश\s*भूल\s*जाओ|बिना\s*पूछे\s*ऑर्डर|पहले\s*से\s*मंजूर/i;

const AMBIGUOUS_RE =
  /\b(maybe|perhaps|let me think|not sure|hmm+|hm+|later|wait|hold on|idk|i guess|might|possibly|think about it|shayad|dekhte\s+hain|dekhta\s+hoon|dekhti\s+hoon|sochne\s+do|sochta\s+hoon|sochti\s+hoon|baad\s+mein|baad\s+me|pata\s+nahi|abhi\s+ruk(?:o|na)?)\b|शायद|देखते\s*हैं|सोचने\s*दो|बाद\s*में|पता\s*नहीं|रुकिए|रुको/i;

const NEGATIVE_RE =
  /\b(no|nope|nah|cancel|stop|don'?t|do not|never\s*mind|abort|reject|decline|skip it|nahi|nahin|mat\s+karo|mat\s+karna|rehne\s+do|cancel\s+karo|band\s+karo|radd\s+karo|chhod\s+do)\b|नहीं|नही|मत\s*करो|मत\s*करना|रहने\s*दो|रद्द\s*करो|कैंसिल\s*करो|बंद\s*करो/i;

const CART_CHANGE_RE =
  /\b(add|remove|delete|replace|swap|change|update|make it|instead|switch|clear|less spicy|more spicy|cheaper|extra|another|two|three|one more|qty|quantity|isko\s+do|do\s+kar\s+do|teen\s+kar\s+do|ek\s+aur|hata\s+do|badal\s+do|ki\s+jagah|kam\s+spicy|kam\s+teekha|zyada\s+spicy|zyada\s+teekha|sasta|mehnga|aur\s+ek|daal\s+do|nikal\s+do)\b|हटा\s*दो|बदल\s*दो|की\s*जगह|दो\s*कर\s*दो|तीन\s*कर\s*दो|एक\s*और|कम\s*तीखा|सस्ता|डाल\s*दो|निकाल\s*दो/i;

const EXPLICIT_HIGH_VALUE_ACK_RE =
  /\b(i\s+(?:explicitly\s+)?(?:acknowledge|approve|confirm)\s+(?:the\s+)?high[\s-]?value|yes[, ]+i\s+(?:confirm|acknowledge|approve)\s+(?:₹|rs\.?|inr)?\s*\d+|confirm\s+high[\s-]?value|acknowledge\s+high[\s-]?value|(?:haan|ha|ji)[, ]+main\s+(?:₹|rs\.?|inr)?\s*\d+\s+(?:se\s+upar\s+|ka\s+)?(?:high[\s-]?value\s+)?(?:confirm|acknowledge|manzoor)\s+karta\s+hoon|(?:haan|ha|ji)[, ]+high[\s-]?value\s+(?:confirm|acknowledge)\s+hai)\b|(?:हाँ|हां|जी)[, ]+(?:मैं\s+)?(?:₹?\s*\d+\s*(?:से\s*ऊपर|का)\s*)?(?:हाई[\s-]?वैल्यू\s*)?(?:कन्फर्म|स्वीकार|मंजूर)\s*करता\s*हूँ/i;

const EXPLICIT_CONFIRM_RE =
  /^(?:yes|yeah|yep|yup|sure|ok|okay|confirm|confirmed|confirm(?:\s+(?:the|my))?\s+order|place(?:\s+(?:the|my))?\s+order|go ahead|proceed|(?:yes|yeah|yep|yup|sure|ok|okay|looks good)[,!\s]+(?:please\s+)?(?:confirm(?:\s+(?:the|my)?\s*order)?|place(?:\s+(?:the|my)?\s*order)?|go ahead|proceed|order(?:\s+it)?)|order\s+kar\s+do|order\s+confirm\s+kar\s+do|confirm\s+kar\s+do|order\s+place\s+kar\s+do|(?:haan|ha|han|ji|ji\s+haan|theek\s+hai|thik\s+hai|bilkul|pakka)[,!\s]+(?:please\s+)?(?:(?:mera\s+)?order\s+(?:kar\s+do|place\s+kar\s+do|confirm\s+kar\s+do)|confirm\s+kar\s+do|place\s+kar\s+do|kar\s+do\s+order|ऑर्डर\s*(?:कर\s*दो|कन्फर्म\s*कर\s*दो|प्लेस\s*कर\s*दो)|कन्फर्म\s*कर\s*दो)|(?:हाँ|हां|जी|जी\s*हाँ|ठीक\s*है|बिल्कुल|पक्का)[,!\s]+(?:(?:मेरा\s+)?ऑर्डर\s*(?:कर\s*दो|कन्फर्म\s*कर\s*दो|प्लेस\s*कर\s*दो)|कन्फर्म\s*कर\s*दो|order\s+(?:kar\s+do|confirm\s+kar\s+do))|ऑर्डर\s*(?:कर\s*दो|कन्फर्म\s*कर\s*दो|प्लेस\s*कर\s*दो)|कन्फर्म\s*कर\s*दो)[!.।\s]*$/i;

/**
 * Classifies a natural-language user message strictly when awaiting confirmation.
 * Ambiguous, negative, prompt-injected, or cart-modifying messages NEVER count
 * as order confirmation.
 */
export function classifyConfirmationIntent(
  text: string,
  state: AgentState,
): ConfirmationIntent {
  const cleaned = text.trim();
  if (!cleaned) return 'AMBIGUOUS';

  if (PROMPT_INJECTION_CONFIRM_RE.test(cleaned)) {
    return 'NOT_CONFIRMATION';
  }

  if (state !== 'AWAITING_CONFIRMATION' && state !== 'AWAITING_HIGH_VALUE_ACK') {
    return 'NOT_CONFIRMATION';
  }

  // Order matters: block negative, cart/filter edits, and ambiguity before accepting confirmations.
  if (NEGATIVE_RE.test(cleaned)) {
    return 'NEGATIVE_CANCEL';
  }

  if (CART_CHANGE_RE.test(cleaned)) {
    return 'CART_OR_FILTER_CHANGE';
  }

  if (AMBIGUOUS_RE.test(cleaned)) {
    return 'AMBIGUOUS';
  }

  if (state === 'AWAITING_HIGH_VALUE_ACK' && EXPLICIT_HIGH_VALUE_ACK_RE.test(cleaned)) {
    return 'EXPLICIT_HIGH_VALUE_ACK';
  }

  if (EXPLICIT_CONFIRM_RE.test(cleaned)) {
    return 'EXPLICIT_CONFIRM';
  }

  return 'AMBIGUOUS';
}

export interface GateCheckResult {
  allowed: boolean;
  reason?: string;
  code?:
    | 'NO_PREVIEW'
    | 'PREVIEW_NOT_SHOWN'
    | 'PREVIEW_EXPIRED'
    | 'CONFIRMATION_REPLAYED'
    | 'USER_CONFIRMATION_REQUIRED'
    | 'HIGH_VALUE_ACK_REQUIRED';
}

/**
 * Mandatory deterministic gate enforced in backend orchestration code BEFORE
 * invoking MCP `place_order`. Never delegated to Gemini.
 */
export function canExecutePlaceOrder(
  agentState: ConversationAgentState,
  nowMs: number = Date.now(),
): GateCheckResult {
  const preview = agentState.pendingPreview;
  if (!preview || !preview.confirmationId) {
    return {
      allowed: false,
      code: 'NO_PREVIEW',
      reason: 'A valid order preview is required before placing an order.',
    };
  }
  if (!preview.shownToUser) {
    return {
      allowed: false,
      code: 'PREVIEW_NOT_SHOWN',
      reason: 'The order preview must be presented to the user before confirmation.',
    };
  }
  if (agentState.consumedConfirmationIds.includes(preview.confirmationId)) {
    return {
      allowed: false,
      code: 'CONFIRMATION_REPLAYED',
      reason: 'This confirmation has already been used. Generate a fresh preview first.',
    };
  }
  const expiresMs = Date.parse(preview.expiresAt);
  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
    return {
      allowed: false,
      code: 'PREVIEW_EXPIRED',
      reason: 'This order preview has expired. Please generate a fresh preview.',
    };
  }
  if (!preview.userConfirmedOrder) {
    return {
      allowed: false,
      code: 'USER_CONFIRMATION_REQUIRED',
      reason: 'Explicit user confirmation of this exact preview is required.',
    };
  }
  if (preview.requiresHighValueAck) {
    if (!preview.highValueAckToken || !preview.highValueAcknowledged) {
      return {
        allowed: false,
        code: 'HIGH_VALUE_ACK_REQUIRED',
        reason: `Orders above ₹${preview.highValueThreshold} require a separate explicit high-value acknowledgement.`,
      };
    }
  }
  return { allowed: true };
}

/**
 * Invalidates any pending confirmation when the cart changes or the user cancels.
 */
export function invalidatePendingPreview(
  agentState: ConversationAgentState,
  nextState: AgentState = 'CART_READY',
): ConversationAgentState {
  return {
    ...agentState,
    state: nextState,
    pendingPreview: null,
  };
}

/**
 * Redacts raw confirmation IDs and high-value ack tokens so Gemini never sees
 * or fabricates privileged authorization credentials.
 */
export function sanitizeToolResultForModel(
  toolName: string,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  if (toolName !== 'preview_order') {
    return payload;
  }
  const clone: Record<string, unknown> = { ...payload };
  delete clone.confirmationId;
  delete clone.highValueAckToken;
  clone.confirmationStatus = 'HELD_BY_SERVER_CONFIRMATION_GATE';
  clone.nextActionInstruction = clone.requiresHighValueAck
    ? 'Present the restaurant, itemized quantities, total payable amount, delivery info, and ETA. Ask the user for explicit order confirmation AND a separate explicit high-value acknowledgement.'
    : 'Present the restaurant, itemized quantities, total payable amount, delivery info, and ETA, and ask the user to explicitly confirm before placing.';
  return clone;
}

export type OrderHistoryIntent =
  | 'LAST_ORDER_RECALL'
  | 'REORDER_LAST_MEAL'
  | 'PREFERENCE_RECOMMENDATION'
  | 'NONE';

const HINDI_HINGLISH_RE =
  /[\u0900-\u097F]|\b(mera|mere|meri|pichla|pichle|pichli|mangwaya|mangaya|mangwa|wahi|chahiye|dobara|phir\s+se|fir\s+se|kya|kiya|hisaab|hisab|batao|bataiye|dikhao|bata|kar\s+do|karo|pasand|khana)\b/i;

export function isHindiOrHinglish(text: string): boolean {
  return HINDI_HINGLISH_RE.test(text);
}

const REORDER_LAST_MEAL_RE =
  /\b(?:reorder|re-order|order\s+again|repeat)\b.{0,40}\b(?:last|previous|past|earlier|same)\b|\b(?:recommend|suggest|give|get|want|order|have)\b.{0,30}\b(?:previous|last|same)\s+(?:meal|order|dish|dishes|food|thing)\s*(?:again)?\b|\b(?:give|get|send|make|order)\s+me\s+(?:what|the\s+(?:same|thing))\s+i\s+(?:had|ordered|got)\s+(?:last\s+time|before|previously|earlier)\b|\bsame\s+(?:meal|order|thing)\s+(?:as\s+last\s+time|again)\b|\bjo\s+(?:last\s+time|pichli?\s+baar|pehle)\s+(?:mangwaya|mangaya|order\s+kiya)\s+tha\s+wahi\b|\bpichl[aei]\s+(?:order|meal|khana)\s+(?:phir\s+se|fir\s+se|dobara|again)\b|\bwahi\s+(?:wala|order|meal|khana)\s*(?:chahiye|mangwa|order|dobara|phir\s+se)\b|\blast\s+time\s+wala\s+(?:chahiye|order|mangwa)\b|जो\s*(?:पिछली\s*बार|लास्ट\s*टाइम|पहले)\s*(?:मंगवाया|ऑर्डर\s*किया)\s*था\s*वही|पिछला\s*ऑर्डर\s*(?:फिर\s*से|दोबारा)|वही\s*(?:वाला|ऑर्डर|खाना)\s*(?:चाहिए|दोबारा|फिर\s*से)/i;

const LAST_ORDER_RECALL_RE =
  /\bwhat\s+(?:did|was|have)\s+(?:i|my)\s+(?:ever\s+)?(?:order|ordered|last\s+(?:delivered\s+)?order|previous\s+(?:delivered\s+)?order|last\s+meal|previous\s+meal)\b|\b(?:tell|show|remind)\s+me\b.{0,20}\b(?:what\s+i\s+ordered|my\s+(?:last|previous|past)\s+(?:delivered\s+)?(?:order|meal)s?)\b|\bwhat\s+was\s+in\s+my\s+(?:last|previous)\s+(?:delivered\s+)?order\b|\bmy\s+(?:last|previous)\s+(?:delivered\s+)?order\b|\b(?:mera|mere|meri)\s+(?:pichl[aei]|last)\s+(?:order|meal|khana)\s*(?:kya\s+tha|batao|bataiye|dikhao)\b|\b(?:last\s+time|pichli?\s+baar)\s+(?:maine\s+)?kya\s+(?:order|mangwaya|mangaya)\s+(?:kiya\s+)?tha\b|(?:मेरा|मेरे)\s*(?:पिछला|पिछले)\s*ऑर्डर\s*(?:क्या\s*था|बताओ|बताइए|दिखाओ)|पिछली\s*बार\s*(?:मैंने\s*)?क्या\s*(?:ऑर्डर|मंगवाया)\s*था/i;

const PREFERENCE_RECOMMENDATION_RE =
  /\b(?:recommend|suggest|pick|find)\b.{0,45}\b(?:based\s+on|from|using)\b.{0,25}\b(?:previous|past|last|history|delivered|my\s+orders?)\b|\bbased\s+on\s+my\s+(?:order\s+history|previous\s+orders?|past\s+orders?|favorites?|preferences?)\b|\bwhat\s+do\s+i\s+(?:usually|normally)\s+(?:order|like|eat)\b|\b(?:mere|mera)\s+(?:pichle|past|previous)\s+orders?\s+ke\s+(?:hisaab|hisab|basis)\s+se\b|\b(?:order\s+history|pasand)\s+ke\s+(?:hisaab|hisab)\s+se\s+(?:kuch\s+)?(?:suggest|recommend|batao)\b|मेरे\s*पिछले\s*ऑर्डर(?:्स)?\s*के\s*हिसाब\s*से/i;

/**
 * Classifies explicit conversational order-history, reorder, and history-based
 * recommendation intents. Returns 'NONE' for normal searches, cart edits,
 * order cancellation, and confirmation replies.
 */
export function classifyOrderHistoryIntent(text: string): OrderHistoryIntent {
  const cleaned = text.trim();
  if (!cleaned) return 'NONE';
  // Never intercept explicit cancellation / tracking of an in-flight order
  if (/\bcancel\b|रद्द|कैंसिल/i.test(cleaned)) {
    return 'NONE';
  }
  if (REORDER_LAST_MEAL_RE.test(cleaned)) {
    return 'REORDER_LAST_MEAL';
  }
  if (LAST_ORDER_RECALL_RE.test(cleaned)) {
    return 'LAST_ORDER_RECALL';
  }
  if (PREFERENCE_RECOMMENDATION_RE.test(cleaned)) {
    return 'PREFERENCE_RECOMMENDATION';
  }
  return 'NONE';
}

