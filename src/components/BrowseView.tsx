import { useEffect, useState } from 'react';
import {
  Search,
  Star,
  Clock,
  MapPin,
  Plus,
  ChevronLeft,
  ShieldCheck,
  AlertCircle,
} from 'lucide-react';
import { fetchRestaurantMenuApi, searchRestaurantsApi } from '../lib/api.ts';
import {
  SUPPORTED_CITIES,
  type AuthenticatedUser,
  type DietaryPreference,
  type MenuDishDto,
  type RestaurantMenuResponse,
  type RestaurantSummaryDto,
  type SpiceLevel,
  type UserProfileView,
} from '../shared/types.ts';

interface BrowseViewProps {
  user: AuthenticatedUser | null;
  profile: UserProfileView | null;
  isAddingDishId: string | null;
  actionError: string | null;
  onClearError: () => void;
  onAddDish: (dish: MenuDishDto, restaurantName: string) => void;
  onOpenAuth: () => void;
}

function formatAmount(amount: number): string {
  return `₹${amount.toLocaleString('en-IN')}`;
}

export function BrowseView({
  user,
  profile,
  isAddingDishId,
  actionError,
  onClearError,
  onAddDish,
  onOpenAuth,
}: BrowseViewProps) {
  const [city, setCity] = useState<string>(profile?.city ?? 'Bengaluru');
  const [query, setQuery] = useState('');
  const [cuisine, setCuisine] = useState('');
  const [diet, setDiet] = useState<DietaryPreference | ''>(profile?.dietaryPreference ?? '');
  const [jainOnly, setJainOnly] = useState(profile?.dietaryPreference === 'jain');
  const [spiceLevel, setSpiceLevel] = useState<SpiceLevel | ''>('');
  const [maxPrice, setMaxPrice] = useState<string>('');
  const [maxEta, setMaxEta] = useState<string>('');
  const [minRating, setMinRating] = useState<string>('');
  const [sortBy, setSortBy] = useState<'rating' | 'eta' | 'price_asc' | 'price_desc' | 'name'>(
    'rating',
  );

  const [restaurants, setRestaurants] = useState<RestaurantSummaryDto[]>([]);
  const [totalMatches, setTotalMatches] = useState(0);
  const [loadingList, setLoadingList] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const [selectedRestaurantId, setSelectedRestaurantId] = useState<string | null>(null);
  const [menuData, setMenuData] = useState<RestaurantMenuResponse | null>(null);
  const [loadingMenu, setLoadingMenu] = useState(false);

  // Sync defaults when user signs in or updates profile
  useEffect(() => {
    if (profile) {
      setCity(profile.city);
      setDiet(profile.dietaryPreference);
      setJainOnly(profile.dietaryPreference === 'jain');
    }
  }, [profile?.city, profile?.dietaryPreference]);

  const loadRestaurants = async () => {
    setLoadingList(true);
    setListError(null);
    const result = await searchRestaurantsApi({
      city: city || undefined,
      query: query.trim() || undefined,
      cuisine: cuisine.trim() || undefined,
      diet: diet || undefined,
      jainOnly: jainOnly || undefined,
      spiceLevel: spiceLevel || undefined,
      maxPrice: maxPrice ? Number(maxPrice) : undefined,
      maxEta: maxEta ? Number(maxEta) : undefined,
      minRating: minRating ? Number(minRating) : undefined,
      sortBy,
      limit: 30,
    });
    setLoadingList(false);

    if (result.ok && result.data) {
      setRestaurants(result.data.restaurants);
      setTotalMatches(result.data.pagination.total);
    } else {
      setListError(result.error?.message ?? 'Could not load restaurants.');
      setRestaurants([]);
      setTotalMatches(0);
    }
  };

  useEffect(() => {
    void loadRestaurants();
  }, [city, sortBy, jainOnly, spiceLevel, diet]);

  const openMenu = async (restaurantId: string) => {
    onClearError();
    setSelectedRestaurantId(restaurantId);
    setLoadingMenu(true);
    setMenuData(null);

    const result = await fetchRestaurantMenuApi(restaurantId, {
      diet: diet || undefined,
      jainOnly: jainOnly || undefined,
      spiceLevel: spiceLevel || undefined,
      maxPrice: maxPrice ? Number(maxPrice) : undefined,
      query: query.trim() || undefined,
    });
    setLoadingMenu(false);

    if (result.ok && result.data) {
      setMenuData(result.data);
    } else {
      setListError(result.error?.message ?? 'Could not load restaurant menu.');
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-[#FAF7F2] px-4 sm:px-8 py-6 sm:py-8">
      <div className="max-w-5xl mx-auto space-y-6 animate-gentle-in">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#1F1A17] tracking-tight">
              Browse restaurants
            </h1>
            <p className="text-sm text-[#665B52] mt-1">
              Live menus filtered by dietary, allergen, budget, and delivery ETA constraints.
            </p>
          </div>
          {profile ? (
            <div className="inline-flex items-center gap-2 text-xs text-[#665B52]">
              <ShieldCheck className="w-4 h-4 text-[#E05314] shrink-0" />
              <span>
                Profile active: <strong className="text-[#1F1A17]">{profile.dietaryPreference}</strong>
                {profile.allergens.length > 0 ? ` · excludes ${profile.allergens.join(', ')}` : ''}
                {` · budget ₹${profile.defaultBudget}`}
              </span>
            </div>
          ) : (
            <button
              type="button"
              onClick={onOpenAuth}
              className="text-xs font-medium text-[#E05314] hover:text-[#C5440C] transition-colors"
            >
              Sign in to apply saved safety profile and add to cart
            </button>
          )}
        </header>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void loadRestaurants();
          }}
          className="rounded-2xl border border-[#E5DDD0] bg-white p-4 space-y-3"
        >
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <div className="sm:col-span-5 relative">
              <Search className="w-4 h-4 text-[#8C8076] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search restaurant or dish (e.g. dosa, biryani)..."
                className="w-full pl-9 pr-3 py-2 rounded-xl border border-[#E5DDD0] bg-[#FAF7F2] text-sm text-[#1F1A17] placeholder:text-[#8C8076] focus:outline-none focus:border-[#E05314]"
              />
            </div>

            <div className="sm:col-span-2">
              <select
                value={city}
                onChange={(e) => setCity(e.target.value)}
                aria-label="City"
                className="w-full px-3 py-2 rounded-xl border border-[#E5DDD0] bg-[#FAF7F2] text-sm text-[#1F1A17] focus:outline-none focus:border-[#E05314]"
              >
                {SUPPORTED_CITIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-3">
              <input
                type="text"
                value={cuisine}
                onChange={(e) => setCuisine(e.target.value)}
                placeholder="Cuisine (e.g. South Indian)"
                className="w-full px-3 py-2 rounded-xl border border-[#E5DDD0] bg-[#FAF7F2] text-sm text-[#1F1A17] placeholder:text-[#8C8076] focus:outline-none focus:border-[#E05314]"
              />
            </div>

            <div className="sm:col-span-2">
              <button
                type="submit"
                className="w-full px-4 py-2 rounded-xl bg-[#1F1A17] hover:bg-[#332B26] text-white text-sm font-medium transition-colors"
              >
                Filter
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            <select
              value={diet}
              onChange={(e) => setDiet(e.target.value as DietaryPreference | '')}
              aria-label="Dietary preference"
              className="px-2.5 py-1.5 rounded-lg border border-[#E5DDD0] bg-white text-[#1F1A17]"
            >
              <option value="">All diets</option>
              <option value="veg">Veg</option>
              <option value="jain">Jain</option>
              <option value="eggetarian">Eggetarian</option>
              <option value="nonveg">Non-veg</option>
            </select>

            <select
              value={spiceLevel}
              onChange={(e) => setSpiceLevel(e.target.value as SpiceLevel | '')}
              aria-label="Spice level"
              className="px-2.5 py-1.5 rounded-lg border border-[#E5DDD0] bg-white text-[#1F1A17]"
            >
              <option value="">Any spice</option>
              <option value="mild">Mild</option>
              <option value="medium">Medium</option>
              <option value="spicy">Spicy</option>
              <option value="extra_spicy">Extra spicy</option>
            </select>

            <input
              type="number"
              min={1}
              value={maxPrice}
              onChange={(e) => setMaxPrice(e.target.value)}
              placeholder="Max ₹/dish"
              className="w-28 px-2.5 py-1.5 rounded-lg border border-[#E5DDD0] bg-white text-[#1F1A17] placeholder:text-[#8C8076]"
            />

            <input
              type="number"
              min={1}
              value={maxEta}
              onChange={(e) => setMaxEta(e.target.value)}
              placeholder="Max ETA (m)"
              className="w-28 px-2.5 py-1.5 rounded-lg border border-[#E5DDD0] bg-white text-[#1F1A17] placeholder:text-[#8C8076]"
            />

            <input
              type="number"
              min={1}
              max={5}
              step={0.1}
              value={minRating}
              onChange={(e) => setMinRating(e.target.value)}
              placeholder="Min rating"
              className="w-24 px-2.5 py-1.5 rounded-lg border border-[#E5DDD0] bg-white text-[#1F1A17] placeholder:text-[#8C8076]"
            />

            <label className="inline-flex items-center gap-1.5 text-[#1F1A17] cursor-pointer px-1">
              <input
                type="checkbox"
                checked={jainOnly}
                onChange={(e) => setJainOnly(e.target.checked)}
                className="accent-[#E05314]"
              />
              <span>Jain only</span>
            </label>

            <select
              value={sortBy}
              onChange={(e) =>
                setSortBy(
                  e.target.value as 'rating' | 'eta' | 'price_asc' | 'price_desc' | 'name',
                )
              }
              aria-label="Sort by"
              className="ml-auto px-2.5 py-1.5 rounded-lg border border-[#E5DDD0] bg-white text-[#1F1A17]"
            >
              <option value="rating">Sort: Rating</option>
              <option value="eta">Sort: Fastest ETA</option>
              <option value="price_asc">Sort: Price low-high</option>
              <option value="price_desc">Sort: Price high-low</option>
              <option value="name">Sort: Name</option>
            </select>
          </div>
        </form>

        {(listError || actionError) && (
          <div className="rounded-xl bg-[#FFF3ED] border border-[#F4C4AE] px-4 py-3 text-xs text-[#9C3409] flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{actionError || listError}</span>
          </div>
        )}

        {selectedRestaurantId ? (
          <section className="space-y-4">
            <button
              type="button"
              onClick={() => {
                setSelectedRestaurantId(null);
                setMenuData(null);
                onClearError();
              }}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-[#665B52] hover:text-[#1F1A17] transition-colors"
            >
              <ChevronLeft className="w-4 h-4" />
              <span>Back to restaurants</span>
            </button>

            {loadingMenu ? (
              <div className="rounded-2xl border border-[#E5DDD0] bg-white p-8 text-center text-sm text-[#665B52]">
                Loading menu...
              </div>
            ) : menuData ? (
              <div className="rounded-2xl border border-[#E5DDD0] bg-white p-6 space-y-5">
                <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-[#E5DDD0]">
                  <div>
                    <div className="flex items-center gap-2 text-xs text-[#8C8076] font-mono">
                      <span>{menuData.restaurant.id}</span>
                      <span>·</span>
                      <span>{menuData.restaurant.city}</span>
                      <span>·</span>
                      <span>{menuData.restaurant.isOpen ? 'Open' : 'Closed'}</span>
                    </div>
                    <h2 className="font-display text-xl font-bold text-[#1F1A17] mt-1">
                      {menuData.restaurant.name}
                    </h2>
                    <p className="text-xs text-[#665B52] mt-1">
                      {menuData.restaurant.cuisines.join(', ')}
                      {menuData.restaurant.openHours ? ` · ${menuData.restaurant.openHours}` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 text-sm font-medium text-[#1F1A17]">
                    <Star className="w-4 h-4 fill-[#E05314] text-[#E05314]" />
                    <span className="font-mono tabular-nums">
                      {menuData.restaurant.rating.toFixed(1)}
                    </span>
                  </div>
                </div>

                {menuData.dishes.length === 0 ? (
                  <p className="text-sm text-[#665B52] py-6 text-center">
                    No dishes match your active safety and search filters.
                  </p>
                ) : (
                  <ul className="divide-y divide-[#E5DDD0]/80">
                    {menuData.dishes.map((dish) => (
                      <li
                        key={dish.id}
                        className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-baseline gap-2">
                            <span className="font-medium text-[#1F1A17]">{dish.name}</span>
                            <span className="font-mono text-[11px] text-[#8C8076]">{dish.id}</span>
                          </div>
                          <p className="text-xs text-[#665B52] mt-1">
                            {dish.dietaryType}
                            {dish.jainCompatible ? ' · Jain-friendly' : ''}
                            {` · ${dish.spiceLevel.replace('_', ' ')} (${dish.spiceScore}/5)`}
                            {` · ${dish.eta.totalEtaMinutes} min ETA`}
                          </p>
                          <p className="text-[11px] text-[#8C8076] mt-0.5">
                            Allergens:{' '}
                            {dish.allergens.length > 0 ? dish.allergens.join(', ') : 'none listed'}
                          </p>
                        </div>

                        <div className="flex items-center gap-4 shrink-0">
                          <span className="font-mono text-sm font-semibold text-[#1F1A17] tabular-nums">
                            {formatAmount(dish.price)}
                          </span>
                          <button
                            type="button"
                            disabled={
                              !menuData.restaurant.isOpen ||
                              !dish.isAvailable ||
                              isAddingDishId === dish.id
                            }
                            onClick={() => {
                              if (!user) {
                                onOpenAuth();
                                return;
                              }
                              onAddDish(dish, menuData.restaurant.name);
                            }}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#E05314] hover:bg-[#C5440C] disabled:bg-[#E5DDD0] disabled:text-[#8C8076] text-white text-xs font-medium transition-colors whitespace-nowrap"
                          >
                            <Plus className="w-3.5 h-3.5" />
                            <span>
                              {isAddingDishId === dish.id ? 'Adding...' : user ? 'Add' : 'Sign in'}
                            </span>
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : null}
          </section>
        ) : (
          <section className="space-y-3">
            <p className="text-xs text-[#665B52]">
              {loadingList
                ? 'Searching restaurants...'
                : `${totalMatches} open matching restaurant${totalMatches === 1 ? '' : 's'} in ${city}`}
            </p>

            {!loadingList && restaurants.length === 0 ? (
              <div className="rounded-2xl border border-[#E5DDD0] bg-white p-8 text-center text-sm text-[#665B52]">
                No open restaurants match your current filters. Try adjusting spice, price, or
                cuisine filters.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {restaurants.map((rest) => (
                  <button
                    key={rest.id}
                    type="button"
                    onClick={() => void openMenu(rest.id)}
                    className="text-left rounded-2xl border border-[#E5DDD0] bg-white hover:border-[#E05314]/60 p-5 transition-colors flex flex-col justify-between gap-4"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <span className="font-mono text-[11px] text-[#8C8076]">
                            {rest.id} · {rest.city}
                          </span>
                          <h2 className="font-display text-lg font-semibold text-[#1F1A17] truncate mt-0.5">
                            {rest.name}
                          </h2>
                        </div>
                        <span className="inline-flex items-center gap-1 font-mono text-xs font-medium text-[#1F1A17] shrink-0">
                          <Star className="w-3.5 h-3.5 fill-[#E05314] text-[#E05314]" />
                          {rest.rating.toFixed(1)}
                        </span>
                      </div>

                      <p className="text-xs text-[#665B52] mt-1.5">
                        {rest.cuisines.join(', ')}
                      </p>
                    </div>

                    <div className="pt-3 border-t border-[#E5DDD0]/80 flex flex-wrap items-center justify-between gap-2 text-xs text-[#665B52]">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5 text-[#8C8076]" />
                        <span className="font-mono text-[#1F1A17]">
                          {rest.eta.totalEtaMinutes}m
                        </span>{' '}
                        ({rest.eta.distanceKm.toFixed(1)} km)
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="w-3.5 h-3.5 text-[#8C8076]" />
                        {rest.matchingDishCount} safe dish{rest.matchingDishCount === 1 ? '' : 'es'}
                      </span>
                      <span className="font-mono text-[#1F1A17] tabular-nums">
                        {formatAmount(rest.minMatchingDishPrice)}–{formatAmount(rest.maxMatchingDishPrice)}
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
