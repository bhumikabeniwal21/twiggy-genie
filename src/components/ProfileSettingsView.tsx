import { useEffect, useState, type FormEvent } from 'react';
import { Plus, X, AlertCircle, CheckCircle2, Lock, ArrowRight } from 'lucide-react';
import { fetchUserProfile, saveUserProfile } from '../lib/api.ts';
import {
  DATASET_ALLERGENS,
  SUPPORTED_CITIES,
  type AuthenticatedUser,
  type DietaryPreference,
  type SupportedCity,
  type UserProfileView,
} from '../shared/types.ts';

interface ProfileSettingsViewProps {
  user: AuthenticatedUser | null;
  profile: UserProfileView | null;
  needsOnboarding: boolean;
  personalizationEnabled: boolean;
  onTogglePersonalization: (enabled: boolean) => void;
  onProfileSaved: (profile: UserProfileView) => void;
  onOpenAuth: () => void;
}

const DIETARY_OPTIONS: Array<{ value: DietaryPreference; label: string; description: string }> = [
  { value: 'veg', label: 'Veg', description: 'Vegetarian & Jain dishes' },
  { value: 'nonveg', label: 'Non-veg', description: 'All dietary categories' },
  { value: 'jain', label: 'Jain', description: 'Strict Jain-compatible only' },
  { value: 'eggetarian', label: 'Eggetarian', description: 'Veg, Jain & egg dishes' },
];

export function ProfileSettingsView({
  user,
  profile,
  needsOnboarding,
  personalizationEnabled,
  onTogglePersonalization,
  onProfileSaved,
  onOpenAuth,
}: ProfileSettingsViewProps) {
  const [fullName, setFullName] = useState(profile?.fullName ?? '');
  const [city, setCity] = useState<SupportedCity>(profile?.city ?? 'Bengaluru');
  const [address, setAddress] = useState(profile?.address ?? '');
  const [dietaryPreference, setDietaryPreference] = useState<DietaryPreference>(
    profile?.dietaryPreference ?? 'veg',
  );
  const [allergens, setAllergens] = useState<string[]>(profile?.allergens ?? []);
  const [defaultBudget, setDefaultBudget] = useState<number>(profile?.defaultBudget ?? 600);
  const [allergenInput, setAllergenInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{
    kind: 'error' | 'success';
    code?: string;
    message: string;
  } | null>(null);

  useEffect(() => {
    if (!user) return;
    let active = true;
    setLoading(true);
    fetchUserProfile().then((result) => {
      if (!active) return;
      setLoading(false);
      if (result.ok && result.data) {
        const p = result.data.profile;
        setFullName(p.fullName);
        setCity(p.city);
        setAddress(p.address ?? '');
        setDietaryPreference(p.dietaryPreference);
        setAllergens(p.allergens);
        setDefaultBudget(p.defaultBudget);
        onProfileSaved(p);
      } else if (result.error) {
        setFeedback({
          kind: 'error',
          code: result.error.code,
          message: result.error.message,
        });
      }
    });
    return () => {
      active = false;
    };
  }, [user?.id]);

  if (!user) {
    return (
      <div className="h-full overflow-y-auto bg-[#FAF7F2] px-4 sm:px-8 py-6 sm:py-8">
        <div className="max-w-xl mx-auto animate-gentle-in">
          <div className="rounded-2xl bg-white border border-[#E5DDD0] p-8 text-center">
            <div className="w-12 h-12 rounded-2xl bg-[#FAF7F2] border border-[#E5DDD0] flex items-center justify-center mx-auto mb-4">
              <Lock className="w-5 h-5 text-[#8C8076]" />
            </div>
            <h1 className="font-display text-xl font-bold text-[#1F1A17]">
              Sign in to manage your profile
            </h1>
            <p className="text-sm text-[#665B52] mt-1.5 leading-relaxed">
              Your dietary preference, allergens, delivery city, and default budget are persisted
              per account and enforced server-side.
            </p>
            <button
              type="button"
              onClick={onOpenAuth}
              className="mt-5 inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#E05314] hover:bg-[#C5440C] text-white text-sm font-medium transition-colors whitespace-nowrap"
            >
              <span>Sign in or create account</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    );
  }

  const toggleAllergen = (token: string) => {
    setAllergens((prev) => {
      const normalized = token.trim().toLowerCase();
      return prev.includes(normalized)
        ? prev.filter((item) => item !== normalized)
        : [...prev, normalized];
    });
  };

  const addCustomAllergen = () => {
    const cleaned = allergenInput.trim().toLowerCase();
    if (!cleaned) return;
    setAllergens((prev) => (prev.includes(cleaned) ? prev : [...prev, cleaned]));
    setAllergenInput('');
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setFeedback(null);

    const result = await saveUserProfile({
      fullName: fullName.trim(),
      city,
      address: address.trim() ? address.trim() : null,
      dietaryPreference,
      allergens,
      defaultBudget,
    });

    setSubmitting(false);

    if (result.ok && result.data) {
      const p = result.data.profile;
      setFullName(p.fullName);
      setCity(p.city);
      setAddress(p.address ?? '');
      setDietaryPreference(p.dietaryPreference);
      setAllergens(p.allergens);
      setDefaultBudget(p.defaultBudget);
      onProfileSaved(p);
      setFeedback({
        kind: 'success',
        message: 'Profile saved to PostgreSQL.',
      });
    } else {
      setFeedback({
        kind: 'error',
        code: result.error?.code,
        message: result.error?.message ?? 'Unable to save profile.',
      });
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-[#FAF7F2] px-4 sm:px-8 py-6 sm:py-8">
      <div className="max-w-2xl mx-auto space-y-6 animate-gentle-in">
        <header>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#1F1A17] tracking-tight">
            {needsOnboarding ? 'Complete your profile' : 'Profile settings'}
          </h1>
          <p className="text-sm text-[#665B52] mt-1">
            These preferences act as hard server-side safety constraints on every future cart
            addition and order quote—never overridden by chat prompts.
          </p>
        </header>

        <form
          onSubmit={handleSubmit}
          className="rounded-2xl bg-white border border-[#E5DDD0] p-6 sm:p-7 space-y-6"
        >
          {loading ? (
            <div className="py-8 text-center text-sm text-[#665B52]">Loading profile...</div>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <label className="block">
                  <span className="text-xs font-medium text-[#1F1A17]">Full name</span>
                  <input
                    type="text"
                    required
                    minLength={2}
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className="mt-1.5 w-full px-3.5 py-2.5 rounded-xl bg-[#FAF7F2] border border-[#E5DDD0] text-sm text-[#1F1A17] focus:border-[#E05314] focus:outline-none"
                  />
                </label>

                <label className="block">
                  <span className="text-xs font-medium text-[#1F1A17]">Email</span>
                  <input
                    type="email"
                    disabled
                    value={user.email}
                    className="mt-1.5 w-full px-3.5 py-2.5 rounded-xl bg-[#F2ECE3] border border-[#E5DDD0] text-sm text-[#665B52] cursor-not-allowed"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <label className="block">
                  <span className="text-xs font-medium text-[#1F1A17]">Delivery city</span>
                  <select
                    value={city}
                    onChange={(e) => setCity(e.target.value as SupportedCity)}
                    className="mt-1.5 w-full px-3.5 py-2.5 rounded-xl bg-[#FAF7F2] border border-[#E5DDD0] text-sm text-[#1F1A17] focus:border-[#E05314] focus:outline-none"
                  >
                    {SUPPORTED_CITIES.map((supportedCity) => (
                      <option key={supportedCity} value={supportedCity}>
                        {supportedCity}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block">
                  <span className="text-xs font-medium text-[#1F1A17]">Default budget (₹)</span>
                  <input
                    type="number"
                    min={1}
                    max={100000}
                    required
                    value={defaultBudget}
                    onChange={(e) => setDefaultBudget(Number(e.target.value) || 0)}
                    className="mt-1.5 w-full px-3.5 py-2.5 rounded-xl bg-[#FAF7F2] border border-[#E5DDD0] text-sm font-mono tabular-nums text-[#1F1A17] focus:border-[#E05314] focus:outline-none"
                  />
                </label>
              </div>

              <label className="block">
                <span className="text-xs font-medium text-[#1F1A17]">Delivery address</span>
                <textarea
                  rows={2}
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="House/Flat, street, landmark, postal code"
                  className="mt-1.5 w-full px-3.5 py-2.5 rounded-xl bg-[#FAF7F2] border border-[#E5DDD0] text-sm text-[#1F1A17] placeholder:text-[#8C8076] focus:border-[#E05314] focus:outline-none resize-none"
                />
              </label>

              <div>
                <span className="text-xs font-medium text-[#1F1A17]">Dietary preference</span>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-2">
                  {DIETARY_OPTIONS.map((option) => {
                    const active = dietaryPreference === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        onClick={() => setDietaryPreference(option.value)}
                        className={`p-3 rounded-xl border text-left transition-colors ${
                          active
                            ? 'bg-[#FCEEE6] border-[#E05314] text-[#1F1A17]'
                            : 'bg-[#FAF7F2] border-[#E5DDD0] text-[#665B52] hover:text-[#1F1A17]'
                        }`}
                      >
                        <div className="text-sm font-medium">{option.label}</div>
                        <div className="text-[11px] text-[#665B52] mt-0.5 leading-snug">
                          {option.description}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <span className="text-xs font-medium text-[#1F1A17]">Allergens to block</span>
                <div className="flex flex-wrap gap-2 mt-2">
                  {DATASET_ALLERGENS.map(({ token, label }) => {
                    const selected = allergens.includes(token);
                    return (
                      <button
                        key={token}
                        type="button"
                        onClick={() => toggleAllergen(token)}
                        className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
                          selected
                            ? 'bg-[#1F1A17] text-white border-[#1F1A17]'
                            : 'bg-[#FAF7F2] text-[#665B52] border-[#E5DDD0] hover:text-[#1F1A17]'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>

                <div className="flex gap-2 mt-3">
                  <input
                    type="text"
                    value={allergenInput}
                    onChange={(e) => setAllergenInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addCustomAllergen();
                      }
                    }}
                    placeholder="Add another allergen..."
                    className="flex-1 px-3.5 py-2 rounded-xl bg-[#FAF7F2] border border-[#E5DDD0] text-sm text-[#1F1A17] placeholder:text-[#8C8076] focus:border-[#E05314] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={addCustomAllergen}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl border border-[#E5DDD0] bg-white hover:bg-[#FAF7F2] text-sm font-medium text-[#1F1A17] transition-colors whitespace-nowrap"
                  >
                    <Plus className="w-4 h-4" />
                    <span>Add</span>
                  </button>
                </div>

                {allergens.length > 0 && (
                  <div className="flex flex-wrap gap-2 mt-3">
                    {allergens.map((allergen) => (
                      <button
                        key={allergen}
                        type="button"
                        onClick={() => toggleAllergen(allergen)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#FCEEE6] text-[#1F1A17] text-xs font-medium hover:bg-[#f6dfd2] transition-colors"
                      >
                        <span>{allergen}</span>
                        <X className="w-3 h-3 text-[#665B52]" />
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="pt-4 border-t border-[#E5DDD0] flex items-start justify-between gap-4">
                <div className="min-w-0">
                  <span className="text-xs font-medium text-[#1F1A17] block">
                    Personalize suggestions from my delivered orders
                  </span>
                  <p className="text-[11px] text-[#665B52] mt-1 leading-relaxed">
                    When enabled, Genie summarizes your own delivered orders to suggest safe
                    reorders. Every item is revalidated against your current diet, allergens, city,
                    and budget, and never auto-ordered. Stored locally as a browser preference.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={personalizationEnabled}
                  aria-label="Toggle past-order personalization"
                  onClick={() => onTogglePersonalization(!personalizationEnabled)}
                  className={`relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E05314] ${
                    personalizationEnabled ? 'bg-[#E05314]' : 'bg-[#D5CBC0]'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${
                      personalizationEnabled ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              {feedback && (
                <div
                  role="alert"
                  className="rounded-xl bg-[#FAF7F2] border border-[#E5DDD0] px-4 py-3 flex items-start gap-2.5 text-sm"
                >
                  {feedback.kind === 'success' ? (
                    <CheckCircle2 className="w-4 h-4 text-[#2E6B4E] shrink-0 mt-0.5" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-[#E05314] shrink-0 mt-0.5" />
                  )}
                  <div className="min-w-0">
                    <p className="text-[#1F1A17] leading-relaxed">{feedback.message}</p>
                    {feedback.code && (
                      <p className="font-mono text-xs text-[#8C8076] mt-0.5">{feedback.code}</p>
                    )}
                  </div>
                </div>
              )}

              <div className="pt-2 flex justify-end">
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-6 py-2.5 rounded-xl bg-[#E05314] hover:bg-[#C5440C] disabled:opacity-60 text-white text-sm font-medium transition-colors whitespace-nowrap"
                >
                  {submitting ? 'Saving...' : 'Save profile'}
                </button>
              </div>
            </>
          )}
        </form>
      </div>
    </div>
  );
}
