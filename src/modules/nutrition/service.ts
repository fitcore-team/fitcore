/**
 * Модуль «Питание». Владелец таблиц foods, foodPortions, recipes, recipeIngredients, meals, mealItems, mealTemplates.
 * Нормы берёт у профиля, признак тренировочного дня — у модуля тренировок (через зависимости, не напрямую из таблиц).
 */
import type { EventBus } from '@/core/events/bus';
import { atomic } from '@/core/db/atomic';
import type { FitDB } from '@/core/db/database';
import type { Repositories } from '@/core/db/repository';
import type { Food, FoodPortion, Meal, MealItem, MealTemplate, Recipe, RecipeIngredient } from '@/core/db/schemas';
import { addDays, dateRange, isLocalDate, nowIso, type LocalDate } from '@/core/time/dates';
import { targetsForDay } from '../profile/targets';
import { suggestFoods, type FoodIdea } from './suggest';
import {
  MEAL_ORDER,
  ZERO,
  kcalConsistency,
  matchScore,
  recipePer100,
  rescale,
  scale,
  sum,
  type MealTypeKey,
  type Nutrients,
  type Per100,
} from './calc';

export type FoodRef = { kind: 'food'; id: string } | { kind: 'recipe'; id: string };

export interface TargetLike {
  kcal: number;
  proteinG: number;
  fatG: number;
  carbsG: number;
  trainingDayKcalDelta: number;
}

export interface NutritionDeps {
  getTargetOn(userId: string, date: LocalDate): Promise<TargetLike | null>;
  isTrainingDay(userId: string, date: LocalDate): Promise<boolean>;
  today(userId: string): Promise<LocalDate>;
}

export interface FoodOption {
  kind: 'food' | 'recipe';
  id: string;
  name: string;
  brand: string | null;
  category: string | null;
  per100: Per100;
  own: boolean;
  lastGrams?: number;
  uses?: number;
}

export interface DayMeal {
  mealType: MealTypeKey;
  mealId: string | null;
  items: MealItem[];
  totals: Nutrients;
}

export interface DayView {
  date: LocalDate;
  meals: DayMeal[];
  totals: Nutrients;
  target: Nutrients | null;
  trainingDay: boolean;
}

export interface RangeDay {
  date: LocalDate;
  totals: Nutrients;
  logged: boolean;
  target: Nutrients | null;
}

export interface FoodInput {
  name: string;
  brand: string | null;
  kcal100: number;
  protein100: number;
  fat100: number;
  carbs100: number;
  fiber100: number | null;
  portions: { name: string; grams: number }[];
}

export interface RecipeInput {
  name: string;
  servings: number;
  totalWeightG: number | null;
  ingredients: { foodId: string; grams: number }[];
}

export class NutritionError extends Error {}

export const MAX_GRAMS = 5000;
const MAX_DAYS_AHEAD = 7;

export class NutritionService {
  constructor(
    private db: FitDB,
    private repos: Repositories,
    private bus: EventBus,
    private deps: NutritionDeps,
  ) {}

  // ───────────────────────── Чтение дневника ─────────────────────────

  private async mealsBetween(userId: string, from: LocalDate, to: LocalDate): Promise<Meal[]> {
    return this.db.meals
      .where('[userId+localDate]')
      .between([userId, from], [userId, to], true, true)
      .filter((m) => !m.deletedAt)
      .toArray();
  }

  private async itemsOf(mealIds: string[]): Promise<MealItem[]> {
    if (!mealIds.length) return [];
    const rows = await this.db.mealItems.where('mealId').anyOf(mealIds).filter((i) => !i.deletedAt).toArray();
    return rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async getDay(userId: string, date: LocalDate): Promise<DayView> {
    const meals = await this.mealsBetween(userId, date, date);
    const items = await this.itemsOf(meals.map((m) => m.id));
    const dayMeals: DayMeal[] = MEAL_ORDER.map((mealType) => {
      const ofType = meals.filter((m) => m.mealType === mealType);
      const ids = new Set(ofType.map((m) => m.id));
      const mealItems = items.filter((i) => ids.has(i.mealId));
      return { mealType, mealId: ofType[0]?.id ?? null, items: mealItems, totals: sum(mealItems) };
    });
    const [rawTarget, trainingDay] = await Promise.all([
      this.deps.getTargetOn(userId, date),
      this.deps.isTrainingDay(userId, date),
    ]);
    return {
      date,
      meals: dayMeals,
      totals: sum(items),
      target: rawTarget ? targetsForDay(rawTarget, trainingDay) : null,
      trainingDay,
    };
  }

  private async itemsByDate(userId: string, from: LocalDate, to: LocalDate): Promise<Map<LocalDate, MealItem[]>> {
    const meals = await this.mealsBetween(userId, from, to);
    const items = await this.itemsOf(meals.map((m) => m.id));
    const dateOfMeal = new Map(meals.map((m) => [m.id, m.localDate]));
    const byDate = new Map<string, MealItem[]>();
    for (const i of items) {
      const d = dateOfMeal.get(i.mealId)!;
      const list = byDate.get(d);
      if (list) list.push(i);
      else byDate.set(d, [i]);
    }
    return byDate;
  }

  async loggedDates(userId: string, from: LocalDate, to: LocalDate): Promise<Set<LocalDate>> {
    return new Set((await this.itemsByDate(userId, from, to)).keys());
  }

  async getRange(userId: string, from: LocalDate, to: LocalDate): Promise<RangeDay[]> {
    const byDate = await this.itemsByDate(userId, from, to);
    return Promise.all(
      dateRange(from, to).map(async (date) => {
        const list = byDate.get(date) ?? [];
        const [t, training] = await Promise.all([this.deps.getTargetOn(userId, date), this.deps.isTrainingDay(userId, date)]);
        return { date, totals: sum(list), logged: list.length > 0, target: t ? targetsForDay(t, training) : null };
      }),
    );
  }

  // ───────────────────────── Справочник ─────────────────────────

  private canUse(row: { ownerUserId: string | null; deletedAt: string | null }, userId: string): boolean {
    return !row.deletedAt && (row.ownerUserId === null || row.ownerUserId === userId);
  }

  private async recipeNutrition(recipe: Recipe): Promise<{ per100: Per100; totalWeightG: number; ingredients: (RecipeIngredient & { food: Food | undefined })[] }> {
    const rows = await this.db.recipeIngredients.where('recipeId').equals(recipe.id).filter((r) => !r.deletedAt).toArray();
    const foods = await this.db.foods.bulkGet(rows.map((r) => r.foodId));
    const ingredients = rows.map((r, i) => ({ ...r, food: foods[i] }));
    const valid = ingredients.filter((i): i is RecipeIngredient & { food: Food } => Boolean(i.food));
    const per100 = recipePer100(valid.map((i) => ({ food: i.food, grams: i.grams })), recipe.totalWeightG);
    const totalWeightG = recipe.totalWeightG ?? valid.reduce((a, i) => a + i.grams, 0);
    return { per100, totalWeightG, ingredients };
  }

  async resolve(userId: string, ref: FoodRef): Promise<FoodOption> {
    if (ref.kind === 'food') {
      const food = await this.db.foods.get(ref.id);
      if (!food || !this.canUse(food, userId)) throw new NutritionError('Продукт не найден');
      return { kind: 'food', id: food.id, name: food.name, brand: food.brand, category: food.category, per100: food, own: food.ownerUserId === userId };
    }
    const recipe = await this.db.recipes.get(ref.id);
    if (!recipe || !this.canUse(recipe, userId)) throw new NutritionError('Рецепт не найден');
    const { per100 } = await this.recipeNutrition(recipe);
    return { kind: 'recipe', id: recipe.id, name: recipe.name, brand: null, category: null, per100, own: true };
  }

  async getPortions(foodId: string): Promise<FoodPortion[]> {
    return this.repos.foodPortions.where('foodId', foodId);
  }

  /** Сколько раз пользователь ел каждый продукт/рецепт за последние days дней + последний вес порции. */
  private async usage(userId: string, days: number): Promise<Map<string, { count: number; lastGrams: number; last: string }>> {
    const today = await this.deps.today(userId);
    const meals = await this.mealsBetween(userId, addDays(today, -days), addDays(today, MAX_DAYS_AHEAD));
    const dateOf = new Map(meals.map((m) => [m.id, m.localDate]));
    const items = await this.itemsOf(meals.map((m) => m.id));
    const map = new Map<string, { count: number; lastGrams: number; last: string }>();
    for (const i of items) {
      if (!i.foodId && !i.recipeId) continue; // записи по фото не связаны со справочником
      const key = i.foodId ? `food:${i.foodId}` : `recipe:${i.recipeId}`;
      const stamp = `${dateOf.get(i.mealId)}|${i.createdAt}`;
      const cur = map.get(key);
      if (!cur) map.set(key, { count: 1, lastGrams: i.grams, last: stamp });
      else {
        cur.count++;
        if (stamp > cur.last) {
          cur.last = stamp;
          cur.lastGrams = i.grams;
        }
      }
    }
    return map;
  }

  /** Поиск по продуктам и рецептам. Часто используемые и свои — выше. */
  async search(userId: string, query: string, limit = 40): Promise<FoodOption[]> {
    const [foods, recipes, usage] = await Promise.all([
      this.db.foods.filter((f) => this.canUse(f, userId)).toArray(),
      this.db.recipes.filter((r) => r.ownerUserId === userId && !r.deletedAt).toArray(),
      this.usage(userId, 60),
    ]);
    const scored: { score: number; opt: FoodOption }[] = [];
    for (const f of foods) {
      const s = matchScore(`${f.name} ${f.brand ?? ''}`, query);
      if (s === null) continue;
      const u = usage.get(`food:${f.id}`);
      scored.push({
        score: s + Math.min(u?.count ?? 0, 20) * 15 + (f.ownerUserId ? 30 : 0),
        opt: { kind: 'food', id: f.id, name: f.name, brand: f.brand, category: f.category, per100: f, own: f.ownerUserId === userId, lastGrams: u?.lastGrams, uses: u?.count },
      });
    }
    for (const r of recipes) {
      const s = matchScore(r.name, query);
      if (s === null) continue;
      const u = usage.get(`recipe:${r.id}`);
      const { per100 } = await this.recipeNutrition(r);
      scored.push({
        score: s + Math.min(u?.count ?? 0, 20) * 15 + 30,
        opt: { kind: 'recipe', id: r.id, name: r.name, brand: null, category: null, per100, own: true, lastGrams: u?.lastGrams, uses: u?.count },
      });
    }
    return scored.sort((a, b) => b.score - a.score).slice(0, limit).map((s) => s.opt);
  }

  /** Недавние продукты (последние 30 дней), с весом последней порции. */
  async recent(userId: string, limit = 20): Promise<FoodOption[]> {
    const usage = await this.usage(userId, 30);
    const sorted = [...usage.entries()].sort((a, b) => b[1].last.localeCompare(a[1].last)).slice(0, limit * 2);
    const out: FoodOption[] = [];
    for (const [key, u] of sorted) {
      const [kind, id] = key.split(':') as ['food' | 'recipe', string];
      try {
        out.push({ ...(await this.resolve(userId, { kind, id })), lastGrams: u.lastGrams, uses: u.count });
      } catch {
        // продукт удалён — в недавних не показываем
      }
      if (out.length >= limit) break;
    }
    return out;
  }

  // ───────────────────────── Запись в дневник ─────────────────────────

  private async checkDate(userId: string, date: LocalDate) {
    if (!isLocalDate(date)) throw new NutritionError('Некорректная дата');
    const today = await this.deps.today(userId);
    if (date > addDays(today, MAX_DAYS_AHEAD)) throw new NutritionError('Можно планировать не дальше чем на неделю вперёд');
  }

  private checkGrams(grams: number) {
    if (!Number.isFinite(grams) || grams <= 0) throw new NutritionError('Укажите количество больше нуля');
    if (grams > MAX_GRAMS) throw new NutritionError(`Не больше ${MAX_GRAMS} г за раз`);
  }

  /** Приём пищи на дату: существующий или новый (внутри atomic). */
  private async mealFor(userId: string, date: LocalDate, mealType: MealTypeKey): Promise<Meal> {
    const existing = (await this.mealsBetween(userId, date, date)).find((m) => m.mealType === mealType);
    if (existing) return existing;
    return this.repos.meals.create({ userId, localDate: date, mealType, occurredAt: nowIso(), note: null });
  }

  /** Что съесть, чтобы добрать белок на этот день: сначала привычное, затем лучшее из базы. */
  async proteinIdeas(userId: string, date: LocalDate): Promise<FoodIdea[]> {
    const day = await this.getDay(userId, date);
    if (!day.target) return [];
    const left = { kcal: day.target.kcal - day.totals.kcal, proteinG: day.target.proteinG - day.totals.proteinG };
    if (left.proteinG < 15) return [];
    const [recent, foods] = await Promise.all([this.recent(userId, 20), this.db.foods.filter((f) => this.canUse(f, userId)).toArray()]);
    const leanFirst = [...foods].sort((a, b) => b.protein100 / Math.max(b.kcal100, 1) - a.protein100 / Math.max(a.kcal100, 1));
    return suggestFoods(left, [
      ...recent.filter((r) => r.kind === 'food').map((r) => ({ id: r.id, name: r.name, per100: r.per100 })),
      ...leanFirst.map((f) => ({ id: f.id, name: f.name, per100: f })),
    ]);
  }

  async addEntry(userId: string, e: { date: LocalDate; mealType: MealTypeKey; ref: FoodRef; grams: number }): Promise<MealItem> {
    this.checkGrams(e.grams);
    await this.checkDate(userId, e.date);
    const opt = await this.resolve(userId, e.ref);
    return atomic(this.db, this.bus, async () => {
      const meal = await this.mealFor(userId, e.date, e.mealType);
      const item = await this.repos.mealItems.create({
        mealId: meal.id,
        foodId: e.ref.kind === 'food' ? e.ref.id : null,
        recipeId: e.ref.kind === 'recipe' ? e.ref.id : null,
        grams: Math.round(e.grams * 10) / 10,
        nameSnapshot: opt.name,
        ...scale(opt.per100, e.grams),
      });
      await this.bus.publish('MealLogged', { mealId: meal.id }, { userId, localDate: e.date });
      return item;
    });
  }

  /** Записать блюда, распознанные по фото, одной транзакцией. КБЖУ хранятся в записи, справочник не меняется. */
  async addFromPhoto(
    userId: string,
    e: { date: LocalDate; mealType: MealTypeKey; items: { name: string; grams: number; per100: Per100 }[] },
  ): Promise<MealItem[]> {
    if (!e.items.length) throw new NutritionError('Нечего добавлять');
    for (const i of e.items) this.checkGrams(i.grams);
    await this.checkDate(userId, e.date);
    return atomic(this.db, this.bus, async () => {
      const meal = await this.mealFor(userId, e.date, e.mealType);
      const created: MealItem[] = [];
      for (const i of e.items) {
        created.push(
          await this.repos.mealItems.create({
            mealId: meal.id,
            foodId: null,
            recipeId: null,
            grams: Math.round(i.grams * 10) / 10,
            nameSnapshot: i.name,
            ...scale(i.per100, i.grams),
          }),
        );
      }
      await this.bus.publish('MealLogged', { mealId: meal.id }, { userId, localDate: e.date });
      return created;
    });
  }

  private async ownedItem(userId: string, itemId: string): Promise<{ item: MealItem; meal: Meal }> {
    const item = await this.repos.mealItems.get(itemId);
    const meal = item ? await this.repos.meals.get(item.mealId) : undefined;
    if (!item || !meal || meal.userId !== userId) throw new NutritionError('Запись не найдена');
    return { item, meal };
  }

  /** Изменить вес порции и/или перенести в другой приём пищи. КБЖУ пересчитываются из снимка. */
  async updateEntry(userId: string, itemId: string, patch: { grams?: number; mealType?: MealTypeKey }): Promise<void> {
    if (patch.grams !== undefined) this.checkGrams(patch.grams);
    await atomic(this.db, this.bus, async () => {
      const { item, meal } = await this.ownedItem(userId, itemId);
      let mealId = item.mealId;
      if (patch.mealType && patch.mealType !== meal.mealType) {
        mealId = (await this.mealFor(userId, meal.localDate, patch.mealType)).id;
      }
      const grams = patch.grams !== undefined ? Math.round(patch.grams * 10) / 10 : item.grams;
      await this.repos.mealItems.update(itemId, { mealId, grams, ...rescale(item, item.grams, grams) });
      if (mealId !== item.mealId) await this.cleanupMeal(meal.id);
      await this.bus.publish('MealEdited', { mealId }, { userId, localDate: meal.localDate });
    });
  }

  async removeEntry(userId: string, itemId: string): Promise<void> {
    await atomic(this.db, this.bus, async () => {
      const { meal } = await this.ownedItem(userId, itemId);
      await this.repos.mealItems.softDelete(itemId);
      const emptied = await this.cleanupMeal(meal.id);
      await this.bus.publish(emptied ? 'MealDeleted' : 'MealEdited', { mealId: meal.id }, { userId, localDate: meal.localDate });
    });
  }

  /** Пустой приём пищи удаляется. Возвращает true, если удалён. */
  private async cleanupMeal(mealId: string): Promise<boolean> {
    const left = await this.repos.mealItems.where('mealId', mealId);
    if (left.length) return false;
    await this.repos.meals.softDelete(mealId);
    return true;
  }

  private async copyItems(userId: string, items: MealItem[], date: LocalDate, mealType: MealTypeKey): Promise<number> {
    if (!items.length) return 0;
    const meal = await this.mealFor(userId, date, mealType);
    for (const i of items) {
      await this.repos.mealItems.create({
        mealId: meal.id,
        foodId: i.foodId,
        recipeId: i.recipeId,
        grams: i.grams,
        nameSnapshot: i.nameSnapshot,
        kcal: i.kcal,
        proteinG: i.proteinG,
        fatG: i.fatG,
        carbsG: i.carbsG,
      });
    }
    await this.bus.publish('MealLogged', { mealId: meal.id }, { userId, localDate: date });
    return items.length;
  }

  /** «Повторить»: копирует приём пищи из другого дня. Значения берутся из снимков — как было съедено. */
  async copyMeal(userId: string, from: { date: LocalDate; mealType: MealTypeKey }, to: { date: LocalDate; mealType: MealTypeKey }): Promise<number> {
    await this.checkDate(userId, to.date);
    const day = await this.getDay(userId, from.date);
    const items = day.meals.find((m) => m.mealType === from.mealType)!.items;
    if (!items.length) throw new NutritionError('Нечего копировать: этот приём пищи пуст');
    return atomic(this.db, this.bus, () => this.copyItems(userId, items, to.date, to.mealType));
  }

  async copyDay(userId: string, fromDate: LocalDate, toDate: LocalDate): Promise<number> {
    await this.checkDate(userId, toDate);
    const day = await this.getDay(userId, fromDate);
    if (!day.meals.some((m) => m.items.length)) throw new NutritionError('Нечего копировать: день пуст');
    return atomic(this.db, this.bus, async () => {
      let n = 0;
      for (const m of day.meals) n += await this.copyItems(userId, m.items, toDate, m.mealType);
      return n;
    });
  }

  // ───────────────────────── Шаблоны ─────────────────────────

  async saveTemplate(userId: string, name: string, date: LocalDate, mealType: MealTypeKey): Promise<MealTemplate> {
    const day = await this.getDay(userId, date);
    const items = day.meals.find((m) => m.mealType === mealType)!.items;
    if (!items.length) throw new NutritionError('Приём пищи пуст — нечего сохранять');
    if (!name.trim()) throw new NutritionError('Введите название шаблона');
    return this.repos.mealTemplates.create({
      userId,
      name: name.trim(),
      mealType,
      items: items.map((i) => ({
        foodId: i.foodId,
        recipeId: i.recipeId,
        grams: i.grams,
        nameSnapshot: i.nameSnapshot,
        kcal: i.kcal,
        proteinG: i.proteinG,
        fatG: i.fatG,
        carbsG: i.carbsG,
      })),
    });
  }

  async listTemplates(userId: string): Promise<MealTemplate[]> {
    return (await this.repos.mealTemplates.where('userId', userId)).sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  }

  async applyTemplate(userId: string, templateId: string, date: LocalDate, mealType: MealTypeKey): Promise<number> {
    const t = await this.repos.mealTemplates.get(templateId);
    if (!t || t.userId !== userId) throw new NutritionError('Шаблон не найден');
    await this.checkDate(userId, date);
    const items = t.items.map((i) => ({ ...i, id: '', mealId: '', createdAt: '', updatedAt: '', deletedAt: null })) as MealItem[];
    return atomic(this.db, this.bus, () => this.copyItems(userId, items, date, mealType));
  }

  async deleteTemplate(userId: string, templateId: string): Promise<void> {
    const t = await this.repos.mealTemplates.get(templateId);
    if (!t || t.userId !== userId) throw new NutritionError('Шаблон не найден');
    await this.repos.mealTemplates.softDelete(templateId);
  }

  // ───────────────────────── Свои продукты ─────────────────────────

  async listOwnFoods(userId: string): Promise<Food[]> {
    return (await this.repos.foods.where('ownerUserId', userId)).sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  }

  /** Создаёт свой продукт. Возвращает предупреждение, если калории не сходятся с БЖУ (но сохраняет). */
  async createFood(userId: string, input: FoodInput): Promise<{ food: Food; warning: string | null }> {
    const food = await atomic(this.db, this.bus, async () => {
      const f = await this.repos.foods.create({
        ownerUserId: userId,
        name: input.name.trim(),
        brand: input.brand?.trim() || null,
        barcode: null,
        kcal100: input.kcal100,
        protein100: input.protein100,
        fat100: input.fat100,
        carbs100: input.carbs100,
        fiber100: input.fiber100,
        source: 'user',
        verified: false,
        category: null,
      });
      for (const p of input.portions) await this.repos.foodPortions.create({ foodId: f.id, name: p.name.trim(), grams: p.grams });
      return f;
    });
    return { food, warning: consistencyWarning(input) };
  }

  async updateFood(userId: string, foodId: string, input: FoodInput): Promise<{ warning: string | null }> {
    const food = await this.repos.foods.get(foodId);
    if (!food || food.ownerUserId !== userId) throw new NutritionError('Можно менять только свои продукты');
    await atomic(this.db, this.bus, async () => {
      await this.repos.foods.update(foodId, {
        name: input.name.trim(),
        brand: input.brand?.trim() || null,
        kcal100: input.kcal100,
        protein100: input.protein100,
        fat100: input.fat100,
        carbs100: input.carbs100,
        fiber100: input.fiber100,
      });
      for (const p of await this.getPortions(foodId)) await this.repos.foodPortions.softDelete(p.id);
      for (const p of input.portions) await this.repos.foodPortions.create({ foodId, name: p.name.trim(), grams: p.grams });
    });
    return { warning: consistencyWarning(input) };
  }

  async deleteFood(userId: string, foodId: string): Promise<void> {
    const food = await this.repos.foods.get(foodId);
    if (!food || food.ownerUserId !== userId) throw new NutritionError('Можно удалять только свои продукты');
    await this.repos.foods.softDelete(foodId);
  }

  // ───────────────────────── Рецепты ─────────────────────────

  private async checkRecipe(userId: string, input: RecipeInput) {
    if (!input.name.trim()) throw new NutritionError('Введите название рецепта');
    if (!input.ingredients.length) throw new NutritionError('Добавьте хотя бы один ингредиент');
    if (!Number.isInteger(input.servings) || input.servings < 1) throw new NutritionError('Порций должно быть не меньше одной');
    for (const i of input.ingredients) {
      this.checkGrams(i.grams);
      const f = await this.db.foods.get(i.foodId);
      if (!f || !this.canUse(f, userId)) throw new NutritionError('Ингредиент не найден');
    }
    if (input.totalWeightG !== null && !(input.totalWeightG > 0)) throw new NutritionError('Вес готового блюда должен быть больше нуля');
  }

  async createRecipe(userId: string, input: RecipeInput): Promise<Recipe> {
    await this.checkRecipe(userId, input);
    return atomic(this.db, this.bus, async () => {
      const r = await this.repos.recipes.create({ ownerUserId: userId, name: input.name.trim(), servings: input.servings, totalWeightG: input.totalWeightG });
      for (const i of input.ingredients) await this.repos.recipeIngredients.create({ recipeId: r.id, foodId: i.foodId, grams: i.grams });
      return r;
    });
  }

  async updateRecipe(userId: string, recipeId: string, input: RecipeInput): Promise<void> {
    const r = await this.repos.recipes.get(recipeId);
    if (!r || r.ownerUserId !== userId) throw new NutritionError('Рецепт не найден');
    await this.checkRecipe(userId, input);
    await atomic(this.db, this.bus, async () => {
      await this.repos.recipes.update(recipeId, { name: input.name.trim(), servings: input.servings, totalWeightG: input.totalWeightG });
      for (const old of await this.repos.recipeIngredients.where('recipeId', recipeId)) await this.repos.recipeIngredients.softDelete(old.id);
      for (const i of input.ingredients) await this.repos.recipeIngredients.create({ recipeId, foodId: i.foodId, grams: i.grams });
    });
  }

  async deleteRecipe(userId: string, recipeId: string): Promise<void> {
    const r = await this.repos.recipes.get(recipeId);
    if (!r || r.ownerUserId !== userId) throw new NutritionError('Рецепт не найден');
    await this.repos.recipes.softDelete(recipeId);
  }

  async getRecipe(userId: string, recipeId: string) {
    const r = await this.repos.recipes.get(recipeId);
    if (!r || r.ownerUserId !== userId) throw new NutritionError('Рецепт не найден');
    const n = await this.recipeNutrition(r);
    const perServingG = n.totalWeightG / r.servings;
    return { recipe: r, ...n, perServingG, perServing: scale(n.per100, perServingG) };
  }

  async listRecipes(userId: string) {
    const rows = (await this.repos.recipes.where('ownerUserId', userId)).sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    return Promise.all(rows.map((r) => this.getRecipe(userId, r.id)));
  }
}

function consistencyWarning(p: Per100): string | null {
  const c = kcalConsistency(p);
  return c.ok ? null : `Калорийность (${p.kcal100}) не сходится с БЖУ (≈${c.expected} ккал). Проверьте этикетку.`;
}

/** Сводка за период: средние по дням, где питание внесено. */
export function summarizeRange(days: RangeDay[]) {
  const logged = days.filter((d) => d.logged);
  const avg = logged.length ? sum(logged.map((d) => d.totals)) : { ...ZERO };
  const n = Math.max(logged.length, 1);
  const onTarget = logged.filter((d) => d.target && Math.abs(d.totals.kcal - d.target.kcal) <= d.target.kcal * 0.1).length;
  return {
    loggedDays: logged.length,
    totalDays: days.length,
    avgKcal: Math.round(avg.kcal / n),
    avgProteinG: Math.round(avg.proteinG / n),
    avgFatG: Math.round(avg.fatG / n),
    avgCarbsG: Math.round(avg.carbsG / n),
    daysOnTarget: onTarget,
  };
}
