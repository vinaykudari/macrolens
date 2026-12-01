import { test } from 'node:test';
import assert from 'node:assert/strict';
import { itemQuantity, quantityStep, setItemQuantity, updateTotalsForItem } from '../src/utils/itemQuantity.ts';
import { getDisplayMealItems } from '../src/utils/mealItems.ts';
const eggs = {name:'Eggs', portion_description:'large', quantity:3, quantity_unit:'egg', estimated_grams:150, calories:210, protein_g:18, carbs_g:3, fat_g:15};
const totals = {calories:500, protein_g:30, carbs_g:40, fat_g:20};

test('changing one item scales its grams and nutrients and preserves other meal totals', () => {
  const changed = setItemQuantity(eggs, 4);
  assert.equal(changed.quantity,4);
  assert.equal(changed.estimated_grams,200);
  assert.equal(changed.calories,280);
  assert.deepEqual(updateTotalsForItem(totals, eggs, changed), {calories:570,protein_g:36,carbs_g:41,fat_g:25});
  assert.equal(eggs.quantity,3);
  assert.deepEqual(setItemQuantity(changed,3),eggs);
});

test('fractional quantities, legacy portions and invalid values are handled safely', () => {
  const legacy = {...eggs}; delete legacy.quantity; delete legacy.quantity_unit;
  assert.equal(itemQuantity(legacy),1);
  const half=setItemQuantity(legacy,0.5);
  assert.equal(half.quantity_unit,'portion'); assert.equal(half.calories,105);
  assert.equal(quantityStep('portion'),0.5); assert.equal(quantityStep('egg'),1); assert.equal(quantityStep('g'),10);
  assert.strictEqual(setItemQuantity(eggs,0),eggs); assert.strictEqual(setItemQuantity(eggs,NaN),eggs);
});

test('legacy whole-meal multipliers align displayed item quantities only when values need scaling', () => {
  const item={...eggs,quantity:1,quantity_unit:'portion',calories:100};
  let result=getDisplayMealItems({items:[item],calories:200,portion_multiplier:2});
  assert.equal(result[0].quantity,2); assert.equal(result[0].calories,200);
  result=getDisplayMealItems({items:[item],calories:100,portion_multiplier:2});
  assert.equal(result[0].quantity,1); assert.equal(result[0].calories,100);
});
