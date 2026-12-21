import { useState } from 'react';
import { Clock, Plus, Star, Utensils } from 'lucide-react';
import type { RecommendationDishCard } from '../shared/types.ts';

const ILLUSTRATIVE_IMAGES = {
  curry: '/src/assets/images/dish_spicy_curry_1797878842386.jpg',
  southIndian: '/src/assets/images/dish_south_indian_1797878844094.jpg',
  biryani: '/src/assets/images/dish_biryani_bowl_1797878843342.jpg',
} as const;

function pickIllustrativeImage(item: RecommendationDishCard): string {
  const haystack = `${item.dishName} ${item.cuisine}`.toLowerCase();
  if (/biryani|rice|pulao|bowl|khichdi|fried rice/.test(haystack)) {
    return ILLUSTRATIVE_IMAGES.biryani;
  }
  if (/dosa|idli|uttapam|vada|sambar|south indian|pongal|appam|kerala/.test(haystack)) {
    return ILLUSTRATIVE_IMAGES.southIndian;
  }
  return ILLUSTRATIVE_IMAGES.curry;
}

function formatDietLabel(diet: RecommendationDishCard['dietaryType'], jain: boolean): string {
  if (jain) return 'Jain';
  switch (diet) {
    case 'veg':
      return 'Veg';
    case 'jain':
      return 'Jain';
    case 'eggetarian':
      return 'Egg';
    case 'nonveg':
      return 'Non-veg';
  }
}

function formatSpiceLabel(spice: RecommendationDishCard['spiceLevel']): string {
  return spice.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
}

function formatAmount(amount: number): string {
  return `₹${amount.toLocaleString('en-IN')}`;
}

interface DishRecommendationCardProps {
  item: RecommendationDishCard;
  isAdding: boolean;
  onAdd: (item: RecommendationDishCard) => void;
}

export function DishRecommendationCard({
  item,
  isAdding,
  onAdd,
}: DishRecommendationCardProps) {
  const [imageFailed, setImageFailed] = useState(false);
  const imageSrc = pickIllustrativeImage(item);
  const allergenText =
    item.allergens.length > 0 ? item.allergens.join(', ') : 'None listed';

  return (
    <article className="rounded-2xl bg-white border border-[#E5DDD0] overflow-hidden flex flex-col transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md hover:border-[#D5C9B8]">
      <div className="relative aspect-[4/3] w-full bg-[#F2ECE3] overflow-hidden">
        {imageFailed ? (
          <div className="w-full h-full flex items-center justify-center text-[#8C8076]">
            <Utensils className="w-6 h-6 text-[#E05314]" />
          </div>
        ) : (
          <img
            src={imageSrc}
            alt={`Illustrative ${item.cuisine} dish photo for ${item.dishName}`}
            referrerPolicy="no-referrer"
            onError={() => setImageFailed(true)}
            className="w-full h-full object-cover"
          />
        )}
        <div className="absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-[#1F1A17]/65 to-transparent" />
        <span className="absolute bottom-2 left-2.5 text-[11px] font-medium text-white/95 tracking-tight">
          Illustrative photo
        </span>
      </div>

      <div className="p-4 flex-1 flex flex-col gap-2.5">
        <div className="min-w-0">
          <div className="flex items-center justify-between gap-2 text-xs text-[#665B52]">
            <span className="truncate">{item.restaurantName}</span>
            {item.rating !== null && (
              <span className="inline-flex items-center gap-1 font-mono text-[#1F1A17] tabular-nums shrink-0">
                <Star className="w-3 h-3 fill-[#E05314] text-[#E05314]" aria-hidden="true" />
                {item.rating.toFixed(1)}
              </span>
            )}
          </div>
          <h3 className="font-display text-[15px] font-semibold text-[#1F1A17] mt-0.5 leading-snug line-clamp-2">
            {item.dishName}
          </h3>
        </div>

        <p className="text-xs text-[#665B52] leading-relaxed">
          {formatDietLabel(item.dietaryType, item.jainCompatible)}
          {item.jainCompatible && item.dietaryType !== 'jain' ? ' · Jain-friendly' : ''}
          {' · '}
          {formatSpiceLabel(item.spiceLevel)}
          {item.etaMinutes !== null && (
            <>
              {' · '}
              <span className="inline-flex items-center gap-1 align-baseline">
                <Clock className="w-3 h-3 inline text-[#8C8076]" aria-hidden="true" />
                <span className="font-mono text-[#1F1A17] tabular-nums">{item.etaMinutes}m</span>
              </span>
            </>
          )}
        </p>

        <p className="text-[11px] text-[#8C8076] leading-snug">
          Allergens: {allergenText}
        </p>

        <div className="mt-auto pt-3 border-t border-[#E5DDD0]/80 flex items-center justify-between gap-3">
          <span className="font-mono text-[15px] font-semibold text-[#1F1A17] tabular-nums">
            {formatAmount(item.price)}
          </span>
          <button
            type="button"
            disabled={!item.isAvailable || isAdding}
            onClick={() => onAdd(item)}
            aria-label={`Add ${item.dishName} from ${item.restaurantName} to cart`}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#E05314] hover:bg-[#C5440C] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#E05314] disabled:bg-[#E5DDD0] disabled:text-[#8C8076] disabled:cursor-not-allowed text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{isAdding ? 'Adding...' : item.isAvailable ? 'Add to cart' : 'Unavailable'}</span>
          </button>
        </div>
      </div>
    </article>
  );
}
