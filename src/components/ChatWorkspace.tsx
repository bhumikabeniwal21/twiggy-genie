import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  ArrowUp,
  ArrowUpRight,
  ArrowDown,
  AlertCircle,
  Utensils,
  Square,
  LogIn,
  Ban,
  ShieldCheck,
  History,
  ReceiptText,
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  Clock,
  RotateCcw,
  CloudRain,
  Sun,
  Snowflake,
  CloudSun,
} from 'lucide-react';
import { ToolActivityPanel } from './ToolActivityPanel.tsx';
import { OrderConfirmationCard } from './OrderConfirmationCard.tsx';
import { OrderTrackingTimeline } from './OrderTrackingTimeline.tsx';
import { DishRecommendationCard } from './DishRecommendationCard.tsx';
import {
  createSpeechRecognition,
  getVoiceSupport,
  mapSpeechErrorMessage,
  mergeTranscriptDraft,
  speakText,
  stopSpeaking,
  type SpeechRecognitionLike,
  type VoiceRecognitionLocale,
} from '../lib/voice.ts';
import type {
  AuthenticatedUser,
  ChatActionType,
  ChatSessionSummary,
  ChatTurn,
  ClientSafeAgentState,
  HealthReadiness,
  OrderDto,
  PersonalizedRecommendationsResponse,
  RecommendationDishCard,
  TimeOfDayRecommendationsResponse,
  ToolCallTraceEntry,
  UserProfileView,
  WeatherRecommendationsResponse,
} from '../shared/types.ts';

interface ChatWorkspaceProps {
  user: AuthenticatedUser | null;
  profile: UserProfileView | null;
  chatSessions: ChatSessionSummary[];
  orders: OrderDto[];
  turns: ChatTurn[];
  toolTrace: ToolCallTraceEntry[];
  agentState: ClientSafeAgentState | null;
  recentOrder: OrderDto | null;
  health: HealthReadiness | null;
  timeOfDay: TimeOfDayRecommendationsResponse | null;
  weatherRecommendations: WeatherRecommendationsResponse | null;
  personalized: PersonalizedRecommendationsResponse | null;
  personalizationEnabled: boolean;
  isSending: boolean;
  isAddingDishId: string | null;
  isCancellingOrder: boolean;
  chatError: string | null;
  onSendPrompt: (prompt: string) => Promise<void>;
  onStopStream: () => void;
  onChatAction: (action: ChatActionType) => Promise<void>;
  onAddRecommendation: (item: RecommendationDishCard) => void;
  onSelectSession: (sessionId: string) => void;
  onCancelOrder: (orderId: string) => void;
  onOpenProfile: () => void;
  onOpenAuth: () => void;
  onOpenOrders: () => void;
}

const WELCOME_HERO_IMAGE = '/src/assets/images/twiggy_genie_welcome_spread_1797867021358.jpg';

const SUGGESTED_PROMPTS = [
  {
    title: 'Spicy veg 300 ke andar',
    prompt: 'Bhai kuch spicy veg mangwa do 300 ke andar.',
  },
  {
    title: 'Jain dinner within 30 minutes',
    prompt: 'Mujhe Jain khana chahiye bina onion garlic ke, 30 minute mein.',
  },
  {
    title: 'Peanut allergy hai, safe picks',
    prompt: 'Peanut allergy hai, kuch safe suggest karo.',
  },
  {
    title: 'High-protein vegetarian lunch',
    prompt: 'High-protein vegetarian lunch.',
  },
  {
    title: 'Surprise me within my budget',
    prompt: 'Surprise me within my budget.',
  },
  {
    title: 'Mera order kahan tak pahuncha?',
    prompt: 'Mera order kahan tak pahuncha?',
  },
];

function getFallbackGreeting(fullName?: string): string {
  const formatter = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    hour12: false,
  });
  const hour = Number.parseInt(formatter.format(new Date()), 10) % 24;
  const timeWord =
    hour >= 5 && hour < 11
      ? 'Good morning'
      : hour >= 11 && hour < 15
        ? 'Good afternoon'
        : hour >= 15 && hour < 23
          ? 'Good evening'
          : 'Still up';
  const first = fullName?.trim().split(/\s+/)[0];
  if (!first) return 'What sounds good right now?';
  return timeWord === 'Still up' ? `${timeWord}, ${first}?` : `${timeWord}, ${first}.`;
}

function renderInlineBold(line: string, keyPrefix: string): ReactNode[] {
  const parts = line.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={`${keyPrefix}-${idx}`} className="font-semibold text-[#1F1A17]">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <span key={`${keyPrefix}-${idx}`}>{part}</span>;
  });
}

function renderFormattedText(text: string): ReactNode {
  const lines = text.split('\n');
  const blocks: ReactNode[] = [];
  let listItems: string[] = [];

  const flushList = (key: string) => {
    if (listItems.length === 0) return;
    blocks.push(
      <ul key={key} className="list-disc pl-5 space-y-1 my-1.5">
        {listItems.map((item, idx) => (
          <li key={`${key}-li-${idx}`}>{renderInlineBold(item, `${key}-li-${idx}`)}</li>
        ))}
      </ul>,
    );
    listItems = [];
  };

  lines.forEach((rawLine, index) => {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
      listItems.push(trimmed.slice(2));
      return;
    }
    flushList(`list-${index}`);
    if (!trimmed) {
      blocks.push(<div key={`sp-${index}`} className="h-2" />);
      return;
    }
    blocks.push(
      <p key={`p-${index}`} className="leading-relaxed">
        {renderInlineBold(rawLine, `p-${index}`)}
      </p>,
    );
  });

  flushList('list-end');
  return <div className="space-y-1">{blocks}</div>;
}

export function ChatWorkspace({
  user,
  profile,
  chatSessions,
  orders,
  turns,
  toolTrace,
  agentState,
  recentOrder,
  health,
  timeOfDay,
  weatherRecommendations,
  personalized,
  personalizationEnabled,
  isSending,
  isAddingDishId,
  isCancellingOrder,
  chatError,
  onSendPrompt,
  onStopStream,
  onChatAction,
  onAddRecommendation,
  onSelectSession,
  onCancelOrder,
  onOpenProfile,
  onOpenAuth,
  onOpenOrders,
}: ChatWorkspaceProps) {
  const [draft, setDraft] = useState('');
  const [heroImageFailed, setHeroImageFailed] = useState(false);
  const [showJumpButton, setShowJumpButton] = useState(false);

  // Voice ordering (browser-native Web Speech APIs; never auto-submits or auto-confirms)
  const [voiceSupport, setVoiceSupport] = useState(() => ({ sttSupported: false, ttsSupported: false }));
  const [voiceLocale, setVoiceLocale] = useState<VoiceRecognitionLocale>('en-IN');
  const [isListening, setIsListening] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [ttsEnabled, setTtsEnabled] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const draftBaseRef = useRef('');
  const lastSpokenTurnIdRef = useRef<string | null>(null);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef(true);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setVoiceSupport(getVoiceSupport());
    return () => {
      try {
        recognitionRef.current?.abort();
      } catch {
        // Ignore cleanup errors
      }
      stopSpeaking();
    };
  }, []);

  // Read completed Genie responses aloud when voice playback is enabled.
  useEffect(() => {
    if (!ttsEnabled || !voiceSupport.ttsSupported) return;
    const latest = turns[turns.length - 1];
    if (!latest || latest.role !== 'assistant' || latest.streaming || !latest.content.trim()) {
      return;
    }
    if (lastSpokenTurnIdRef.current === latest.id) return;
    lastSpokenTurnIdRef.current = latest.id;
    setIsSpeaking(true);
    const started = speakText(latest.content, voiceLocale, () => setIsSpeaking(false));
    if (!started) setIsSpeaking(false);
  }, [turns, ttsEnabled, voiceSupport.ttsSupported, voiceLocale]);

  const stopVoiceListening = () => {
    try {
      recognitionRef.current?.stop();
    } catch {
      // Ignore stop errors
    }
    setIsListening(false);
    setInterimTranscript('');
  };

  const toggleVoiceListening = () => {
    setVoiceError(null);
    if (!voiceSupport.sttSupported) {
      setVoiceError(
        'Voice recognition is not supported in this browser. Try Chrome or Edge, or type your request below.',
      );
      return;
    }
    if (isListening) {
      stopVoiceListening();
      return;
    }

    const recognition = createSpeechRecognition(voiceLocale);
    if (!recognition) {
      setVoiceError('Could not start browser speech recognition. Please type your request below.');
      return;
    }

    recognitionRef.current = recognition;
    draftBaseRef.current = draft;
    setInterimTranscript('');

    recognition.onstart = () => {
      setIsListening(true);
      setVoiceError(null);
    };

    recognition.onresult = (event) => {
      let finalChunk = '';
      let interimChunk = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const res = event.results[i];
        const transcript = res?.[0]?.transcript ?? '';
        if (res?.isFinal) finalChunk += transcript;
        else interimChunk += transcript;
      }
      if (finalChunk.trim()) {
        const merged = mergeTranscriptDraft(draftBaseRef.current, finalChunk);
        draftBaseRef.current = merged;
        setDraft(merged);
      }
      setInterimTranscript(interimChunk.trim());
    };

    recognition.onerror = (event) => {
      setVoiceError(mapSpeechErrorMessage(event.error));
      setIsListening(false);
      setInterimTranscript('');
    };

    recognition.onend = () => {
      setIsListening(false);
      setInterimTranscript('');
      inputRef.current?.focus();
    };

    try {
      recognition.start();
    } catch {
      setVoiceError(
        'Microphone could not start. Check browser permissions (embedded iframes may block mic access) or type directly.',
      );
      setIsListening(false);
    }
  };

  const toggleTts = () => {
    if (!voiceSupport.ttsSupported) {
      setVoiceError('Voice playback is not supported in this browser.');
      return;
    }
    setVoiceError(null);
    if (ttsEnabled) {
      stopSpeaking();
      setIsSpeaking(false);
      setTtsEnabled(false);
    } else {
      setTtsEnabled(true);
      // Avoid retroactively reading older messages on toggle
      const latest = turns[turns.length - 1];
      lastSpokenTurnIdRef.current = latest?.id ?? null;
    }
  };

  const handleScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom < 120;
    isNearBottomRef.current = nearBottom;
    if (nearBottom && showJumpButton) {
      setShowJumpButton(false);
    }
  };

  useEffect(() => {
    if (isNearBottomRef.current) {
      bottomRef.current?.scrollIntoView({ behavior: isSending ? 'auto' : 'smooth', block: 'end' });
    } else if (turns.length > 0) {
      setShowJumpButton(true);
    }
  }, [
    turns.length,
    turns[turns.length - 1]?.content,
    turns[turns.length - 1]?.recommendations?.length,
    agentState?.pendingPreview,
    recentOrder?.status,
    isSending,
  ]);

  const scrollToBottom = () => {
    isNearBottomRef.current = true;
    setShowJumpButton(false);
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (isListening) stopVoiceListening();
    const cleaned = draft.trim();
    if (!cleaned || isSending) return;
    if (!user) {
      onOpenAuth();
      return;
    }
    setDraft('');
    setVoiceError(null);
    isNearBottomRef.current = true;
    await onSendPrompt(cleaned);
  };

  const handleSuggestionClick = async (prompt: string) => {
    if (isSending) return;
    if (!user) {
      onOpenAuth();
      return;
    }
    isNearBottomRef.current = true;
    await onSendPrompt(prompt);
  };

  const dataset = health?.database.dataset;
  const pendingPreview = agentState?.pendingPreview ?? null;
  const showActiveOrder = recentOrder && recentOrder.status !== 'DELIVERED';
  const latestSession = chatSessions[0] ?? null;

  const dietLabel = profile
    ? profile.dietaryPreference === 'jain'
      ? 'Jain'
      : profile.dietaryPreference === 'veg'
        ? 'Vegetarian'
        : profile.dietaryPreference === 'eggetarian'
          ? 'Eggetarian'
          : 'All diets'
    : null;

  const profileLine = profile
    ? [
        profile.city,
        dietLabel,
        profile.allergens.length > 0 ? `Excludes ${profile.allergens.join(', ')}` : 'No allergen exclusions',
        `Budget ₹${profile.defaultBudget.toLocaleString('en-IN')}`,
      ].join(' · ')
    : dataset
      ? `${dataset.restaurants.toLocaleString('en-IN')} restaurants · ${dataset.dishes.toLocaleString('en-IN')} dishes · ${dataset.cities} cities`
      : 'Personalized food ordering across 6 Indian cities';

  const heroGreeting = timeOfDay?.greeting ?? getFallbackGreeting(user?.fullName);
  const timePicks = timeOfDay?.dishes.slice(0, 3) ?? [];
  const showPastOrderSection =
    Boolean(user) &&
    personalizationEnabled &&
    personalized !== null &&
    personalized.enabled &&
    personalized.deliveredOrderCount > 0;

  return (
    <div className="relative flex flex-col h-full min-h-0 bg-[#FAF7F2]">
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="flex-1 overflow-y-auto px-4 sm:px-8 py-6 sm:py-8"
      >
        <div className="max-w-3xl mx-auto space-y-6">
          {turns.length === 0 ? (
            <div className="space-y-8 animate-gentle-in">
              <div className="rounded-3xl overflow-hidden bg-white shadow-sm border border-[#E5DDD0]/80">
                <div className="relative aspect-[16/7] min-h-[190px] w-full bg-[#F2ECE3] overflow-hidden">
                  {heroImageFailed ? (
                    <div className="w-full h-full flex items-center justify-center gap-3 text-[#665B52]">
                      <Utensils className="w-6 h-6 text-[#E05314]" />
                      <span className="font-display text-lg font-medium">Twiggy Genie</span>
                    </div>
                  ) : (
                    <img
                      src={WELCOME_HERO_IMAGE}
                      alt="Assorted warm ceramic bowls with Indian vegetarian dishes and flatbread on cream linen"
                      referrerPolicy="no-referrer"
                      onError={() => setHeroImageFailed(true)}
                      className="w-full h-full object-cover"
                    />
                  )}
                  <div className="absolute inset-0 bg-gradient-to-t from-[#1F1A17]/80 via-[#1F1A17]/30 to-transparent" />
                  <div className="absolute bottom-0 left-0 right-0 p-5 sm:p-8">
                    {timeOfDay?.mealSlot && (
                      <div className="inline-flex items-center gap-1.5 text-[11px] font-medium text-white/90 mb-1.5">
                        <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>
                          {timeOfDay.mealSlot.label} in {timeOfDay.city}
                        </span>
                      </div>
                    )}
                    <h1 className="font-display text-2xl sm:text-[34px] font-bold text-white tracking-tight text-balance leading-[1.12]">
                      {heroGreeting}
                    </h1>
                    <p className="text-sm text-white/90 mt-2 max-w-xl leading-relaxed">
                      Order in English, Hindi, or Hinglish by text or voice—every allergen filter,
                      budget cap, and checkout quote is verified server-side before you confirm.
                    </p>
                  </div>
                </div>

                <div className="px-5 sm:px-7 py-4 flex flex-wrap items-center justify-between gap-3 text-xs text-[#665B52] bg-white">
                  <span className="tabular-nums">{profileLine}</span>
                  <button
                    type="button"
                    onClick={user ? onOpenProfile : onOpenAuth}
                    className="inline-flex items-center gap-1 font-medium text-[#C5440C] hover:text-[#E05314] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E05314] transition-colors whitespace-nowrap"
                  >
                    <span>{user ? 'Edit preferences' : 'Sign in to personalize'}</span>
                    <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>

              {!user && (
                <div className="rounded-2xl bg-white border border-[#E5DDD0] p-4 flex flex-wrap items-center justify-between gap-3 shadow-xs">
                  <div className="flex items-center gap-3 min-w-0">
                    <LogIn className="w-4 h-4 text-[#E05314] shrink-0" aria-hidden="true" />
                    <p className="text-xs text-[#665B52] leading-relaxed">
                      Sign in so Genie can enforce your saved delivery city, dietary rules, allergen
                      exclusions, and budget on every request.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={onOpenAuth}
                    className="px-4 py-2 rounded-xl bg-[#1F1A17] hover:bg-[#332B26] text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0"
                  >
                    Sign in
                  </button>
                </div>
              )}

              {showPastOrderSection && personalized && (
                <section
                  aria-label="Personalized reorder suggestions"
                  className="rounded-2xl bg-white border border-[#E5DDD0] p-5 space-y-4 shadow-xs"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h2 className="font-display text-base font-semibold text-[#1F1A17] inline-flex items-center gap-2">
                        <RotateCcw className="w-4 h-4 text-[#E05314]" aria-hidden="true" />
                        <span>From your delivered orders</span>
                      </h2>
                      <p className="text-xs text-[#665B52] mt-1 tabular-nums">
                        {personalized.deliveredOrderCount} delivered order
                        {personalized.deliveredOrderCount === 1 ? '' : 's'}
                        {personalized.topCuisines.length > 0
                          ? ` · Favorites: ${personalized.topCuisines.join(', ')}`
                          : ''}
                        {personalized.averageOrderTotal
                          ? ` · Avg ₹${personalized.averageOrderTotal}`
                          : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={onOpenProfile}
                      className="text-[11px] font-medium text-[#8C8076] hover:text-[#1F1A17] transition-colors whitespace-nowrap"
                    >
                      Pause personalization
                    </button>
                  </div>

                  {personalized.reorderCandidates.length > 0 ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                      {personalized.reorderCandidates.slice(0, 3).map((rec) => (
                        <DishRecommendationCard
                          key={`reorder-${rec.dishId}`}
                          item={rec}
                          isAdding={isAddingDishId === rec.dishId}
                          onAdd={onAddRecommendation}
                        />
                      ))}
                    </div>
                  ) : (
                    <p className="text-xs text-[#665B52]">
                      None of your previously delivered dishes match your current city, open
                      kitchens, diet, allergens, and budget.
                    </p>
                  )}

                  {personalized.excludedForSafety.length > 0 && (
                    <p className="text-[11px] text-[#9C3409] bg-[#FFF3ED] border border-[#F4C4AE] rounded-xl px-3 py-2 leading-relaxed">
                      {personalized.excludedForSafety.length} past favorite
                      {personalized.excludedForSafety.length === 1 ? ' was' : 's were'} hidden after
                      rechecking your current safety profile ({personalized.excludedForSafety[0].dishName}:{' '}
                      {personalized.excludedForSafety[0].message})
                    </p>
                  )}
                  <p className="text-[11px] text-[#8C8076]">
                    Adding a past favorite only puts it in your cart—orders always require preview
                    and explicit confirmation.
                  </p>
                </section>
              )}

              {weatherRecommendations &&
                weatherRecommendations.weatherAvailable &&
                weatherRecommendations.weather &&
                weatherRecommendations.dishes.length > 0 && (
                  <section
                    aria-label="Weather-aware food picks"
                    className="rounded-2xl bg-white border border-[#E5DDD0] p-5 space-y-3.5 shadow-xs"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex items-start gap-2.5">
                        <div className="w-8 h-8 rounded-xl bg-[#FFF3ED] text-[#E05314] flex items-center justify-center shrink-0 mt-0.5">
                          {weatherRecommendations.weather.category === 'rainy' ? (
                            <CloudRain className="w-4 h-4" aria-hidden="true" />
                          ) : weatherRecommendations.weather.category === 'hot' ? (
                            <Sun className="w-4 h-4" aria-hidden="true" />
                          ) : weatherRecommendations.weather.category === 'cold' ? (
                            <Snowflake className="w-4 h-4" aria-hidden="true" />
                          ) : (
                            <CloudSun className="w-4 h-4" aria-hidden="true" />
                          )}
                        </div>
                        <div>
                          <h2 className="font-display text-base font-semibold text-[#1F1A17]">
                            {weatherRecommendations.headline}
                          </h2>
                          <p className="text-xs text-[#665B52] mt-0.5">
                            {weatherRecommendations.weather.conditionLabel} ·{' '}
                            {Math.round(weatherRecommendations.weather.temperatureC)}°C ·{' '}
                            {weatherRecommendations.rationale}
                          </p>
                        </div>
                      </div>
                      <span className="text-[11px] text-[#8C8076] tabular-nums">
                        Live weather · Open-Meteo
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                      {weatherRecommendations.dishes.map((item) => (
                        <DishRecommendationCard
                          key={`wx-${item.dishId}`}
                          item={item}
                          isAdding={isAddingDishId === item.dishId}
                          onAdd={onAddRecommendation}
                        />
                      ))}
                    </div>
                  </section>
                )}

              {timePicks.length > 0 && timeOfDay && (
                <section aria-label="Time-of-day recommendations" className="space-y-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div>
                      <h2 className="font-display text-base font-semibold text-[#1F1A17]">
                        Open now for {timeOfDay.mealSlot.label.toLowerCase()}
                      </h2>
                      <p className="text-xs text-[#665B52] mt-0.5">
                        {timeOfDay.mealSlot.subtitle} Showing verified open kitchens in {timeOfDay.city}.
                      </p>
                    </div>
                    <span className="text-[11px] text-[#8C8076] tabular-nums">
                      {timeOfDay.totalOpenMatchingRestaurants} open matching restaurant
                      {timeOfDay.totalOpenMatchingRestaurants === 1 ? '' : 's'} · illustrative photos
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                    {timePicks.map((item) => (
                      <DishRecommendationCard
                        key={`tod-${item.dishId}`}
                        item={item}
                        isAdding={isAddingDishId === item.dishId}
                        onAdd={onAddRecommendation}
                      />
                    ))}
                  </div>
                </section>
              )}

              <section aria-label="Suggested prompts">
                <div className="flex items-baseline justify-between gap-2 mb-3">
                  <h2 className="font-display text-base font-semibold text-[#1F1A17]">
                    Try asking in English or Hinglish
                  </h2>
                  <button
                    type="button"
                    onClick={() => inputRef.current?.focus()}
                    className="text-xs text-[#665B52] hover:text-[#1F1A17] transition-colors whitespace-nowrap"
                  >
                    Or speak / type below
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {SUGGESTED_PROMPTS.map((item) => (
                    <button
                      key={item.title}
                      type="button"
                      onClick={() => void handleSuggestionClick(item.prompt)}
                      disabled={isSending}
                      className="group text-left p-4 rounded-2xl bg-white border border-[#E5DDD0] hover:border-[#E05314]/55 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E05314] transition-all duration-150 hover:-translate-y-0.5 hover:shadow-sm disabled:opacity-60 flex flex-col justify-between gap-2 min-h-[82px]"
                    >
                      <span className="font-display text-sm font-semibold text-[#1F1A17] leading-snug">
                        {item.title}
                      </span>
                      <span className="inline-flex items-center gap-1 text-xs text-[#8C8076] group-hover:text-[#C5440C] transition-colors">
                        <span>Ask Genie</span>
                        <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
                      </span>
                    </button>
                  ))}
                </div>
              </section>

              <section
                aria-label="Safety checks and quick access"
                className="grid grid-cols-1 md:grid-cols-2 gap-4"
              >
                <div className="rounded-2xl bg-white border border-[#E5DDD0] p-5 space-y-2.5">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-[#E05314] shrink-0" aria-hidden="true" />
                    <h2 className="font-display text-sm font-semibold text-[#1F1A17]">
                      Built-in ordering safety
                    </h2>
                  </div>
                  <p className="text-xs text-[#665B52] leading-relaxed">
                    Genie filters menus against your saved diet, allergen exclusions, and budget
                    cap server-side. Ambiguous or spoken phrases never place an order—every checkout
                    requires a reviewed quote and explicit confirmation.
                  </p>
                </div>

                <div className="rounded-2xl bg-white border border-[#E5DDD0] p-5 flex flex-col justify-between gap-3">
                  <h2 className="font-display text-sm font-semibold text-[#1F1A17]">
                    Quick access
                  </h2>
                  <div className="space-y-2 text-xs">
                    <button
                      type="button"
                      onClick={() => {
                        if (!user) {
                          onOpenAuth();
                          return;
                        }
                        if (latestSession) onSelectSession(latestSession.id);
                        else inputRef.current?.focus();
                      }}
                      className="w-full flex items-center justify-between gap-2 py-2 border-b border-[#E5DDD0]/80 text-left text-[#1F1A17] hover:text-[#C5440C] transition-colors"
                    >
                      <span className="inline-flex items-center gap-2 min-w-0">
                        <History className="w-3.5 h-3.5 text-[#8C8076] shrink-0" aria-hidden="true" />
                        <span className="truncate">
                          {latestSession ? latestSession.title : 'No previous chats yet'}
                        </span>
                      </span>
                      <ArrowUpRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    </button>

                    <button
                      type="button"
                      onClick={() => (user ? onOpenOrders() : onOpenAuth())}
                      className="w-full flex items-center justify-between gap-2 py-1.5 text-left text-[#1F1A17] hover:text-[#C5440C] transition-colors"
                    >
                      <span className="inline-flex items-center gap-2 min-w-0">
                        <ReceiptText
                          className="w-3.5 h-3.5 text-[#8C8076] shrink-0"
                          aria-hidden="true"
                        />
                        <span className="truncate tabular-nums">
                          {orders.length > 0
                            ? `${orders.length} order${orders.length === 1 ? '' : 's'} · Latest ${orders[0].status.replace(/_/g, ' ').toLowerCase()}`
                            : 'View orders & live tracking'}
                        </span>
                      </span>
                      <ArrowUpRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </section>
            </div>
          ) : (
            <div className="space-y-5">
              {turns.map((turn) => (
                <div key={turn.id} className="space-y-3 animate-gentle-in">
                  {turn.role === 'user' ? (
                    <div className="flex justify-end">
                      <div className="max-w-[85%] rounded-2xl rounded-tr-md bg-[#1F1A17] text-white px-4 py-3 text-sm leading-relaxed whitespace-pre-wrap shadow-xs">
                        {turn.content}
                      </div>
                    </div>
                  ) : turn.role === 'notice' ? (
                    <div
                      role="alert"
                      className="rounded-2xl bg-[#FFF3ED] border border-[#F4C4AE] p-4 flex items-start gap-3"
                    >
                      <AlertCircle className="w-4 h-4 text-[#C5440C] shrink-0 mt-0.5" aria-hidden="true" />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#9C3409]">
                          <span className="font-semibold">Unable to complete request</span>
                          {turn.errorCode && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono text-[11px]">{turn.errorCode}</span>
                            </>
                          )}
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">{turn.timestamp}</span>
                        </div>
                        <p className="text-sm text-[#1F1A17] mt-1 leading-relaxed">
                          {turn.content}
                        </p>
                      </div>
                    </div>
                  ) : (
                    <div className="rounded-2xl bg-white border border-[#E5DDD0] px-5 py-4 text-sm text-[#1F1A17] shadow-xs">
                      {turn.content ? (
                        renderFormattedText(turn.content)
                      ) : (
                        <div className="flex items-center gap-2.5 text-xs text-[#665B52]">
                          <span
                            aria-hidden="true"
                            className="inline-block w-2 h-2 rounded-full bg-[#E05314] animate-pulse"
                          />
                          <span>Checking restaurants and dietary rules...</span>
                        </div>
                      )}
                      {turn.streaming && turn.content && (
                        <span
                          aria-hidden="true"
                          className="inline-block w-1.5 h-4 ml-1 align-middle bg-[#E05314] animate-pulse"
                        />
                      )}
                    </div>
                  )}

                  {turn.recommendations && turn.recommendations.length > 0 && (
                    <div className="space-y-2.5">
                      <div className="flex items-baseline justify-between gap-2 px-0.5">
                        <h3 className="font-display text-xs font-semibold text-[#665B52]">
                          Matching dishes from live menus
                        </h3>
                        <span className="text-[11px] text-[#8C8076]">
                          Verified server-side · illustrative photos
                        </span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                        {turn.recommendations.map((rec) => (
                          <DishRecommendationCard
                            key={`${turn.id}-${rec.dishId}`}
                            item={rec}
                            isAdding={isAddingDishId === rec.dishId}
                            onAdd={onAddRecommendation}
                          />
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ))}

              {pendingPreview && (
                <OrderConfirmationCard
                  chatPreview={pendingPreview}
                  isSubmitting={isSending}
                  errorMessage={chatError}
                  onConfirmChat={() => void onChatAction('confirm_order')}
                  onAckHighValue={() => void onChatAction('ack_high_value')}
                  onEditCart={() => void onChatAction('edit_cart')}
                  onCancel={() => void onChatAction('cancel_confirmation')}
                />
              )}

              {showActiveOrder && recentOrder && (
                <div className="space-y-3">
                  <OrderTrackingTimeline
                    orderNumber={recentOrder.orderNumber}
                    currentStatus={recentOrder.status}
                    timestamps={recentOrder.timestamps}
                    cancelReason={recentOrder.cancelReason}
                    canCancel={recentOrder.canCancel}
                    isCancelling={isCancellingOrder}
                    onCancel={() => onCancelOrder(recentOrder.id)}
                  />
                  <div className="flex flex-wrap items-center justify-between gap-3 px-1">
                    <button
                      type="button"
                      onClick={onOpenOrders}
                      className="text-xs font-medium text-[#C5440C] hover:text-[#E05314] transition-colors"
                    >
                      Open full order {recentOrder.orderNumber} →
                    </button>
                    {recentOrder.canCancel && (
                      <button
                        type="button"
                        disabled={isCancellingOrder}
                        onClick={() => onCancelOrder(recentOrder.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#E5DDD0] bg-white hover:bg-[#FAF7F2] text-xs font-medium text-[#665B52] disabled:opacity-60 transition-colors"
                      >
                        <Ban className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{isCancellingOrder ? 'Cancelling...' : 'Cancel order'}</span>
                      </button>
                    )}
                  </div>
                </div>
              )}

              <ToolActivityPanel entries={toolTrace} health={health} compact />
              <div ref={bottomRef} />
            </div>
          )}
        </div>
      </div>

      {showJumpButton && (
        <button
          type="button"
          onClick={scrollToBottom}
          aria-label="Jump to latest messages"
          className="absolute bottom-32 right-6 sm:right-10 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-[#1F1A17] text-white text-xs font-medium shadow-md hover:bg-[#332B26] transition-colors"
        >
          <ArrowDown className="w-3.5 h-3.5" aria-hidden="true" />
          <span>Latest</span>
        </button>
      )}

      <div className="border-t border-[#E5DDD0] bg-[#FAF7F2]/95 px-4 sm:px-8 py-4 shrink-0">
        <form onSubmit={(e) => void handleSubmit(e)} className="max-w-3xl mx-auto">
          {chatError && !pendingPreview && (
            <div
              role="alert"
              className="mb-2.5 rounded-xl bg-[#FFF3ED] border border-[#F4C4AE] px-3.5 py-2 text-xs text-[#9C3409]"
            >
              {chatError}
            </div>
          )}

          {voiceError && (
            <div
              role="alert"
              className="mb-2.5 rounded-xl bg-white border border-[#E5DDD0] px-3.5 py-2 text-xs text-[#665B52] flex items-start justify-between gap-3"
            >
              <span>{voiceError}</span>
              <button
                type="button"
                onClick={() => setVoiceError(null)}
                className="text-[11px] font-medium text-[#C5440C] hover:text-[#E05314] shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {isListening && (
            <div
              role="status"
              aria-live="polite"
              className="mb-2.5 rounded-xl bg-[#FCEEE6] border border-[#F4C4AE] px-3.5 py-2 text-xs text-[#9C3409] flex items-center justify-between gap-3"
            >
              <div className="flex items-center gap-2 min-w-0">
                <span
                  aria-hidden="true"
                  className="inline-block w-2 h-2 rounded-full bg-[#E05314] animate-pulse shrink-0"
                />
                <span className="font-medium shrink-0">
                  Listening ({voiceLocale === 'hi-IN' ? 'Hindi' : 'English / Hinglish'})
                </span>
                {interimTranscript && (
                  <span className="text-[#665B52] truncate">&ldquo;{interimTranscript}&rdquo;</span>
                )}
              </div>
              <button
                type="button"
                onClick={stopVoiceListening}
                className="font-medium text-[#1F1A17] hover:text-[#C5440C] shrink-0"
              >
                Done
              </button>
            </div>
          )}

          <div className="flex items-end gap-2 rounded-2xl bg-white border border-[#E5DDD0] focus-within:border-[#E05314] shadow-xs p-2.5 transition-colors">
            <textarea
              ref={inputRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSubmit(e);
                }
              }}
              rows={1}
              placeholder={
                user
                  ? 'Type or tap mic: "spicy veg 300 ke andar", Jain dinner, track order...'
                  : 'Sign in to start ordering with Genie...'
              }
              aria-label="Message Twiggy Genie"
              className="flex-1 resize-none bg-transparent text-sm text-[#1F1A17] placeholder:text-[#8C8076] px-2 py-2 focus:outline-none max-h-32 leading-relaxed"
            />

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={toggleVoiceListening}
                aria-label={isListening ? 'Stop voice recording' : 'Start voice input'}
                aria-pressed={isListening}
                title={
                  voiceSupport.sttSupported
                    ? isListening
                      ? 'Stop voice input'
                      : `Voice input (${voiceLocale}) — edit before sending`
                    : 'Voice recognition unavailable in this browser'
                }
                className={`w-10 h-10 rounded-xl flex items-center justify-center border transition-colors ${
                  isListening
                    ? 'bg-[#E05314] border-[#E05314] text-white animate-pulse'
                    : voiceSupport.sttSupported
                      ? 'bg-[#FAF7F2] border-[#E5DDD0] text-[#1F1A17] hover:border-[#E05314] hover:text-[#C5440C]'
                      : 'bg-[#F2ECE3] border-[#E5DDD0] text-[#8C8076]'
                }`}
              >
                {isListening ? (
                  <MicOff className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <Mic className="w-4 h-4" aria-hidden="true" />
                )}
              </button>

              {isSending ? (
                <button
                  type="button"
                  onClick={onStopStream}
                  aria-label="Stop response"
                  className="px-3.5 h-10 rounded-xl bg-[#1F1A17] hover:bg-[#332B26] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1F1A17] text-white flex items-center gap-1.5 text-xs font-medium shrink-0 transition-colors whitespace-nowrap"
                >
                  <Square className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                  <span>Stop</span>
                </button>
              ) : (
                <button
                  type="submit"
                  disabled={!draft.trim()}
                  aria-label="Send message"
                  className="w-10 h-10 rounded-xl bg-[#E05314] hover:bg-[#C5440C] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E05314] disabled:bg-[#E5DDD0] disabled:text-[#8C8076] text-white flex items-center justify-center shrink-0 transition-colors"
                >
                  <ArrowUp className="w-4 h-4" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#8C8076] px-1">
            <span>
              Allergen tags are catalog metadata, not a guarantee of zero cross-contact. Review
              voice transcripts before sending.
            </span>

            <div className="flex items-center gap-3 shrink-0">
              <label className="inline-flex items-center gap-1.5">
                <span className="sr-only">Voice recognition language</span>
                <select
                  value={voiceLocale}
                  onChange={(e) => setVoiceLocale(e.target.value as VoiceRecognitionLocale)}
                  className="bg-transparent text-[11px] font-medium text-[#665B52] hover:text-[#1F1A17] focus:outline-none cursor-pointer"
                >
                  <option value="en-IN">Voice: EN / Hinglish</option>
                  <option value="hi-IN">Voice: हिन्दी (HI)</option>
                </select>
              </label>

              {isSpeaking ? (
                <button
                  type="button"
                  onClick={() => {
                    stopSpeaking();
                    setIsSpeaking(false);
                  }}
                  className="inline-flex items-center gap-1 font-medium text-[#C5440C] hover:text-[#E05314]"
                >
                  <Square className="w-3 h-3 fill-current" aria-hidden="true" />
                  <span>Stop audio</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={toggleTts}
                  aria-pressed={ttsEnabled}
                  className={`inline-flex items-center gap-1 font-medium transition-colors ${
                    ttsEnabled ? 'text-[#C5440C]' : 'text-[#665B52] hover:text-[#1F1A17]'
                  }`}
                >
                  {ttsEnabled ? (
                    <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
                  ) : (
                    <VolumeX className="w-3.5 h-3.5" aria-hidden="true" />
                  )}
                  <span>{ttsEnabled ? 'Read aloud on' : 'Read aloud'}</span>
                </button>
              )}
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

