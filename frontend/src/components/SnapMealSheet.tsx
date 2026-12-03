import { suggestMeals } from '../utils/suggestions';
import { manualCalories } from '../utils/nutrition';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Calendar,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  History,
  ImagePlus,
  Loader2,
  MessageSquareText,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Utensils,
  X,
} from 'lucide-react';
import {
  apiClient,
  ApiError,
  PRESET_QUICK_MEALS,
} from '../api/client';
import type {
  AnalyzeMealResponse,
  MealItem,
  MealRecord,
  QuickMealTemplate,
} from '../types/api';
import {
  combineDateAndTimeToIso,
  getLocalDateString,
  formatDayLabel,
  formatLongDate,
  formatShortDate,
  normalizeIsoTimestamp,
  toTimeInputValue,
} from '../utils/date';
import { prepareMealImage } from '../utils/image';
import { readPhotoDate } from '../utils/photoDate';
import { VoiceDictateButton } from './VoiceDictateButton';
import { ItemQuantityControl } from './ItemQuantityControl';
import { MealPhotoImage } from './MealPhoto';
import { itemQuantity, setItemQuantity, updateTotalsForItem } from '../utils/itemQuantity';
import { buildHistoryEntries, mealToDraft, normalizeMealName, type MealDraft } from '../utils/mealHistory';

export type SnapInitialTab = 'photo' | 'describe' | 'history' | 'manual';
type SheetTab = 'photo' | 'describe' | 'history';
type ReviewSource = 'photo' | 'text' | 'recent';

interface ReviewOrigin {
  /** Short label shown on the review screen, e.g. "From your history". */
  label: string;
  /** Extra context, e.g. "Last logged Tue, Dec 2". */
  detail?: string;
  photoUrl?: string | null;
}

interface SnapMealSheetProps {
  isOpen: boolean;
  initialTab: SnapInitialTab;
  initialFile: File | null;
  selectedDate: string;
  userId: string | number;
  recentMealsFromDay: MealRecord[];
  onClose: () => void;
  onMealLogged: (meal: MealRecord) => void;
}

const MULTIPLIERS = [0.5, 0.75, 1, 1.5, 2] as const;

const QUICK_NOTE_CHIPS = [
  'oat milk latte',
  'black iced coffee',
  'ate half',
  'cooked in oil',
];

function appendTranscript(prev: string, spoken: string): string {
  const cleanSpoken = spoken.trim();
  if (!cleanSpoken) return prev;
  const cleanPrev = prev.trim();
  if (!cleanPrev) return cleanSpoken;
  return /[.!?]$/.test(cleanPrev)
    ? `${cleanPrev} ${cleanSpoken}`
    : `${cleanPrev}, ${cleanSpoken}`;
}

const DESCRIBE_EXAMPLES = [
  '3 scrambled eggs, 1 bowl oatmeal with berries, 1 banana',
  'Grilled chicken bowl with rice, black beans, and guac',
  '200g salmon, roasted broccoli, 1 cup jasmine rice',
  'Greek yogurt with 1 scoop whey and almonds',
];

function isRealRef(ref: string | null | undefined): ref is string {
  if (!ref) return false;
  const s = ref.trim().toLowerCase();
  return Boolean(s && s !== 'none' && s !== 'null' && s !== 'n/a');
}

function getConfidenceClass(confidence: string | null | undefined): string {
  const s = String(confidence || '').toLowerCase();
  if (s.includes('high')) return 'confidence-pill--high';
  if (s.includes('low')) return 'confidence-pill--low';
  return 'confidence-pill--medium';
}

function scaleNum(n: number, mult: number, decimals = 1): number {
  const factor = Math.pow(10, decimals);
  return Math.round(n * mult * factor) / factor;
}

function toSheetTab(initialTab: SnapInitialTab): SheetTab {
  if (initialTab === 'photo' || initialTab === 'history') return initialTab;
  return 'describe';
}

function itemCountLabel(count: number): string {
  return `${count} ${count === 1 ? 'item' : 'items'}`;
}

function lastLoggedLabel(loggedAt: string): string {
  const day = formatDayLabel(getLocalDateString(normalizeIsoTimestamp(loggedAt)));
  return `Last logged ${day === 'Today' || day === 'Yesterday' ? day.toLowerCase() : day}`;
}

function reviewBackLabel(source: ReviewSource): string {
  if (source === 'photo') return 'Back to photo';
  if (source === 'text') return 'Back to description';
  return 'Back to history';
}

export const SnapMealSheet: React.FC<SnapMealSheetProps> = ({
  isOpen,
  initialTab,
  initialFile,
  selectedDate,
  userId,
  recentMealsFromDay,
  onClose,
  onMealLogged,
}) => {
  const [tab, setTab] = useState<SheetTab>(() => toSheetTab(initialTab));

  // Photo capture state
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [note, setNote] = useState<string>('');
  const [isDragging, setIsDragging] = useState<boolean>(false);

  // Text describe state
  const [description, setDescription] = useState<string>('');

  // Shared review & confirmation state (AI estimate or a meal picked from history)
  const [analyzing, setAnalyzing] = useState<boolean>(false);
  const [analysis, setAnalysis] = useState<AnalyzeMealResponse | null>(null);
  const [analysisSource, setAnalysisSource] = useState<ReviewSource>('photo');
  const [reviewOrigin, setReviewOrigin] = useState<ReviewOrigin | null>(null);
  const [reviewOriginal, setReviewOriginal] = useState<MealDraft | null>(null);
  const [editedMealName, setEditedMealName] = useState<string>('');
  const [baseItems, setBaseItems] = useState<MealItem[]>([]);
  const [baseTotal, setBaseTotal] = useState({
    calories: 0,
    protein_g: 0,
    carbs_g: 0,
    fat_g: 0,
  });
  const [confirmNotes, setConfirmNotes] = useState<string>('');

  // Discreet collapsible manual numbers fallback
  const [showManualEntry, setShowManualEntry] = useState<boolean>(false);
  const [manualName, setManualName] = useState<string>('');
  const [manualCal, setManualCal] = useState<string>('');
  const [manualPro, setManualPro] = useState<string>('');
  const [manualCarb, setManualCarb] = useState<string>('');
  const [manualFat, setManualFat] = useState<string>('');
  const [manualNote, setManualNote] = useState<string>('');
  const [manualMult, setManualMult] = useState<number>(1);

  // Past meals (History tab + describe suggestions)
  const [mealHistory, setMealHistory] = useState<MealRecord[]>([]);
  const [historyLoading, setHistoryLoading] = useState<boolean>(false);
  const [historyQuery, setHistoryQuery] = useState<string>('');
  const [historySearchResults, setHistorySearchResults] = useState<MealRecord[]>([]);
  const [historySearching, setHistorySearching] = useState<boolean>(false);

  // Date + Time for current or past-day logging
  const [logDate, setLogDate] = useState<string>(selectedDate);
  const [logTime, setLogTime] = useState<string>(() => toTimeInputValue());
  const [customDateTimeTouched, setCustomDateTimeTouched] = useState<boolean>(false);
  const [photoDateApplied, setPhotoDateApplied] = useState(false);

  const [saving, setSaving] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const photoSaveIdRef = useRef<string | null>(null);
  const photoSavingRef = useRef(false);
  const photoRequestRef = useRef(0);
  const dateTimeEditedRef = useRef(false);
  const photoDateRef = useRef<Date | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setTab(toSheetTab(initialTab));
    setShowManualEntry(initialTab === 'manual');
    setError(null);

    const today = getLocalDateString();
    setLogDate(selectedDate);
    setLogTime(toTimeInputValue());
    setCustomDateTimeTouched(selectedDate !== today);
    dateTimeEditedRef.current = selectedDate !== today;
    photoDateRef.current = null;
    setPhotoDateApplied(false);

    if (initialFile) {
      setTab('photo');
      void handleFileChosen(initialFile);
    }
    return () => { photoRequestRef.current += 1; };
  }, [isOpen, initialTab, initialFile, selectedDate]);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setMealHistory([]);
    setHistoryLoading(true);
    apiClient.getMealLogs({ page: 1, pageSize: 50 }).then((result) => {
      if (!cancelled) setMealHistory(result.items);
    }).catch(() => { if (!cancelled) setMealHistory([]); })
      .finally(() => { if (!cancelled) setHistoryLoading(false); });
    return () => { cancelled = true; };
  }, [isOpen, userId]);

  // Search older meals on the server once the user types (recent meals are filtered locally).
  useEffect(() => {
    if (!isOpen) return;
    const q = historyQuery.trim();
    if (!q) {
      setHistorySearchResults([]);
      setHistorySearching(false);
      return;
    }
    let cancelled = false;
    setHistorySearching(true);
    const timer = window.setTimeout(() => {
      apiClient
        .getMealLogs({ page: 1, pageSize: 50, q })
        .then((result) => { if (!cancelled) setHistorySearchResults(result.items); })
        .catch(() => { if (!cancelled) setHistorySearchResults([]); })
        .finally(() => { if (!cancelled) setHistorySearching(false); });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isOpen, historyQuery]);

  const historyEntries = useMemo(
    () => buildHistoryEntries([...mealHistory, ...historySearchResults], historyQuery),
    [mealHistory, historySearchResults, historyQuery]
  );

  const suggestions = useMemo(() => {
    const names = suggestMeals(mealHistory, logDate === selectedDate ? recentMealsFromDay : [], logDate, logTime, description);
    const latestByName = new Map(buildHistoryEntries(mealHistory, '', 200).map((entry) => [entry.key, entry.meal]));
    return names
      .map((name) => latestByName.get(normalizeMealName(name)))
      .filter((meal): meal is MealRecord => Boolean(meal));
  }, [mealHistory, recentMealsFromDay, selectedDate, logDate, logTime, description]);

  useEffect(() => {
    if (!selectedFile) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(selectedFile);
    setPreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [selectedFile]);

  const resetAll = () => {
    photoRequestRef.current += 1;
    photoDateRef.current = null;
    setPhotoDateApplied(false);
    photoSaveIdRef.current = null;
    setSelectedFile(null);
    setPreviewUrl(null);
    setNote('');
    setDescription('');
    setAnalysis(null);
    setAnalysisSource('photo');
    setReviewOrigin(null);
    setReviewOriginal(null);
    setEditedMealName('');
    setBaseItems([]);
    setBaseTotal({ calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0 });
    setConfirmNotes('');
    setShowManualEntry(false);
    setManualName('');
    setManualCal('');
    setManualPro('');
    setManualCarb('');
    setManualFat('');
    setManualNote('');
    setManualMult(1);
    setHistoryQuery('');
    setError(null);
  };

  const handleClose = () => {
    if (analyzing || saving) return;
    resetAll();
    onClose();
  };

  const handleFileChosen = async (file: File | undefined | null) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('Please choose an image file (JPG, PNG, HEIC, or WebP).');
      return;
    }
    setError(null);
    setAnalysis(null);
    const request = ++photoRequestRef.current;
    photoSaveIdRef.current = null;
    setSelectedFile(null);
    if (photoDateRef.current && !dateTimeEditedRef.current) {
      setLogDate(selectedDate);
      setLogTime(toTimeInputValue());
      setCustomDateTimeTouched(selectedDate !== getLocalDateString());
    }
    photoDateRef.current = null;
    setPhotoDateApplied(false);
    const [capturedAt, prepared] = await Promise.all([readPhotoDate(file), prepareMealImage(file)]);
    if (request !== photoRequestRef.current) return;
    if (capturedAt && !dateTimeEditedRef.current) {
      photoDateRef.current = capturedAt;
      setPhotoDateApplied(true);
      setLogDate(getLocalDateString(capturedAt));
      setLogTime(toTimeInputValue(capturedAt.toISOString()));
      setCustomDateTimeTouched(true);
    }
    setSelectedFile(prepared);
  };

  const markDateTimeEdited = () => {
    dateTimeEditedRef.current = true;
    photoDateRef.current = null;
    setPhotoDateApplied(false);
    setCustomDateTimeTouched(true);
  };

  /** Open the review screen with an editable draft (from AI or from a past meal). */
  const loadReview = (
    draft: MealDraft,
    source: ReviewSource,
    origin: ReviewOrigin,
    meta: Pick<AnalyzeMealResponse, 'detected_reference' | 'confidence'>
  ) => {
    setAnalysis({
      meal_name: draft.meal_name,
      detected_reference: meta.detected_reference,
      confidence: meta.confidence,
      notes: draft.notes,
      total: draft.total,
      items: draft.items,
    });
    setAnalysisSource(source);
    setReviewOrigin(origin);
    setReviewOriginal(draft);
    setEditedMealName(draft.meal_name || 'Meal');
    setBaseItems(draft.items);
    setBaseTotal(draft.total);
    setConfirmNotes(draft.notes);
    setError(null);
  };

  const applyAnalysisResult = (
    result: AnalyzeMealResponse,
    sourceKind: 'photo' | 'text',
    fallbackNote: string
  ) => {
    loadReview(
      {
        meal_name: result.meal_name || 'Analyzed Meal',
        notes: result.notes || fallbackNote || '',
        items: Array.isArray(result.items) ? result.items : [],
        total: {
          calories: Number(result.total?.calories) || 0,
          protein_g: Number(result.total?.protein_g) || 0,
          carbs_g: Number(result.total?.carbs_g) || 0,
          fat_g: Number(result.total?.fat_g) || 0,
        },
      },
      sourceKind,
      { label: sourceKind === 'photo' ? 'AI estimate from your photo' : 'AI estimate from your description' },
      { detected_reference: result.detected_reference, confidence: result.confidence }
    );
  };

  /** A past meal has no photo capture time; fall back to the selected day unless the user set one. */
  const clearPhotoDateForReuse = () => {
    if (photoDateRef.current && !dateTimeEditedRef.current) {
      setLogDate(selectedDate);
      setLogTime(toTimeInputValue());
      setCustomDateTimeTouched(selectedDate !== getLocalDateString());
    }
    photoDateRef.current = null;
    setPhotoDateApplied(false);
  };

  const handleSelectHistoryMeal = (meal: MealRecord) => {
    clearPhotoDateForReuse();
    setTab('history');
    loadReview(
      mealToDraft(meal),
      'recent',
      {
        label: 'From your history',
        detail: lastLoggedLabel(meal.logged_at),
        photoUrl: meal.has_photo ? meal.photo_url ?? null : null,
      },
      { detected_reference: null, confidence: meal.confidence ?? '' }
    );
  };

  const handleSelectPreset = (tpl: QuickMealTemplate) => {
    clearPhotoDateForReuse();
    setTab('history');
    loadReview(
      mealToDraft({ ...tpl, notes: null }),
      'recent',
      { label: 'Quick add' },
      { detected_reference: null, confidence: '' }
    );
  };

  const handleBackFromReview = () => {
    setAnalysis(null);
    setReviewOrigin(null);
    setReviewOriginal(null);
    setError(null);
  };

  const handleResetReview = () => {
    if (!reviewOriginal) return;
    setBaseItems(reviewOriginal.items);
    setBaseTotal(reviewOriginal.total);
  };

  const handleAnalyzePhoto = async () => {
    if (!selectedFile) {
      setError('Snap or choose a meal photo first.');
      return;
    }
    setError(null);
    setAnalyzing(true);
    try {
      const result = await apiClient.analyzeMeal({
        image: selectedFile,
        note: note.trim(),
        referenceHint: '',
      });
      applyAnalysisResult(result, 'photo', note.trim());
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Could not analyze image. Try Describe Meal instead.'
      );
    } finally {
      setAnalyzing(false);
    }
  };

  const handleAnalyzeDescription = async () => {
    const trimmed = description.trim();
    if (!trimmed) {
      setError('Describe what you ate first.');
      return;
    }
    setError(null);
    setAnalyzing(true);
    try {
      const result = await apiClient.analyzeMealText(trimmed);
      applyAnalysisResult(result, 'text', trimmed);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : 'Could not analyze description right now. Please try again.'
      );
    } finally {
      setAnalyzing(false);
    }
  };

  const handleQuantityChange = (index: number, quantity: number) => {
    const before = baseItems[index];
    if (!before || quantity === itemQuantity(before)) return;
    const after = setItemQuantity(before, quantity);
    setBaseItems((items) => items.map((item, i) => i === index ? after : item));
    setBaseTotal((total) => updateTotalsForItem(total, before, after));
  };

  const handleRemoveAnalyzedItem = (index: number) => {
    const before = baseItems[index];
    if (!before) return;
    const remaining = baseItems.filter((_, i) => i !== index);
    setBaseItems(remaining);
    setBaseTotal((total) =>
      remaining.length === 0
        ? { calories: 0, protein_g: 0, carbs_g: 0, fat_g: 0 }
        : updateTotalsForItem(total, before, null)
    );
  };

  const scaledTotals = {
    calories: Math.round(baseTotal.calories),
    protein_g: scaleNum(baseTotal.protein_g, 1, 1),
    carbs_g: scaleNum(baseTotal.carbs_g, 1, 1),
    fat_g: scaleNum(baseTotal.fat_g, 1, 1),
  };
  const scaledItems = baseItems;
  const reviewModified =
    reviewOriginal !== null && (baseItems !== reviewOriginal.items || baseTotal !== reviewOriginal.total);
  const canLogReview =
    baseItems.length > 0 || scaledTotals.calories > 0 || scaledTotals.protein_g > 0;

  const getLoggedAtPayload = (): string | undefined => {
    if (photoDateRef.current) return photoDateRef.current.toISOString();
    const isToday = logDate === getLocalDateString();
    if (isToday && !customDateTimeTouched) {
      return undefined;
    }
    return combineDateAndTimeToIso(logDate, logTime);
  };

  const handleSaveAnalyzedMeal = async () => {
    if (!analysis || photoSavingRef.current) return;
    if (!editedMealName.trim()) {
      setError('Please enter a meal name.');
      return;
    }
    if (!canLogReview) {
      setError('All items were removed. Reset the meal or pick another one.');
      return;
    }
    setError(null);
    photoSavingRef.current = true;
    setSaving(true);
    try {
      const payload = {
        meal_name: editedMealName.trim(),
        logged_at: getLoggedAtPayload(),
        source: analysisSource,
        detected_reference:
          analysisSource === 'photo' && isRealRef(analysis.detected_reference)
            ? analysis.detected_reference
            : null,
        confidence: analysis.confidence || null,
        notes: confirmNotes.trim() || null,
        portion_multiplier: 1,
        items: scaledItems,
        calories: scaledTotals.calories,
        protein_g: scaledTotals.protein_g,
        carbs_g: scaledTotals.carbs_g,
        fat_g: scaledTotals.fat_g,
      };
      if (analysisSource === 'photo' && !selectedFile) throw new Error('Choose the photo again before saving.');
      if (analysisSource === 'photo' && !photoSaveIdRef.current) photoSaveIdRef.current = crypto.randomUUID();
      const savedMeal = analysisSource === 'photo' && selectedFile
        ? await apiClient.createMealWithPhoto(payload, selectedFile, photoSaveIdRef.current!)
        : await apiClient.createMeal(payload);
      resetAll();
      onMealLogged(savedMeal);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to save meal.');
    } finally {
      photoSavingRef.current = false;
      setSaving(false);
    }
  };

  const handleSaveManualMeal = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    if (!manualName.trim()) {
      setError('Please enter a meal or snack name.');
      return;
    }
    const pro = Number(manualPro) || 0;
    const carb = Number(manualCarb) || 0;
    const fat = Number(manualFat) || 0;
    const cal = manualCalories(manualCal, pro, carb, fat);
    if (cal <= 0 && pro <= 0 && carb <= 0 && fat <= 0) {
      setError('Enter calories or macro amounts.');
      return;
    }

    const scaledManualItems: MealItem[] = [
      {
        name: manualName.trim(),
        portion_description: '',
        quantity: manualMult,
        quantity_unit: 'serving',
        estimated_grams: 0,
        calories: Math.round(cal * manualMult),
        protein_g: scaleNum(pro, manualMult, 1),
        carbs_g: scaleNum(carb, manualMult, 1),
        fat_g: scaleNum(fat, manualMult, 1),
      },
    ];

    setSaving(true);
    try {
      const created = await apiClient.createMeal({
        meal_name: manualName.trim(),
        logged_at: getLoggedAtPayload(),
        source: 'manual',
        notes: manualNote.trim() || null,
        portion_multiplier: 1,
        items: scaledManualItems,
        calories: Math.round(cal * manualMult),
        protein_g: scaleNum(pro, manualMult, 1),
        carbs_g: scaleNum(carb, manualMult, 1),
        fat_g: scaleNum(fat, manualMult, 1),
      });
      resetAll();
      onMealLogged(created);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : 'Failed to save manual meal.'
      );
    } finally {
      setSaving(false);
    }
  };

  const appendNoteChip = (phrase: string) => {
    setNote((prev) => {
      const current = prev.trim();
      if (!current) return phrase;
      if (current.toLowerCase().includes(phrase.toLowerCase())) return prev;
      return `${current}, ${phrase}`;
    });
  };

  if (!isOpen) return null;

  return (
    <div
      className="sheet-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Add Meal"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div className="sheet-panel">
        <div className="sheet-handle" />
        <div className="sheet-header">
          <div className="sheet-header-main">
            {analysis && (
              <button
                type="button"
                className="icon-btn"
                aria-label={reviewBackLabel(analysisSource)}
                title={reviewBackLabel(analysisSource)}
                onClick={handleBackFromReview}
                disabled={saving}
              >
                <ArrowLeft size={18} />
              </button>
            )}
            <div>
              <h2 className="sheet-title">
                {analysis ? 'Review meal' : 'Add meal'}
              </h2>
              <div className="sheet-log-date">{formatLongDate(logDate)}</div>
            </div>
          </div>

          <button
            type="button"
            className="icon-btn"
            aria-label="Close"
            onClick={handleClose}
          >
            <X size={18} />
          </button>
        </div>

        <div className="sheet-body">
          {!analysis && (
            <>
            <div className="segmented" role="tablist" aria-label="How do you want to add this meal?">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'photo'}
                className={`segmented-btn ${tab === 'photo' ? 'is-active' : ''}`}
                onClick={() => {
                  setTab('photo');
                  setError(null);
                }}
              >
                <Camera size={16} />
                <span>Photo</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'describe'}
                className={`segmented-btn ${tab === 'describe' ? 'is-active' : ''}`}
                onClick={() => {
                  setTab('describe');
                  setError(null);
                }}
              >
                <MessageSquareText size={16} />
                <span>Describe</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'history'}
                className={`segmented-btn ${tab === 'history' ? 'is-active' : ''}`}
                onClick={() => {
                  setTab('history');
                  setError(null);
                }}
              >
                <History size={16} />
                <span>History</span>
              </button>
            </div>
            <p className="tab-hint">
              {tab === 'photo' && 'Snap or upload a photo. AI estimates the items and macros.'}
              {tab === 'describe' && 'Type or say what you ate. AI estimates the items and macros.'}
              {tab === 'history' && "Pick a meal you've logged before. No AI needed: adjust the items and add it."}
            </p>
            </>
          )}

          {error && (
            <div className="error-box" role="alert">
              <AlertCircle size={16} className="icon-lead" />
              <span>{error}</span>
            </div>
          )}

          {/* Mode 1: Snap Photo */}
          {tab === 'photo' && !analysis && (
            <>
              <input
                ref={cameraInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="is-hidden-input"
                onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; void handleFileChosen(file); }}
              />
              <input
                ref={galleryInputRef}
                type="file"
                accept="image/*"
                className="is-hidden-input"
                onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; void handleFileChosen(file); }}
              />

              {!previewUrl ? (
                <div
                  className={`dropzone ${isDragging ? 'is-dragging' : ''}`}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDragging(false);
                    handleFileChosen(e.dataTransfer.files?.[0]);
                  }}
                >
                  <div className="dropzone-icon-badge">
                    <Camera size={24} />
                  </div>

                  <div>
                    <div className="dropzone-title">
                      Add a meal photo
                    </div>
                    <div className="dropzone-sub">
                      Drag a photo here, or choose an option below
                    </div>
                  </div>

                  <div className="capture-btn-row">
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => cameraInputRef.current?.click()}
                    >
                      <Camera size={17} />
                      <span>Take Photo</span>
                    </button>

                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => galleryInputRef.current?.click()}
                    >
                      <ImagePlus size={17} />
                      <span>Upload</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="preview-frame">
                  <img
                    src={previewUrl}
                    alt="Selected meal preview"
                    className="preview-img"
                  />
                  {!analyzing && (
                    <button
                      type="button"
                      className="icon-btn preview-clear-btn"
                      aria-label="Choose another photo"
                      onClick={() => {
                        photoRequestRef.current += 1;
                        photoSaveIdRef.current = null;
                        if (photoDateRef.current && !dateTimeEditedRef.current) {
                          setLogDate(selectedDate);
                          setLogTime(toTimeInputValue());
                          setCustomDateTimeTouched(selectedDate !== getLocalDateString());
                        }
                        photoDateRef.current = null;
                        setPhotoDateApplied(false);
                        setSelectedFile(null);
                        setPreviewUrl(null);
                      }}
                    >
                      <RotateCcw size={16} />
                    </button>
                  )}

                  {analyzing && (
                    <div className="analyzing-overlay">
                      <div className="scan-beam" />
                      <Loader2 size={28} className="spin" color="var(--pro-1)" />
                      <div className="analyzing-title">
                        Analyzing meal...
                      </div>
                      <div className="analyzing-sub">
                        Estimating portions, ingredients &amp; macros
                      </div>
                    </div>
                  )}
                </div>
              )}

              <div className="prompt-card">
                <div className="prompt-card-head">
                  <label htmlFor="snap-photo-context" className="prompt-card-title">
                    <MessageSquareText size={13} className="text-pro shrink-0" />
                    <span>Meal description</span>
                    <span className="prompt-optional-tag">Optional</span>
                  </label>
                  <VoiceDictateButton
                    disabled={analyzing}
                    onTranscript={(spoken) => {
                      setError(null);
                      setNote((prev) => appendTranscript(prev, spoken));
                    }}
                    onError={(msg) => setError(msg)}
                  />
                </div>
                <textarea
                  id="snap-photo-context"
                  rows={2}
                  className="prompt-textarea"
                  placeholder='e.g. "iced oat milk latte, 16 oz", "black coffee", "cooked in butter", "ate half"'
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  disabled={analyzing}
                />
                <div className="chip-row prompt-chips">
                  {QUICK_NOTE_CHIPS.map((phrase) => (
                    <button
                      key={phrase}
                      type="button"
                      className="chip"
                      onClick={() => appendNoteChip(phrase)}
                    >
                      <Plus size={12} />
                      <span>{phrase}</span>
                    </button>
                  ))}
                </div>
              </div>

              <details className="photo-options">
                <summary>Date and time <span>{photoDateApplied ? `Photo · ${formatShortDate(logDate)} ${logTime}` : 'Optional'}</span></summary>
              <div className="photo-options-content">
              <div className="form-grid-2">
                <label className="field">
                  <span className="field-label">
                    <span className="row-sm">
                      <Calendar size={12} /> Date
                    </span>
                  </span>
                  <input
                    type="date"
                    className="input input-compact"
                    value={logDate}
                    onChange={(e) => {
                      if (e.target.value) {
                        setLogDate(e.target.value);
                        markDateTimeEdited();
                      }
                    }}
                  />
                </label>
                <label className="field">
                  <span className="field-label">
                    <span className="row-sm">
                      <Clock size={12} /> Time
                    </span>
                  </span>
                  <input
                    type="time"
                    className="input input-compact"
                    value={logTime}
                    onChange={(e) => {
                      setLogTime(e.target.value);
                      markDateTimeEdited();
                    }}
                  />
                </label>
              </div>
              </div>
              </details>
            </>
          )}

          {/* Mode 2: Describe Meal (Conversational Natural Language + 1-Tap Recent + Discreet Manual Toggle) */}
          {tab === 'describe' && !analysis && (
            <>
              <div className="prompt-card">
                <div className="prompt-card-head">
                  <label htmlFor="snap-describe-input" className="prompt-card-title">
                    <Sparkles size={13} className="text-pro shrink-0" />
                    <span>What did you eat?</span>
                  </label>
                  <VoiceDictateButton
                    disabled={analyzing}
                    onTranscript={(spoken) => {
                      setError(null);
                      setDescription((prev) => appendTranscript(prev, spoken));
                    }}
                    onError={(msg) => setError(msg)}
                  />
                </div>
                <textarea
                  id="snap-describe-input"
                  className="prompt-textarea prompt-textarea--tall"
                  rows={3}
                  placeholder="Describe what you ate—e.g. 3 scrambled eggs, 1 bowl oatmeal with berries, and 1 medium banana"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  disabled={analyzing}
                />
                {suggestions.length > 0 && (
                  <div className="meal-suggestions">
                    <span>Had this before? Log it again without AI</span>
                    <div className="chip-row">
                      {suggestions.map((meal) => (
                        <button
                          key={String(meal.id)}
                          type="button"
                          className="chip"
                          onClick={() => handleSelectHistoryMeal(meal)}
                        >
                          <History size={12} />
                          <span>{meal.meal_name}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <details className="example-options"><summary>Examples</summary><div className="chip-row prompt-chips">
                  {DESCRIBE_EXAMPLES.map((ex) => (
                    <button
                      key={ex}
                      type="button"
                      className="chip"
                      onClick={() => setDescription(ex)}
                    >
                      <Sparkles size={11} />
                      <span className="chip-label-clamp">{ex}</span>
                    </button>
                  ))}
                </div></details>
              </div>

              <details className="photo-options"><summary>Date and time <span>Optional</span></summary><div className="photo-options-content"><div className="form-grid-2">
                <label className="field">
                  <span className="field-label">
                    <span className="row-sm">
                      <Calendar size={12} /> Date
                    </span>
                  </span>
                  <input
                    type="date"
                    className="input input-compact"
                    value={logDate}
                    onChange={(e) => {
                      if (e.target.value) {
                        setLogDate(e.target.value);
                        markDateTimeEdited();
                      }
                    }}
                  />
                </label>
                <label className="field">
                  <span className="field-label">
                    <span className="row-sm">
                      <Clock size={12} /> Time
                    </span>
                  </span>
                  <input
                    type="time"
                    className="input input-compact"
                    value={logTime}
                    onChange={(e) => {
                      setLogTime(e.target.value);
                      markDateTimeEdited();
                    }}
                  />
                </label>
              </div></div></details>

              <div>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm btn-inline-reset"
                  onClick={() => setShowManualEntry((prev) => !prev)}
                >
                  {showManualEntry ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
                  <span>Enter calories & macros manually</span>
                </button>

                {showManualEntry && (
                  <form
                    id="manual-meal-form"
                    onSubmit={handleSaveManualMeal}
                    className="manual-entry-panel"
                  >
                    <input
                      type="text"
                      className="input input-compact"
                      placeholder="Meal or snack name"
                      value={manualName}
                      onChange={(e) => setManualName(e.target.value)}
                      required
                    />

                    <div className="form-grid-4">
                      <label className="field">
                        <span className="field-label">Calories</span>
                        <input
                          type="number"
                          inputMode="numeric"
                          min={0}
                          className="input input-compact"
                          placeholder="210"
                          value={manualCal}
                          onChange={(e) => setManualCal(e.target.value)}
                        />
                      </label>
                      <label className="field">
                        <span className="field-label">Protein (g)</span>
                        <input
                          type="number"
                          inputMode="decimal"
                          min={0}
                          step={0.5}
                          className="input input-compact"
                          placeholder="20"
                          value={manualPro}
                          onChange={(e) => setManualPro(e.target.value)}
                        />
                      </label>
                      <label className="field">
                        <span className="field-label">Carbs (g)</span>
                        <input
                          type="number"
                          inputMode="decimal"
                          min={0}
                          step={0.5}
                          className="input input-compact"
                          placeholder="22"
                          value={manualCarb}
                          onChange={(e) => setManualCarb(e.target.value)}
                        />
                      </label>
                      <label className="field">
                        <span className="field-label">Fat (g)</span>
                        <input
                          type="number"
                          inputMode="decimal"
                          min={0}
                          step={0.5}
                          className="input input-compact"
                          placeholder="7"
                          value={manualFat}
                          onChange={(e) => setManualFat(e.target.value)}
                        />
                      </label>
                    </div>

                    <p className="manual-calorie-hint">Leave calories blank to estimate from macros.</p>
                    <div className="chip-row">
                      {MULTIPLIERS.map((m) => (
                        <button
                          key={m}
                          type="button"
                          className={`chip chip-multiplier ${
                            manualMult === m ? 'is-active' : ''
                          }`}
                          onClick={() => setManualMult(m)}
                        >
                          {m}x
                        </button>
                      ))}
                    </div>

                    <button
                      type="submit"
                      className="btn btn-secondary btn-sm"
                      disabled={saving}
                    >
                      {saving ? (
                        <Loader2 size={15} className="spin" />
                      ) : (
                        <Check size={15} />
                      )}
                      <span className="tabular">
                        {Number(manualCal) > 0
                          ? `Save · ${Math.round(Number(manualCal) * manualMult)} kcal`
                          : 'Save Manual Entry'}
                      </span>
                    </button>
                  </form>
                )}
              </div>
            </>
          )}

          {/* Mode 3: History (re-log a past meal without AI) */}
          {tab === 'history' && !analysis && (
            <div className="history-panel">
              <div className="search-input-wrap">
                <Search size={16} className="search-input-icon" />
                <input
                  type="search"
                  className="input input-compact search-input"
                  placeholder="Search meals or foods"
                  value={historyQuery}
                  onChange={(e) => setHistoryQuery(e.target.value)}
                  aria-label="Search past meals"
                />
                {historyQuery && (
                  <button
                    type="button"
                    className="search-clear-btn"
                    aria-label="Clear search"
                    onClick={() => setHistoryQuery('')}
                  >
                    <X size={15} />
                  </button>
                )}
              </div>

              <div className="history-section">
                <div className="history-section-title">
                  {historyQuery.trim() ? 'Matching meals' : 'Recent meals'}
                  {historySearching && <Loader2 size={13} className="spin" aria-label="Searching" />}
                </div>
                {historyLoading && historyEntries.length === 0 ? (
                  <div className="history-list" aria-busy="true">
                    <div className="skeleton history-skeleton" />
                    <div className="skeleton history-skeleton" />
                    <div className="skeleton history-skeleton" />
                  </div>
                ) : historyEntries.length > 0 ? (
                  <div className="history-list">
                    {historyEntries.map(({ key, meal, itemCount }) => (
                      <button
                        key={key}
                        type="button"
                        className="history-meal-row"
                        onClick={() => handleSelectHistoryMeal(meal)}
                      >
                        <span className="history-meal-thumb" aria-hidden="true">
                          <Utensils size={18} />
                          {meal.has_photo && meal.photo_url && (
                            <MealPhotoImage photoUrl={meal.photo_url} alt="" />
                          )}
                        </span>
                        <span className="history-meal-info">
                          <span className="history-meal-name">{meal.meal_name}</span>
                          <span className="history-meal-meta">
                            {itemCountLabel(Math.max(1, itemCount))} · {lastLoggedLabel(meal.logged_at)}
                          </span>
                          <span className="history-meal-macros tabular">
                            {Math.round(meal.calories).toLocaleString()} kcal · {Math.round(meal.protein_g)}g protein
                          </span>
                        </span>
                        <ChevronRight size={18} className="history-meal-chevron" aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                ) : (
                  <p className="history-empty">
                    {historyQuery.trim()
                      ? historySearching
                        ? 'Searching your meals…'
                        : `No past meals match "${historyQuery.trim()}".`
                      : 'No past meals yet. Meals you log with a photo or description will show up here.'}
                  </p>
                )}
              </div>

              {!historyQuery.trim() && (
                <div className="history-section">
                  <div className="history-section-title">Quick add</div>
                  <div className="history-list">
                    {PRESET_QUICK_MEALS.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        className="history-meal-row history-meal-row--compact"
                        onClick={() => handleSelectPreset(tpl)}
                      >
                        <span className="history-meal-thumb" aria-hidden="true">
                          <Plus size={16} />
                        </span>
                        <span className="history-meal-info">
                          <span className="history-meal-name">{tpl.meal_name}</span>
                          <span className="history-meal-macros tabular">
                            {Math.round(tpl.calories)} kcal · {Math.round(tpl.protein_g)}g protein
                          </span>
                        </span>
                        <ChevronRight size={18} className="history-meal-chevron" aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Review: shared by AI estimates (photo/description) and meals picked from history */}
          {analysis && (
            <>
              <div className="review-origin">
                <span className="review-origin-thumb" aria-hidden="true">
                  {analysisSource === 'recent' ? <History size={18} /> : <Sparkles size={18} />}
                  {analysisSource === 'photo' && previewUrl ? (
                    <img src={previewUrl} alt="" />
                  ) : reviewOrigin?.photoUrl ? (
                    <MealPhotoImage photoUrl={reviewOrigin.photoUrl} alt="" />
                  ) : null}
                </span>
                <div className="review-origin-text">
                  <div className="review-origin-label">{reviewOrigin?.label}</div>
                  <div className="review-origin-detail">
                    {reviewOrigin?.detail && <span>{reviewOrigin.detail}</span>}
                    {analysisSource !== 'recent' && analysis.confidence && (
                      <span className={`confidence-pill ${getConfidenceClass(analysis.confidence)}`}>
                        {analysis.confidence} confidence
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <p className="review-hint">
                {analysisSource === 'recent'
                  ? "Adjust quantities or remove anything you didn't have this time, then add it."
                  : "Check the estimate: adjust quantities or remove anything you didn't eat."}
              </p>

              <label className="field">
                <span className="field-label">Meal name</span>
                <input
                  type="text"
                  className="input"
                  value={editedMealName}
                  onChange={(e) => setEditedMealName(e.target.value)}
                />
              </label>

              <div className="live-totals-grid tabular">
                <div className="live-total-box live-total-box--cal">
                  <div className="live-total-val text-cal">
                    {scaledTotals.calories.toLocaleString()}
                  </div>
                  <div className="live-total-lbl">Calories</div>
                </div>
                <div className="live-total-box live-total-box--pro">
                  <div className="live-total-val text-pro">
                    {Math.round(scaledTotals.protein_g)}g
                  </div>
                  <div className="live-total-lbl">Protein</div>
                </div>
                <div className="live-total-box">
                  <div className="live-total-val text-carb">
                    {Math.round(scaledTotals.carbs_g)}g
                  </div>
                  <div className="live-total-lbl">Carbs</div>
                </div>
                <div className="live-total-box">
                  <div className="live-total-val text-fat">
                    {Math.round(scaledTotals.fat_g)}g
                  </div>
                  <div className="live-total-lbl">Fat</div>
                </div>
              </div>

              <div className="field">
                <div className="review-items-head">
                  <span>Items ({scaledItems.length})</span>
                  {reviewModified && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm btn-inline-reset"
                      onClick={handleResetReview}
                      disabled={saving}
                    >
                      <RotateCcw size={13} />
                      <span>Reset changes</span>
                    </button>
                  )}
                </div>
                {scaledItems.length === 0 ? (
                  <p className="review-empty">
                    All items removed. Use <strong>Reset changes</strong> to bring them back.
                  </p>
                ) : (
                  <div className="stack-sm">
                    {scaledItems.map((item, idx) => (
                      <div key={`${item.name}-${idx}`} className="meal-item-row">
                        <div className="flex-1">
                          <div className="meal-item-name">{item.name}</div>
                          <div className="meal-item-portion tabular">
                            {item.portion_description && (item.quantity_unit || 'portion') === 'portion' && itemQuantity(item) !== 1 ? 'Per portion: ' : ''}{item.portion_description}
                            {item.estimated_grams > 0
                              ? `${item.portion_description ? ' · ' : ''}~${Math.round(item.estimated_grams)}g`
                              : ''}
                          </div>
                          <ItemQuantityControl item={item} onChange={(value) => handleQuantityChange(idx, value)} disabled={saving} />
                        </div>

                        <div className="meal-item-macros tabular">
                          <strong>{Math.round(item.calories)} kcal</strong>
                          <div>
                            {Math.round(item.protein_g)}P · {Math.round(item.carbs_g)}C ·{' '}
                            {Math.round(item.fat_g)}F
                          </div>
                        </div>

                        <button
                          type="button"
                          className="icon-btn icon-btn--compact"
                          aria-label={`Remove ${item.name}`}
                          title={`Remove ${item.name}`}
                          onClick={() => handleRemoveAnalyzedItem(idx)}
                          disabled={saving}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="form-grid-2">
                <label className="field">
                  <span className="field-label">
                    <span className="row-sm">
                      <Calendar size={12} /> Date
                    </span>
                  </span>
                  <input
                    type="date"
                    className="input input-compact"
                    value={logDate}
                    onChange={(e) => {
                      if (e.target.value) {
                        setLogDate(e.target.value);
                        markDateTimeEdited();
                      }
                    }}
                  />
                </label>

                <label className="field">
                  <span className="field-label">
                    <span className="row-sm">
                      <Clock size={12} /> Time
                    </span>
                  </span>
                  <input
                    type="time"
                    className="input input-compact"
                    value={logTime}
                    onChange={(e) => {
                      setLogTime(e.target.value);
                      markDateTimeEdited();
                    }}
                  />
                </label>
              </div>

              <label className="field">
                <span className="field-label">Notes</span>
                <input
                  type="text"
                  className="input input-compact"
                  placeholder="Optional notes"
                  value={confirmNotes}
                  onChange={(e) => setConfirmNotes(e.target.value)}
                />
              </label>
            </>
          )}
        </div>

        {(analysis || tab !== 'history') && (
        <div className="sheet-footer">
          {!analysis && tab === 'photo' && (
            <button
              type="button"
              className="btn btn-primary btn-full"
              disabled={!selectedFile || analyzing}
              onClick={handleAnalyzePhoto}
            >
              {analyzing ? (
                <>
                  <Loader2 size={18} className="spin" />
                  <span>Analyzing with Gemini...</span>
                </>
              ) : (
                <>
                  <Sparkles size={18} />
                  <span>Analyze Meal Photo</span>
                </>
              )}
            </button>
          )}

          {!analysis && tab === 'describe' && (
            <button
              type="button"
              className="btn btn-primary btn-full"
              disabled={!description.trim() || analyzing}
              onClick={handleAnalyzeDescription}
            >
              {analyzing ? (
                <>
                  <Loader2 size={18} className="spin" />
                  <span>Analyzing with Gemini...</span>
                </>
              ) : (
                <>
                  <Sparkles size={18} />
                  <span>Analyze with Gemini</span>
                </>
              )}
            </button>
          )}

          {analysis && (
            <button
              type="button"
              className="btn btn-primary btn-full"
              disabled={saving || !canLogReview}
              onClick={handleSaveAnalyzedMeal}
            >
              {saving ? (
                <>
                  <Loader2 size={18} className="spin" />
                  <span>
                    {analysisSource === 'photo' && selectedFile
                      ? 'Saving meal & photo...'
                      : 'Saving meal...'}
                  </span>
                </>
              ) : (
                <>
                  <Check size={18} />
                  <span className="tabular">
                    Add meal · {scaledTotals.calories.toLocaleString()} kcal ·{' '}
                    {Math.round(scaledTotals.protein_g)}g P
                  </span>
                </>
              )}
            </button>
          )}
        </div>
        )}
      </div>
    </div>
  );
};
