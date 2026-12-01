import type { MacroTotals, MealItem } from '../types/api';

export const MIN_ITEM_QUANTITY = 0.01;
export const MAX_ITEM_QUANTITY = 10000;
const fields = ['calories', 'protein_g', 'carbs_g', 'fat_g'] as const;
const precise = (value: number) => Math.round(value * 10000) / 10000;

export function itemQuantity(item: MealItem): number {
  const n = Number(item.quantity);
  return Number.isFinite(n) && n > 0 ? n : 1;
}

export function quantityStep(unit: string): number {
  const normalized = unit.trim().toLowerCase();
  if (['g', 'gram', 'grams', 'ml', 'milliliter', 'milliliters'].includes(normalized)) return 10;
  return normalized === 'portion' || normalized === 'serving' || normalized === 'cup' ? 0.5 : 1;
}

export function quantityUnitLabel(unit: string, quantity: number): string {
  const singular = unit.trim() || 'portion';
  const plural = ['portion', 'serving', 'egg', 'slice', 'cup', 'bowl', 'piece', 'scoop', 'tortilla', 'banana'];
  return quantity !== 1 && plural.includes(singular.toLowerCase()) ? `${singular}s` : singular;
}

export function itemQuantityLabel(item: MealItem): string {
  const quantity = itemQuantity(item);
  return `${Math.round(quantity * 100) / 100} ${quantityUnitLabel(item.quantity_unit || 'portion', quantity)}`;
}

export function itemPortionDetail(item: MealItem): string {
  if (!item.portion_description) return '';
  return (item.quantity_unit || 'portion').toLowerCase() === 'portion' && itemQuantity(item) !== 1
    ? `${item.portion_description} per portion`
    : item.portion_description;
}

export function setItemQuantity(item: MealItem, quantity: number): MealItem {
  if (!Number.isFinite(quantity) || quantity < MIN_ITEM_QUANTITY || quantity > MAX_ITEM_QUANTITY) return item;
  const ratio = quantity / itemQuantity(item);
  return {
    ...item, quantity: precise(quantity), quantity_unit: item.quantity_unit || 'portion',
    estimated_grams: precise(item.estimated_grams * ratio),
    calories: precise(item.calories * ratio),
    protein_g: precise(item.protein_g * ratio),
    carbs_g: precise(item.carbs_g * ratio),
    fat_g: precise(item.fat_g * ratio),
  };
}

/** Preserve any manual or unitemized amount while changing only this item. */
export function updateTotalsForItem(totals: MacroTotals, before: MealItem, after: MealItem | null): MacroTotals {
  const result = { ...totals };
  for (const field of fields) {
    result[field] = precise(Math.max(0, (Number(totals[field]) || 0) - (Number(before[field]) || 0) + (Number(after?.[field]) || 0)));
  }
  return result;
}
