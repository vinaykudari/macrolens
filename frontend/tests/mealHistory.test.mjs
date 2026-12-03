import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildHistoryEntries, mealToDraft, sumMealItems } from '../src/utils/mealHistory.ts';

const steak = { name: 'Steak', portion_description: 'seared', quantity: 1, quantity_unit: 'portion', estimated_grams: 105, calories: 252, protein_g: 27, carbs_g: 0, fat_g: 16 };
const mash = { name: 'Mashed potatoes', portion_description: '1/2 cup', quantity: 1, quantity_unit: 'cup', estimated_grams: 100, calories: 126, protein_g: 2, carbs_g: 16, fat_g: 6 };
const meal = (id, name, loggedAt, items = [steak, mash], extra = {}) => ({
  id, meal_name: name, logged_at: loggedAt, source: 'photo', portion_multiplier: 1, items,
  calories: 378, protein_g: 29, carbs_g: 16, fat_g: 22, notes: 'Leftovers', ...extra,
});

test('history entries are unique by name, newest first, and searchable by meal or item name', () => {
  const meals = [
    meal(1, 'Steak & Mash', '2026-11-20T18:00:00Z'),
    meal(2, 'Greek Yogurt', '2026-12-02T08:00:00Z', [], { calories: 150 }),
    meal(3, 'steak  &  mash', '2026-12-01T19:00:00Z'),
    meal(3, 'steak  &  mash', '2026-12-01T19:00:00Z'),
  ];
  const entries = buildHistoryEntries(meals);
  assert.deepEqual(entries.map((e) => e.meal.id), [2, 3]);
  assert.equal(entries[1].itemCount, 2);
  assert.deepEqual(buildHistoryEntries(meals, 'POTATO').map((e) => e.meal.id), [3]);
  assert.deepEqual(buildHistoryEntries(meals, 'yogurt').map((e) => e.meal.id), [2]);
  assert.deepEqual(buildHistoryEntries(meals, 'pizza'), []);
  assert.equal(buildHistoryEntries(meals, '', 1).length, 1);
});

test('a past meal becomes an editable draft whose totals match its items', () => {
  const draft = mealToDraft(meal(5, ' Steak & Mash ', '2026-12-01T19:00:00Z', [steak, mash], { calories: 400 }));
  assert.equal(draft.meal_name, 'Steak & Mash');
  assert.equal(draft.notes, 'Leftovers');
  assert.equal(draft.items.length, 2);
  assert.deepEqual(draft.total, { calories: 378, protein_g: 29, carbs_g: 16, fat_g: 22 });
});

test('legacy items get default quantities and whole-meal multipliers are folded in', () => {
  const legacy = { name: 'Oats', portion_description: '1 bowl', estimated_grams: 200, calories: 150, protein_g: 5, carbs_g: 27, fat_g: 3 };
  const draft = mealToDraft(meal(6, 'Oats', '2026-12-01T08:00:00Z', [legacy], { portion_multiplier: 2, calories: 300, protein_g: 10, carbs_g: 54, fat_g: 6 }));
  assert.equal(draft.items[0].quantity, 2);
  assert.equal(draft.items[0].quantity_unit, 'portion');
  assert.equal(draft.items[0].calories, 300);
  assert.deepEqual(draft.total, { calories: 300, protein_g: 10, carbs_g: 54, fat_g: 6 });
});

test('meals without items get one editable item from their totals', () => {
  const draft = mealToDraft(meal(7, 'Protein Bar', '2026-12-01T08:00:00Z', [], { calories: 210, protein_g: 20, carbs_g: 22, fat_g: 7, notes: null }));
  assert.equal(draft.items.length, 1);
  assert.equal(draft.items[0].name, 'Protein Bar');
  assert.equal(draft.items[0].quantity, 1);
  assert.equal(draft.notes, '');
  assert.deepEqual(draft.total, { calories: 210, protein_g: 20, carbs_g: 22, fat_g: 7 });
  assert.deepEqual(sumMealItems([]), { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0 });
});
