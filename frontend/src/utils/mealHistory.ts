import type { MacroTotals, MealItem, MealRecord } from '../types/api';
import { normalizeIsoTimestamp } from './date.ts';
import { getDisplayMealItems } from './mealItems.ts';

/** A unique past meal (by name), represented by its most recent log. */
export interface HistoryEntry {
  key: string;
  meal: MealRecord;
  itemCount: number;
}

/** Editable starting point for the Add Meal review screen. */
export interface MealDraft {
  meal_name: string;
  notes: string;
  items: MealItem[];
  total: MacroTotals;
}

export type DraftSource = Pick<MealRecord, 'meal_name' | 'items' | 'calories' | 'protein_g' | 'carbs_g' | 'fat_g'> & {
  notes?: string | null;
  portion_multiplier?: number;
};

const round1 = (value: number) => Math.round(value * 10) / 10;

function nonNegative(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

export function normalizeMealName(name: string): string {
  return (name || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

/** Unique past meals, most recent first, optionally filtered by meal or item name. */
export function buildHistoryEntries(meals: readonly MealRecord[], query = '', limit = 40): HistoryEntry[] {
  const byId = new Map<string, MealRecord>();
  for (const meal of meals) {
    if (meal && meal.meal_name) byId.set(String(meal.id), meal);
  }
  const sorted = [...byId.values()].sort(
    (a, b) => normalizeIsoTimestamp(b.logged_at).getTime() - normalizeIsoTimestamp(a.logged_at).getTime()
  );
  const q = normalizeMealName(query);
  const seen = new Set<string>();
  const entries: HistoryEntry[] = [];
  for (const meal of sorted) {
    const key = normalizeMealName(meal.meal_name);
    if (!key || seen.has(key)) continue;
    const items = Array.isArray(meal.items) ? meal.items : [];
    if (q && !key.includes(q) && !items.some((item) => normalizeMealName(item.name).includes(q))) continue;
    seen.add(key);
    entries.push({ key, meal, itemCount: items.length });
    if (entries.length >= limit) break;
  }
  return entries;
}

export function sumMealItems(items: readonly MealItem[]): MacroTotals {
  const raw = items.reduce(
    (acc, item) => ({
      calories: acc.calories + nonNegative(item.calories),
      protein_g: acc.protein_g + nonNegative(item.protein_g),
      carbs_g: acc.carbs_g + nonNegative(item.carbs_g),
      fat_g: acc.fat_g + nonNegative(item.fat_g),
    }),
    { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0 }
  );
  return {
    calories: Math.round(raw.calories),
    protein_g: round1(raw.protein_g),
    carbs_g: round1(raw.carbs_g),
    fat_g: round1(raw.fat_g),
  };
}

/**
 * Turn a previously logged meal (or preset) into an editable draft without any AI call.
 * Items reflect what was actually eaten (legacy whole-meal multipliers are folded into
 * item quantities), and totals always equal the sum of the items shown.
 */
export function mealToDraft(source: DraftSource): MealDraft {
  const display = getDisplayMealItems({ ...source, portion_multiplier: source.portion_multiplier ?? 1 } as MealRecord);
  const items: MealItem[] =
    display.length > 0
      ? display.map((item) => ({
          ...item,
          name: (item.name || '').trim() || source.meal_name,
          portion_description: item.portion_description ?? '',
          quantity: nonNegative(item.quantity) || 1,
          quantity_unit: (item.quantity_unit || '').trim() || 'portion',
          estimated_grams: nonNegative(item.estimated_grams),
          calories: nonNegative(item.calories),
          protein_g: nonNegative(item.protein_g),
          carbs_g: nonNegative(item.carbs_g),
          fat_g: nonNegative(item.fat_g),
        }))
      : [
          {
            name: source.meal_name,
            portion_description: '',
            quantity: 1,
            quantity_unit: 'portion',
            estimated_grams: 0,
            calories: nonNegative(source.calories),
            protein_g: nonNegative(source.protein_g),
            carbs_g: nonNegative(source.carbs_g),
            fat_g: nonNegative(source.fat_g),
          },
        ];

  const itemTotals = sumMealItems(items);
  const hasItemNutrition = Object.values(itemTotals).some((value) => value > 0);
  return {
    meal_name: source.meal_name.trim(),
    notes: (source.notes ?? '').trim(),
    items,
    total: hasItemNutrition
      ? itemTotals
      : {
          calories: Math.round(nonNegative(source.calories)),
          protein_g: round1(nonNegative(source.protein_g)),
          carbs_g: round1(nonNegative(source.carbs_g)),
          fat_g: round1(nonNegative(source.fat_g)),
        },
  };
}
