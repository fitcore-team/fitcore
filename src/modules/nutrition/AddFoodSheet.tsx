import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useDbQuery } from '@/app/useDbQuery';
import { nutritionService } from '@/app/services';
import { formatNumber } from '@/core/calc/units';
import { Button, Segmented, Sheet } from '@/ui/components';
import { AUTO_FOCUS, DecimalInput, Field } from '@/ui/forms';
import { parseDecimal } from '../profile/validation';
import { MEAL_LABEL, MEAL_ORDER, defaultMealType, scale, type MealTypeKey } from './calc';
import { FoodForm } from './FoodForm';
import { PhotoFood } from './photo/PhotoFood';
import { photoAvailable } from './photo/recognize';
import { getFoodAccessCode, remoteFoodEnabled, setFoodAccessCode } from './photo/remote';
import { MAX_GRAMS, type FoodOption } from './service';
import type { FoodPortion } from '@/core/db/schemas';
import { FOOD_CATEGORIES } from './seed/foods';

const MEAL_OPTIONS = MEAL_ORDER.map((m) => ({ value: m, label: MEAL_LABEL[m] }));

/** Окно добавления еды: поиск → количество → добавить. Остаётся открытым, чтобы добавить несколько продуктов подряд. */
export function AddFoodSheet({
  open,
  onClose,
  userId,
  date,
  mealType,
}: {
  open: boolean;
  onClose: () => void;
  userId: string;
  date: string;
  mealType?: MealTypeKey;
}) {
  if (!open) return null;
  return <AddFood onClose={onClose} userId={userId} date={date} initialMeal={mealType ?? defaultMealType(new Date().getHours())} />;
}

function AddFood({ onClose, userId, date, initialMeal }: { onClose: () => void; userId: string; date: string; initialMeal: MealTypeKey }) {
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [selected, setSelectedRaw] = useState<{ option: FoodOption; portions: FoodPortion[] } | null>(null);

  // Загружаем порции перед показом поля веса, чтобы подстановка не прерывала ввод.
  async function select(option: FoodOption | null) {
    if (!option) return setSelectedRaw(null);
    const portions = option.kind === 'food' ? await nutritionService.getPortions(option.id) : [];
    setSelectedRaw({ option, portions });
  }
  const [creating, setCreating] = useState(false);
  const [mealType, setMealType] = useState<MealTypeKey>(initialMeal);
  const [added, setAdded] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query), 150);
    return () => clearTimeout(t);
  }, [query]);

  const results = useDbQuery(
    () => (debounced.trim() ? nutritionService.search(userId, debounced) : nutritionService.recent(userId)),
    [userId, debounced],
  );

  const [canPhoto, setCanPhoto] = useState(false);
  const [code, setCode] = useState(getFoodAccessCode);
  const [enteringCode, setEnteringCode] = useState(false);
  const codeValid = /^[A-Za-z0-9_-]{1,128}$/.test(code.trim());
  const [photo, setPhoto] = useState<File | null>(null);
  const [describing, setDescribing] = useState(false);
  const [draft, setDraft] = useState('');
  const [description, setDescription] = useState<string | null>(null);
  const backFromAi = () => {
    setPhoto(null);
    setDescription(null);
  };
  const photoInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let alive = true;
    void photoAvailable().then((ok) => alive && setCanPhoto(ok));
    return () => {
      alive = false;
    };
  }, []);

  const title = photo ? 'Еда по фото' : description ? 'Еда словами' : creating ? 'Новый продукт' : selected ? selected.option.name : 'Добавить еду';

  return (
    <Sheet open onClose={onClose} title={title}>
      {photo || description ? (
        <PhotoFood
          file={photo}
          description={description}
          userId={userId}
          date={date}
          mealType={mealType}
          onMealType={setMealType}
          onBack={backFromAi}
          onAdded={(message) => {
            setAdded(message);
            backFromAi();
            setDraft('');
            setDescribing(false);
          }}
        />
      ) : creating ? (
        <FoodForm
          userId={userId}
          initialName={query}
          onCancel={() => setCreating(false)}
          onSaved={(food) => {
            setCreating(false);
            if (food) void select({ kind: 'food', id: food.id, name: food.name, brand: food.brand, category: null, per100: food, own: true });
          }}
        />
      ) : selected ? (
        <AmountStep
          key={selected.option.id}
          option={selected.option}
          portions={selected.portions}
          mealType={mealType}
          onMealType={setMealType}
          onBack={() => void select(null)}
          onAdd={async (grams) => {
            const opt = selected.option;
            await nutritionService.addEntry(userId, { date, mealType, ref: { kind: opt.kind, id: opt.id }, grams });
            setAdded(`Добавлено: ${opt.name}, ${formatNumber(grams, 1)} г → ${MEAL_LABEL[mealType].toLowerCase()}`);
            void select(null);
            setQuery('');
          }}
        />
      ) : (
        <div className="sheet-form">
          {canPhoto && remoteFoodEnabled && (
            enteringCode ? (
              <form className="btn-row tight" onSubmit={(event) => {
                event.preventDefault();
                if (!codeValid) return;
                setFoodAccessCode(code.trim());
                setEnteringCode(false);
              }}>
                <input
                  className="input"
                  type="password"
                  aria-label="Код доступа к распознаванию"
                  placeholder="Код доступа"
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                  autoComplete="off"
                  maxLength={128}
                />
                <Button type="submit" disabled={!codeValid}>Сохранить код</Button>
              </form>
            ) : (
              <Button variant="ghost" onClick={() => setEnteringCode(true)}>
                {getFoodAccessCode() ? 'Изменить код доступа' : 'Ввести код для распознавания еды'}
              </Button>
            )
          )}
          {canPhoto && (!remoteFoodEnabled || (!enteringCode && getFoodAccessCode())) && (
            <>
              {remoteFoodEnabled && <p className="muted small">Для оценки фото или описание отправляется в Cloudflare Workers AI.</p>}
              <div className="btn-row tight">
                <Button variant="secondary" icon="camera" onClick={() => photoInput.current?.click()}>
                  Еда по фото
                </Button>
                <Button variant="secondary" onClick={() => setDescribing((v) => !v)} aria-expanded={describing}>
                  Описать словами
                </Button>
              </div>
              {describing && (
                <div className="photo-hint">
                  <textarea
                    className="input"
                    rows={2}
                    aria-label="Что вы съели"
                    placeholder="Два яйца, тост с маслом и кофе с молоком"
                    maxLength={1000}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                  />
                  <Button disabled={!draft.trim()} onClick={() => setDescription(draft.trim())}>
                    Посчитать
                  </Button>
                </div>
              )}
              <input
                ref={photoInput}
                type="file"
                accept="image/*"
                hidden
                aria-label="Снимок еды"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = ''; // чтобы тот же снимок можно было выбрать повторно
                  if (f) setPhoto(f);
                }}
              />
            </>
          )}
          <input
            className="input"
            type="search"
            placeholder="Поиск: гречка, творог, яблоко…"
            aria-label="Поиск продукта"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoFocus={AUTO_FOCUS}
          />
          {added && (
            <p className="msg msg-ok" role="status">
              {added}
            </p>
          )}
          <p className="list-caption">{debounced.trim() ? 'Результаты' : 'Недавние'}</p>
          <ul className="food-list" aria-label={debounced.trim() ? 'Результаты поиска' : 'Недавние продукты'}>
            {results?.map((r) => (
              <li key={`${r.kind}:${r.id}`}>
                <button type="button" className="food-option" onClick={() => void select(r)}>
                  <span className="food-name">
                    {r.name}
                    {r.kind === 'recipe' && <span className="badge">рецепт</span>}
                    {r.kind === 'food' && r.own && <span className="badge">мой</span>}
                  </span>
                  <span className="food-meta">
                    {formatNumber(r.per100.kcal100)} ккал/100 г
                    {r.lastGrams ? ` · обычно ${formatNumber(r.lastGrams)} г` : r.category ? ` · ${FOOD_CATEGORIES[r.category as keyof typeof FOOD_CATEGORIES] ?? ''}` : ''}
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {results && results.length === 0 && (
            <p className="muted small">{debounced.trim() ? 'Ничего не найдено.' : 'Здесь появятся продукты, которые вы вносите. Начните с поиска.'}</p>
          )}
          <div className="btn-row">
            <Button variant="secondary" onClick={() => setCreating(true)}>
              {debounced.trim() ? `Создать «${debounced.trim()}»` : 'Создать свой продукт'}
            </Button>
            <Button variant="ghost" onClick={onClose}>
              Готово
            </Button>
          </div>
        </div>
      )}
    </Sheet>
  );
}

function AmountStep({
  option,
  portions,
  mealType,
  onMealType,
  onBack,
  onAdd,
}: {
  option: FoodOption;
  portions: FoodPortion[];
  mealType: MealTypeKey;
  onMealType: (m: MealTypeKey) => void;
  onBack: () => void;
  onAdd: (grams: number) => Promise<void>;
}) {
  // вес по умолчанию: обычная порция пользователя → первая порция продукта → 100 г
  const [grams, setGrams] = useState(String(option.lastGrams ?? portions[0]?.grams ?? 100).replace('.', ','));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const typeGrams = (v: string) => {
    setGrams(v);
    setError(null);
  };

  const g = parseDecimal(grams);
  const tooMuch = g > MAX_GRAMS;
  const preview = Number.isFinite(g) && g > 0 && !tooMuch ? scale(option.per100, g) : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!preview) return setError('Укажите вес больше нуля');
    setBusy(true);
    setError(null);
    try {
      await onAdd(g);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось добавить');
      setBusy(false);
    }
  }

  return (
    <form className="sheet-form" onSubmit={submit} noValidate>
      <p className="muted small">
        На 100 г: {formatNumber(option.per100.kcal100)} ккал · Б {formatNumber(option.per100.protein100, 1)} · Ж {formatNumber(option.per100.fat100, 1)} · У{' '}
        {formatNumber(option.per100.carbs100, 1)}
      </p>
      <Field label="Количество" error={error ?? (tooMuch ? `Не больше ${MAX_GRAMS} г за раз` : undefined)}>
        {(fp) => <DecimalInput {...fp} suffix="г" value={grams} onChange={(e) => typeGrams(e.target.value)} autoFocus={AUTO_FOCUS} />}
      </Field>
      {portions.length > 0 && (
        <div className="chips" aria-label="Порции">
          {portions.map((p) => (
            <button key={p.id} type="button" className="chip" onClick={() => typeGrams(String(p.grams).replace('.', ','))}>
              {p.name} · {formatNumber(p.grams)} г
            </button>
          ))}
        </div>
      )}
      <Segmented label="Приём пищи" value={mealType} onChange={onMealType} options={MEAL_OPTIONS} />
      <div className="amount-preview" data-testid="amount-preview">
        <strong>{preview ? formatNumber(preview.kcal) : '—'} ккал</strong>
        <span>
          Б {preview ? formatNumber(preview.proteinG, 1) : '—'} · Ж {preview ? formatNumber(preview.fatG, 1) : '—'} · У {preview ? formatNumber(preview.carbsG, 1) : '—'}
        </span>
      </div>
      <div className="btn-row">
        <Button type="submit" disabled={busy || !preview}>
          Добавить
        </Button>
        <Button variant="ghost" onClick={onBack}>
          Назад к поиску
        </Button>
      </div>
    </form>
  );
}
