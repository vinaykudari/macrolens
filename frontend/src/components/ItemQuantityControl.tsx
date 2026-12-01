import React, { useEffect, useState } from 'react';
import { Minus, Plus } from 'lucide-react';
import type { MealItem } from '../types/api';
import { itemQuantity, MAX_ITEM_QUANTITY, MIN_ITEM_QUANTITY, quantityStep, quantityUnitLabel } from '../utils/itemQuantity';

interface Props { item: MealItem; onChange: (quantity: number) => void; disabled?: boolean }

export const ItemQuantityControl: React.FC<Props> = ({ item, onChange, disabled = false }) => {
  const quantity = itemQuantity(item);
  const unit = item.quantity_unit?.trim() || 'portion';
  const [draft, setDraft] = useState(String(quantity));
  useEffect(() => { setDraft(String(quantity)); }, [quantity]);
  const draftQuantity = () => {
    const value = Number(draft);
    return draft.trim() && Number.isFinite(value) && value >= MIN_ITEM_QUANTITY && value <= MAX_ITEM_QUANTITY ? value : quantity;
  };
  const step = quantityStep(unit);
  const decrease = () => {
    const value = draftQuantity();
    onChange(Math.max(MIN_ITEM_QUANTITY, Math.round((value > step ? value - step : value / 2) * 100) / 100));
  };
  return <div className="item-quantity" role="group" aria-label={`Quantity for ${item.name}`}>
    <button type="button" aria-label={`Decrease ${item.name} quantity`} disabled={disabled || quantity <= MIN_ITEM_QUANTITY} onClick={decrease}><Minus size={15} /></button>
    <input type="number" inputMode="decimal" aria-label={`${item.name} quantity`} min={MIN_ITEM_QUANTITY} max={MAX_ITEM_QUANTITY} step="any" value={draft} disabled={disabled} onChange={(e) => setDraft(e.target.value)} onBlur={(e) => { if (e.relatedTarget && e.currentTarget.parentElement?.contains(e.relatedTarget)) return; const value = draftQuantity(); setDraft(String(value)); onChange(value); }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); } }} />
    <button type="button" aria-label={`Increase ${item.name} quantity`} disabled={disabled || quantity >= MAX_ITEM_QUANTITY} onClick={() => onChange(Math.min(MAX_ITEM_QUANTITY, Math.round((draftQuantity() + step) * 100) / 100))}><Plus size={15} /></button>
    <span>{quantityUnitLabel(unit, quantity)}</span>
  </div>;
};
