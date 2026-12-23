import { useCallback, useEffect, useRef, useState } from 'react';
import { nutritionService } from '@/app/services';
import { formatNumber } from '@/core/calc/units';
import { Button, Segmented } from '@/ui/components';
import { DecimalInput } from '@/ui/forms';
import { parseDecimal } from '../../profile/validation';
import { MEAL_LABEL, MEAL_ORDER, scale, sum, type MealTypeKey } from '../calc';
import { PhotoError, compressImage, recognizeFood, recognizeText, type PhotoItem } from './recognize';

const MEAL_OPTIONS = MEAL_ORDER.map((m) => ({ value: m, label: MEAL_LABEL[m] }));

type Row = PhotoItem & { key: number; gramsText: string };

const gramsOf = (r: Row) => parseDecimal(r.gramsText);
const validGrams = (g: number) => Number.isFinite(g) && g > 0;

/** Фото → распознавание → проверка веса → запись в дневник. В дневник ничего не попадает без подтверждения. */
export function PhotoFood({
  file,
  description,
  userId,
  date,
  mealType,
  onMealType,
  onBack,
  onAdded,
}: {
  file: File | null;
  /** Если фото нет — описание еды словами. */
  description?: string | null;
  userId: string;
  date: string;
  mealType: MealTypeKey;
  onMealType: (m: MealTypeKey) => void;
  onBack: () => void;
  onAdded: (message: string) => void;
}) {
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);
  const [rows, setRows] = useState<Row[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState('');
  const [saving, setSaving] = useState(false);
  const image = useRef<Blob | null>(null);
  const request = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  const recognize = useCallback(
    async (text: string) => {
      request.current?.abort();
      const ctl = new AbortController();
      request.current = ctl;
      setBusy(true);
      setError(null);
      try {
        let result;
        if (file) {
          image.current ??= await compressImage(file);
          result = await recognizeFood(image.current, text, ctl.signal);
        } else {
          result = await recognizeText(description ?? '', text, ctl.signal);
        }
        if (ctl.signal.aborted) return;
        setRows(result.items.map((item, key) => ({ ...item, key, gramsText: String(item.grams) })));
        setNote(result.note);
        if (!result.items.length) setError(file ? 'Еду на снимке найти не удалось.' : 'Не удалось распознать еду по описанию.');
      } catch (e) {
        if (ctl.signal.aborted) return;
        setRows([]);
        setNote(null);
        setError(e instanceof PhotoError ? e.message : 'Не удалось распознать. Попробуйте ещё раз.');
      }
      setBusy(false);
    },
    [file, description],
  );

  useEffect(() => {
    void recognize('');
    return () => request.current?.abort();
  }, [recognize]);

  const patch = (key: number, gramsText: string) => setRows((list) => list.map((r) => (r.key === key ? { ...r, gramsText } : r)));
  const allValid = rows.length > 0 && rows.every((r) => validGrams(gramsOf(r)));
  const total = sum(rows.filter((r) => validGrams(gramsOf(r))).map((r) => scale(r.per100, gramsOf(r))));

  async function add() {
    setSaving(true);
    setError(null);
    try {
      await nutritionService.addFromPhoto(userId, { date, mealType, items: rows.map((r) => ({ name: r.name, grams: gramsOf(r), per100: r.per100 })) });
      const what = rows.length === 1 ? rows[0]!.name : `позиций: ${rows.length}`;
      onAdded(`Добавлено: ${what}, ${formatNumber(total.kcal)} ккал → ${MEAL_LABEL[mealType].toLowerCase()}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не удалось добавить');
      setSaving(false);
    }
  }

  return (
    <div className="sheet-form sheet-scroll" data-testid="photo-food">
      {preview && <img className="photo-preview" src={preview} alt="Ваш снимок" />}

      {busy && (
        <p className="muted" role="status">
          {file ? 'Распознаём еду на снимке…' : 'Считаем состав…'}
        </p>
      )}
      {error && (
        <p className="msg msg-error" role="alert">
          {error}
        </p>
      )}

      {!busy && rows.length > 0 && (
        <>
          <ul className="photo-items" aria-label="Распознанные блюда">
            {rows.map((r) => {
              const g = gramsOf(r);
              const n = validGrams(g) ? scale(r.per100, g) : null;
              return (
                <li className="photo-item" key={r.key}>
                  <div className="photo-item-head">
                    <span className="food-name">{r.name}</span>
                    <Button variant="ghost" aria-label={`Убрать: ${r.name}`} onClick={() => setRows((list) => list.filter((x) => x.key !== r.key))}>
                      Убрать
                    </Button>
                  </div>
                  <DecimalInput aria-label={`Вес: ${r.name}`} suffix="г" value={r.gramsText} onChange={(e) => patch(r.key, e.target.value)} />
                  <span className="food-meta">
                    {n ? `${formatNumber(n.kcal)} ккал · Б ${formatNumber(n.proteinG, 1)} · Ж ${formatNumber(n.fatG, 1)} · У ${formatNumber(n.carbsG, 1)}` : 'Укажите вес больше нуля'}
                  </span>
                </li>
              );
            })}
          </ul>
          <p className="muted small">Вес и состав определены примерно. Если знаете точный вес, поправьте его.</p>
          {note && (
            <p className="muted small" data-testid="photo-note">
              {note}
            </p>
          )}
          <Segmented label="Приём пищи" value={mealType} onChange={onMealType} options={MEAL_OPTIONS} />
          <div className="amount-preview" data-testid="photo-total">
            <strong>{formatNumber(total.kcal)} ккал</strong>
            <span>
              Б {formatNumber(total.proteinG, 1)} · Ж {formatNumber(total.fatG, 1)} · У {formatNumber(total.carbsG, 1)}
            </span>
          </div>
        </>
      )}

      {!busy && (
        <div className="photo-hint">
          <input
            className="input"
            aria-label="Уточнение для распознавания"
            placeholder="Уточнить: суп с индейкой, порция 400 г"
            maxLength={300}
            value={hint}
            onChange={(e) => setHint(e.target.value)}
          />
          <Button variant="secondary" onClick={() => void recognize(hint)}>
            Распознать заново
          </Button>
        </div>
      )}

      <div className="btn-row">
        {!busy && rows.length > 0 && (
          <Button disabled={!allValid || saving} onClick={() => void add()}>
            Добавить в дневник
          </Button>
        )}
        <Button variant="ghost" onClick={onBack}>
          Назад к поиску
        </Button>
      </div>
    </div>
  );
}
