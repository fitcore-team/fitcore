import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventBus } from '@/core/events/bus';
import { createDatabase, type FitDB } from '@/core/db/database';
import { createRepositories, type Repositories } from '@/core/db/repository';
import { defaultMealType, kcalConsistency, matchScore, normalize, recipePer100, rescale, scale } from './calc';
import { seedFoods, stableId } from './seed/seed';
import { NutritionService, NutritionError, summarizeRange, type TargetLike } from './service';

describe('расчёты', () => {
  const buckwheat = { kcal100: 313, protein100: 12.6, fat100: 3.3, carbs100: 57.1 };

  it('КБЖУ по весу и пересчёт из снимка', () => {
    expect(scale(buckwheat, 80)).toEqual({ kcal: 250.4, proteinG: 10.1, fatG: 2.6, carbsG: 45.7 });
    expect(rescale({ kcal: 200, proteinG: 10, fatG: 5, carbsG: 30 }, 100, 150)).toEqual({ kcal: 300, proteinG: 15, fatG: 7.5, carbsG: 45 });
    expect(rescale({ kcal: 200, proteinG: 10, fatG: 5, carbsG: 30 }, 0, 150).kcal).toBe(0);
  });

  it('рецепт: на 100 г готового блюда с учётом уварки', () => {
    const ing = [{ food: buckwheat, grams: 100 }];
    expect(recipePer100(ing, null).kcal100).toBe(313);
    expect(recipePer100(ing, 300).kcal100).toBeCloseTo(104.3, 1); // 100 г крупы → 300 г каши
    expect(recipePer100([], null).kcal100).toBe(0);
  });

  it('согласованность калорий', () => {
    expect(kcalConsistency(buckwheat).ok).toBe(true);
    expect(kcalConsistency({ kcal100: 900, protein100: 10, fat100: 1, carbs100: 10 }).ok).toBe(false);
  });

  it('поиск: начало слов, ё = е, все слова обязательны', () => {
    expect(matchScore('Гречка варёная', 'греч вар')).not.toBeNull();
    expect(matchScore('Гречка варёная', 'варен')).not.toBeNull();
    expect(matchScore('Гречка варёная', 'рис')).toBeNull();
    expect(matchScore('Гречка сухая', 'гречка')!).toBeGreaterThan(matchScore('Гречка с курицей', 'гречка')! - 1000);
    expect(normalize('  Сыр «Российский», 50%  ')).toBe('сыр российский 50%');
  });

  it('приём пищи по времени суток', () => {
    expect(defaultMealType(8)).toBe('breakfast');
    expect(defaultMealType(13)).toBe('lunch');
    expect(defaultMealType(19)).toBe('dinner');
    expect(defaultMealType(23)).toBe('snack');
    expect(defaultMealType(2)).toBe('snack');
  });
});

describe('NutritionService', () => {
  let db: FitDB;
  let bus: EventBus;
  let repos: Repositories;
  let svc: NutritionService;
  let today = '2026-11-07';
  let target: TargetLike | null;
  let training = false;
  const U = '11111111-1111-4111-8111-111111111111';
  const OTHER = '99999999-9999-4999-8999-999999999999';
  let buckwheat: string;
  let chicken: string;

  beforeEach(async () => {
    db = createDatabase(`nut-${crypto.randomUUID()}`);
    await db.open();
    bus = new EventBus();
    repos = createRepositories(db, bus);
    today = '2026-11-07';
    target = { kcal: 2000, proteinG: 150, fatG: 60, carbsG: 215, trainingDayKcalDelta: 280 };
    training = false;
    svc = new NutritionService(db, repos, bus, {
      getTargetOn: async () => target,
      isTrainingDay: async () => training,
      today: async () => today,
    });
    await seedFoods(db);
    buckwheat = await stableId('food:cereals:Гречка варёная');
    chicken = await stableId('food:poultry:Куриная грудка варёная');
  });

  afterEach(async () => {
    await db.delete();
  });

  const add = (grams: number, id = buckwheat, mealType: 'breakfast' | 'lunch' | 'dinner' | 'snack' = 'lunch', date = today) =>
    svc.addEntry(U, { date, mealType, ref: { kind: 'food', id }, grams });

  it('запись в дневник: снимок КБЖУ, итоги по приёму и дню, норма', async () => {
    const logged = vi.fn();
    bus.on('MealLogged', logged);
    await add(200);
    await add(150, chicken);
    await add(100, buckwheat, 'dinner');
    const day = await svc.getDay(U, today);
    const lunch = day.meals.find((m) => m.mealType === 'lunch')!;
    expect(lunch.items).toHaveLength(2);
    expect(lunch.items[0]).toMatchObject({ nameSnapshot: 'Гречка варёная', grams: 200, kcal: 220 });
    expect(day.totals.kcal).toBeCloseTo(220 + 205.5 + 110, 1);
    expect(day.target).toEqual({ kcal: 2000, proteinG: 150, fatG: 60, carbsG: 215 });
    expect(logged).toHaveBeenCalledTimes(3);
    // один приём пищи на тип в день
    expect(await db.meals.count()).toBe(2);
  });

  it('тренировочный день повышает норму', async () => {
    training = true;
    const day = await svc.getDay(U, today);
    expect(day.target!.kcal).toBe(2280);
    expect(day.trainingDay).toBe(true);
  });

  it('изменение продукта в справочнике не меняет историю', async () => {
    const item = await add(100);
    await repos.foods.update(buckwheat, { kcal100: 500, protein100: 30, fat100: 20, carbs100: 50 });
    const day = await svc.getDay(U, today);
    expect(day.meals.find((m) => m.mealType === 'lunch')!.items[0]!.kcal).toBe(item.kcal);
  });

  it('изменение веса порции и перенос в другой приём', async () => {
    const item = await add(100);
    await svc.updateEntry(U, item.id, { grams: 250, mealType: 'dinner' });
    const day = await svc.getDay(U, today);
    expect(day.meals.find((m) => m.mealType === 'lunch')!.items).toHaveLength(0);
    expect(day.meals.find((m) => m.mealType === 'dinner')!.items[0]).toMatchObject({ grams: 250, kcal: 275 });
    // пустой обед удалён
    expect((await repos.meals.getAll()).map((m) => m.mealType)).toEqual(['dinner']);
  });

  it('сохраняет и новый вес, и новый приём при параллельных правках порции', async () => {
    const item = await add(100);
    await Promise.all([
      svc.updateEntry(U, item.id, { grams: 250 }),
      svc.updateEntry(U, item.id, { mealType: 'dinner' }),
    ]);
    const day = await svc.getDay(U, today);
    expect(day.meals.find((m) => m.mealType === 'dinner')!.items[0]).toMatchObject({ grams: 250, kcal: 275 });
    expect((await repos.meals.getAll()).map((m) => m.mealType)).toEqual(['dinner']);
  });

  it('удаление: пустой приём пищи удаляется, событие MealDeleted', async () => {
    const deleted = vi.fn();
    bus.on('MealDeleted', deleted);
    const item = await add(100);
    await svc.removeEntry(U, item.id);
    expect((await svc.getDay(U, today)).totals.kcal).toBe(0);
    expect(deleted).toHaveBeenCalledOnce();
  });

  it('проверки: граммы, дата, чужие записи и продукты', async () => {
    await expect(add(0)).rejects.toThrow(NutritionError);
    await expect(add(-5)).rejects.toThrow(NutritionError);
    await expect(add(6000)).rejects.toThrow(/5000/);
    await expect(add(100, buckwheat, 'lunch', '2026-12-31')).rejects.toThrow(/неделю вперёд/);
    await expect(add(100, buckwheat, 'lunch', '2026-02-30')).rejects.toThrow(/дата/);
    await expect(add(100, crypto.randomUUID())).rejects.toThrow(/не найден/);
    const item = await add(100);
    await expect(svc.removeEntry(OTHER, item.id)).rejects.toThrow(/не найдена/);
    const { food } = await svc.createFood(OTHER, { name: 'Чужой', brand: null, kcal100: 100, protein100: 10, fat100: 2, carbs100: 10, fiber100: null, portions: [] });
    await expect(add(100, food.id)).rejects.toThrow(/не найден/);
  });

  it('поиск: находит продукты, часто используемые — выше, чужие продукты не видны', async () => {
    const res = await svc.search(U, 'греч');
    expect(res.length).toBeGreaterThan(1);
    expect(res.every((r) => r.name.toLowerCase().includes('греч'))).toBe(true);

    for (let i = 0; i < 3; i++) await add(100, await stableId('food:ready:Гречка с курицей'));
    expect((await svc.search(U, 'греч'))[0]!.name).toBe('Гречка с курицей');

    await svc.createFood(OTHER, { name: 'Гречневый секрет', brand: null, kcal100: 100, protein100: 10, fat100: 2, carbs100: 10, fiber100: null, portions: [] });
    expect((await svc.search(U, 'греч')).some((r) => r.name === 'Гречневый секрет')).toBe(false);
    expect(await svc.search(U, '')).toEqual([]);
  });

  it('недавние: последний вес порции, без дублей, свежие сверху', async () => {
    await add(180);
    await add(150, chicken);
    await add(220); // гречка ещё раз
    const recent = await svc.recent(U);
    expect(recent.map((r) => r.name)).toEqual(['Гречка варёная', 'Куриная грудка варёная']);
    expect(recent[0]).toMatchObject({ lastGrams: 220, uses: 2 });
  });

  it('копирование приёма пищи и дня («повторить вчера»)', async () => {
    const yesterday = '2026-11-06';
    await add(200, buckwheat, 'breakfast', yesterday);
    await add(150, chicken, 'lunch', yesterday);
    expect(await svc.copyMeal(U, { date: yesterday, mealType: 'breakfast' }, { date: today, mealType: 'breakfast' })).toBe(1);
    expect(await svc.copyDay(U, yesterday, today)).toBe(2);
    const day = await svc.getDay(U, today);
    expect(day.meals.find((m) => m.mealType === 'breakfast')!.items).toHaveLength(2);
    await expect(svc.copyDay(U, '2026-11-01', today)).rejects.toThrow(/пуст/);
  });

  it('шаблоны: сохранить, применить, удалить', async () => {
    await add(200, buckwheat, 'breakfast');
    await add(100, chicken, 'breakfast');
    const t = await svc.saveTemplate(U, 'Мой завтрак', today, 'breakfast');
    expect(t.items).toHaveLength(2);
    expect(await svc.applyTemplate(U, t.id, '2026-11-08', 'breakfast')).toBe(2);
    expect((await svc.getDay(U, '2026-11-08')).totals.kcal).toBe((await svc.getDay(U, today)).totals.kcal);
    await expect(svc.applyTemplate(OTHER, t.id, today, 'lunch')).rejects.toThrow(/не найден/);
    await svc.deleteTemplate(U, t.id);
    expect(await svc.listTemplates(U)).toEqual([]);
  });

  it('свои продукты: создание с порциями, предупреждение о несходящихся калориях, правка, удаление', async () => {
    const ok = await svc.createFood(U, {
      name: 'Протеиновый пудинг',
      brand: 'Бренд',
      kcal100: 90,
      protein100: 10,
      fat100: 1.5,
      carbs100: 8,
      fiber100: null,
      portions: [{ name: '1 стаканчик', grams: 200 }],
    });
    expect(ok.warning).toBeNull();
    expect(await svc.getPortions(ok.food.id)).toMatchObject([{ name: '1 стаканчик', grams: 200 }]);
    const bad = await svc.createFood(U, { name: 'Ошибка', brand: null, kcal100: 500, protein100: 1, fat100: 1, carbs100: 1, fiber100: null, portions: [] });
    expect(bad.warning).toMatch(/не сходится/);

    await svc.updateFood(U, ok.food.id, { name: 'Пудинг', brand: null, kcal100: 95, protein100: 10, fat100: 2, carbs100: 8, fiber100: null, portions: [] });
    expect((await repos.foods.get(ok.food.id))!.name).toBe('Пудинг');
    expect(await svc.getPortions(ok.food.id)).toEqual([]);
    await expect(svc.updateFood(OTHER, ok.food.id, { name: 'x', brand: null, kcal100: 1, protein100: 0, fat100: 0, carbs100: 0, fiber100: null, portions: [] })).rejects.toThrow();
    await expect(svc.deleteFood(U, buckwheat)).rejects.toThrow(/свои/);
    await svc.deleteFood(U, ok.food.id);
    expect(await svc.listOwnFoods(U)).toHaveLength(1);
  });

  it('рецепты: состав, на 100 г и на порцию, запись в дневник, правка', async () => {
    const dry = await stableId('food:cereals:Гречка сухая');
    const butter = await stableId('food:oils:Масло сливочное 82,5%');
    const r = await svc.createRecipe(U, {
      name: 'Гречка с маслом',
      servings: 3,
      totalWeightG: 600, // 200 г крупы разварились до 600 г
      ingredients: [
        { foodId: dry, grams: 200 },
        { foodId: butter, grams: 20 },
      ],
    });
    const full = await svc.getRecipe(U, r.id);
    const totalKcal = 313 * 2 + 748 * 0.2;
    expect(full.per100.kcal100).toBeCloseTo((totalKcal / 600) * 100, 0);
    expect(full.perServingG).toBe(200);
    expect(full.perServing.kcal).toBeCloseTo(totalKcal / 3, 0);

    const item = await svc.addEntry(U, { date: today, mealType: 'dinner', ref: { kind: 'recipe', id: r.id }, grams: 200 });
    expect(item.kcal).toBeCloseTo(totalKcal / 3, 0);
    expect(item.recipeId).toBe(r.id);
    expect((await svc.search(U, 'гречка с мас'))[0]).toMatchObject({ kind: 'recipe', name: 'Гречка с маслом' });

    await svc.updateRecipe(U, r.id, { name: 'Гречка с маслом', servings: 2, totalWeightG: null, ingredients: [{ foodId: dry, grams: 100 }] });
    const updated = await svc.getRecipe(U, r.id);
    expect(updated.ingredients).toHaveLength(1);
    expect(updated.per100.kcal100).toBe(313);
    // история дневника не изменилась
    expect((await svc.getDay(U, today)).totals.kcal).toBeCloseTo(item.kcal, 1);

    await expect(svc.createRecipe(U, { name: '', servings: 1, totalWeightG: null, ingredients: [{ foodId: dry, grams: 1 }] })).rejects.toThrow(/название/);
    await expect(svc.createRecipe(U, { name: 'x', servings: 1, totalWeightG: null, ingredients: [] })).rejects.toThrow(/ингредиент/);
    await expect(svc.createRecipe(U, { name: 'x', servings: 0, totalWeightG: null, ingredients: [{ foodId: dry, grams: 1 }] })).rejects.toThrow(/Порций/);
  });

  it('статистика за неделю', async () => {
    await add(1000, buckwheat, 'lunch', '2026-11-05'); // 1100 ккал
    await add(1800, buckwheat, 'lunch', '2026-11-06'); // 1980 ккал — в норме
    const days = await svc.getRange(U, '2026-11-01', '2026-11-07');
    expect(days).toHaveLength(7);
    const s = summarizeRange(days);
    expect(s).toMatchObject({ loggedDays: 2, totalDays: 7, avgKcal: 1540, daysOnTarget: 1 });
  });

  it('атомарность: сбой при записи не оставляет пустой приём пищи', async () => {
    vi.spyOn(repos.mealItems, 'create').mockRejectedValueOnce(new Error('сбой'));
    await expect(add(100)).rejects.toThrow('сбой');
    expect(await db.meals.count()).toBe(0);
  });
});
