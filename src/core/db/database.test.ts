import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventBus } from '../events/bus';
import { exportAll, importAll, tableStats, BackupFormatError } from './backup';
import { createDatabase, SCHEMA_VERSION, type FitDB } from './database';
import { getMeta, recentActivity, setMeta } from './meta';
import { createRepositories, NotFoundError, ValidationError, type Repositories } from './repository';
import { TABLES, TABLE_NAMES } from './tables';
import { atomic } from './atomic';

let db: FitDB;
let bus: EventBus;
let repos: Repositories;
let tick = 0;
/** Детерминированные часы: каждая операция на 1 секунду позже. */
const clock = () => new Date(Date.UTC(2026, 10, 7, 10, 0, tick++)).toISOString();

beforeEach(async () => {
  tick = 0;
  db = createDatabase(`test-${crypto.randomUUID()}`);
  await db.open();
  bus = new EventBus();
  repos = createRepositories(db, bus, { clock });
});

afterEach(async () => {
  await db.delete();
});

const newUser = () =>
  repos.users.create({ displayName: 'Олег', email: null, locale: 'ru', unitSystem: 'metric', timezone: 'Europe/Moscow' });

describe('события транзакций', () => {
  it('доставляет события вложенной операции по порядку после фиксации внешней', async () => {
    const seen: string[] = [];
    bus.on('EntityCreated', (event) => {
      seen.push(event.payload.entityId);
    });

    const ids = await atomic(db, bus, async () => {
      const first = await newUser();
      const second = await atomic(db, bus, newUser);
      const third = await newUser();
      expect(seen).toEqual([]);
      return [first.id, second.id, third.id];
    });
    expect(seen).toEqual(ids);
  });

  it('доставляет события успешной записи, даже если параллельная операция откатилась', async () => {
    const seen: string[] = [];
    bus.on('EntityCreated', (event) => {
      seen.push(event.payload.entityId);
    });

    const committed = atomic(db, bus, async () => atomic(db, bus, newUser));
    const rejected = atomic(db, bus, async () => {
      await newUser();
      throw new Error('откат');
    });
    const [user, failed] = await Promise.allSettled([committed, rejected]);

    expect(user.status).toBe('fulfilled');
    expect(failed).toMatchObject({ status: 'rejected', reason: { message: 'откат' } });
    expect(seen).toEqual((await repos.users.getAll()).map((row) => row.id));
    expect(seen).toHaveLength(1);
  });
});

describe('схема БД', () => {
  it('все таблицы из реестра созданы', () => {
    expect(db.tables.map((t) => t.name).sort()).toEqual([...TABLE_NAMES].sort());
    expect(db.verno).toBe(SCHEMA_VERSION);
  });

  it('у каждой таблицы есть схема валидации', () => {
    for (const name of TABLE_NAMES) expect(TABLES[name].schema).toBeDefined();
  });
});

describe('репозиторий: создание', () => {
  it('заполняет служебные поля и пишет журнал', async () => {
    const user = await newUser();
    expect(user.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(user.createdAt).toBe(user.updatedAt);
    expect(user.deletedAt).toBeNull();

    const log = await recentActivity(db);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ entity: 'users', entityId: user.id, action: 'create' });
  });

  it('публикует событие EntityCreated', async () => {
    const handler = vi.fn();
    bus.on('EntityCreated', handler);
    const user = await newUser();
    expect(handler).toHaveBeenCalledOnce();
    expect(handler.mock.calls[0]![0].payload).toEqual({ entity: 'users', entityId: user.id });
  });

  it('отклоняет некорректные данные и ничего не пишет', async () => {
    await expect(
      repos.users.create({ displayName: '', email: null, locale: 'ru', unitSystem: 'metric', timezone: 'UTC' }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(await repos.users.count()).toBe(0);
    expect(await recentActivity(db)).toHaveLength(0);
  });

  it('проверяет межполевые правила (продукт ИЛИ рецепт)', async () => {
    const user = await newUser();
    const meal = await repos.meals.create({
      userId: user.id,
      localDate: '2026-11-07',
      mealType: 'breakfast',
      occurredAt: '2026-11-07T08:00:00.000Z',
      note: null,
    });
    const bad = {
      mealId: meal.id,
      foodId: meal.id,
      recipeId: meal.id,
      grams: 100,
      nameSnapshot: 'Гречка',
      kcal: 110,
      proteinG: 4,
      fatG: 1,
      carbsG: 21,
    };
    await expect(repos.mealItems.create(bad)).rejects.toThrow(/и на продукт, и на рецепт/);
  });

  it('проверяет диапазоны (повторения min ≤ max)', async () => {
    await expect(
      repos.programExercises.create({
        programDayId: crypto.randomUUID(),
        exerciseId: crypto.randomUUID(),
        order: 0,
        supersetGroup: null,
        sets: 3,
        repsMin: 12,
        repsMax: 8,
        intensityType: 'rpe',
        intensityValue: 8,
        restSec: 120,
        progressionRuleId: null,
        notes: null,
      }),
    ).rejects.toThrow(/Минимум повторений/);
  });
});

describe('репозиторий: изменение', () => {
  it('сохраняет diff в журнал и не трогает служебные поля', async () => {
    const user = await newUser();
    const updated = await repos.users.update(user.id, {
      displayName: 'Олег П.',
      // попытка подменить служебные поля игнорируется
      ...({ id: 'hack', createdAt: '2000-01-01T00:00:00.000Z' } as object),
    });
    expect(updated.id).toBe(user.id);
    expect(updated.createdAt).toBe(user.createdAt);
    expect(updated.updatedAt > user.updatedAt).toBe(true);

    const [last] = await recentActivity(db, 1);
    expect(last!.action).toBe('update');
    expect(last!.diff).toEqual({ displayName: { from: 'Олег', to: 'Олег П.' } });
  });

  it('изменение без разницы — не пишет ничего', async () => {
    const user = await newUser();
    const handler = vi.fn();
    bus.on('EntityUpdated', handler);
    const same = await repos.users.update(user.id, { displayName: 'Олег' });
    expect(same.updatedAt).toBe(user.updatedAt);
    expect(handler).not.toHaveBeenCalled();
    expect(await recentActivity(db)).toHaveLength(1);
  });

  it('некорректное изменение отклоняется, запись не портится', async () => {
    const user = await newUser();
    await expect(repos.users.update(user.id, { timezone: '' })).rejects.toBeInstanceOf(ValidationError);
    expect((await repos.users.get(user.id))!.timezone).toBe('Europe/Moscow');
  });

  it('нельзя изменить несуществующую или удалённую запись', async () => {
    await expect(repos.users.update(crypto.randomUUID(), { displayName: 'x' })).rejects.toBeInstanceOf(NotFoundError);
    const user = await newUser();
    await repos.users.softDelete(user.id);
    await expect(repos.users.update(user.id, { displayName: 'x' })).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('репозиторий: мягкое удаление', () => {
  it('скрывает запись, но хранит её и позволяет восстановить', async () => {
    const user = await newUser();
    await repos.users.softDelete(user.id);
    expect(await repos.users.get(user.id)).toBeUndefined();
    expect(await repos.users.get(user.id, { includeDeleted: true })).toBeDefined();
    expect(await repos.users.count()).toBe(0);
    expect(await repos.users.count({ includeDeleted: true })).toBe(1);

    const restored = await repos.users.restore(user.id);
    expect(restored.deletedAt).toBeNull();
    expect(await repos.users.count()).toBe(1);

    const actions = (await recentActivity(db)).map((e) => e.action);
    expect(actions).toEqual(['restore', 'delete', 'create']);
  });

  it('повторное удаление ничего не меняет', async () => {
    const user = await newUser();
    await repos.users.softDelete(user.id);
    await repos.users.softDelete(user.id);
    expect((await recentActivity(db)).filter((e) => e.action === 'delete')).toHaveLength(1);
  });
});

describe('выборки по индексам', () => {
  it('составной индекс [userId+localDate] без удалённых', async () => {
    const user = await newUser();
    const mk = (localDate: string, type: 'weight' | 'waist' = 'weight', value = 80) =>
      repos.bodyMetrics.create({
        userId: user.id,
        type,
        value,
        localDate,
        occurredAt: `${localDate}T07:00:00.000Z`,
        source: 'manual',
      });
    await mk('2026-11-06');
    const m2 = await mk('2026-11-07');
    await mk('2026-11-07', 'waist', 85);
    await repos.bodyMetrics.softDelete(m2.id);

    expect(await repos.bodyMetrics.where('[userId+localDate]', [user.id, '2026-11-07'])).toHaveLength(1);
    expect(await repos.bodyMetrics.where('[userId+type+localDate]', [user.id, 'weight', '2026-11-06'])).toHaveLength(1);
  });

  it('уникальный индекс сводок: одна сводка на пользователя в день', async () => {
    const user = await newUser();
    const summary = {
      userId: user.id,
      localDate: '2026-11-07',
      kcal: 0,
      proteinG: 0,
      fatG: 0,
      carbsG: 0,
      mealsCount: 0,
      targetKcal: null,
      targetProteinG: null,
      trained: false,
      workoutVolumeKg: 0,
      workingSets: 0,
      avgRpe: null,
      weightKg: null,
      weightTrendKg: null,
      sleepHours: null,
      energy: null,
      soreness: null,
      steps: null,
      computedAt: '2026-11-07T10:00:00.000Z',
    };
    await repos.dailySummaries.create(summary);
    await expect(repos.dailySummaries.create(summary)).rejects.toThrow();
  });
});

describe('служебные настройки', () => {
  it('сохраняет и читает значения', async () => {
    expect(await getMeta(db, 'currentUserId')).toBeUndefined();
    await setMeta(db, 'currentUserId', 'abc');
    expect(await getMeta(db, 'currentUserId')).toBe('abc');
  });
});

describe('экспорт и импорт', () => {
  it('полный цикл: экспорт → очистка → импорт возвращает те же данные', async () => {
    const user = await newUser();
    await repos.foods.create({
      ownerUserId: null,
      name: 'Гречка варёная',
      brand: null,
      barcode: null,
      kcal100: 110,
      protein100: 4.2,
      fat100: 1.1,
      carbs100: 21.3,
      fiber100: 2.7,
      source: 'seed',
      verified: true,
      category: 'cereals',
    });
    await repos.users.softDelete(user.id); // удалённые тоже экспортируются
    await setMeta(db, 'currentUserId', user.id);

    const backup = JSON.parse(JSON.stringify(await exportAll(db)));
    expect(backup.format).toBe('fitcore-backup');

    const db2 = createDatabase(`test-${crypto.randomUUID()}`);
    const report = await importAll(db2, backup, { mode: 'replace' });
    expect(report.rejected).toEqual([]);
    expect(await db2.users.get(user.id)).toEqual(await db.users.get(user.id));
    expect(await db2.foods.count()).toBe(1);
    expect(await db2.activityLog.count()).toBe(await db.activityLog.count());
    expect(await getMeta(db2, 'currentUserId')).toBe(user.id);
    await db2.delete();
  });

  it('некорректные строки отклоняются, корректные загружаются', async () => {
    const user = await newUser();
    const backup = JSON.parse(JSON.stringify(await exportAll(db)));
    backup.tables.users.push({ id: 'не-uuid', displayName: '' });
    backup.tables.unknownTable = [{ a: 1 }];
    const report = await importAll(db, backup, { mode: 'merge' });
    expect(report.imported.users).toBe(1);
    expect(report.rejected).toHaveLength(1);
    expect(report.skippedTables).toEqual(['unknownTable']);
    expect(await repos.users.get(user.id)).toBeDefined();
  });

  it('полная замена отклоняет неполные и повреждённые копии до очистки базы', async () => {
    const user = await newUser();
    const backup = await exportAll(db);
    for (const tables of [
      { users: backup.tables.users },
      backup.tables,
      { ...backup.tables, bodyMetrics: [{ id: 'битая строка' }] },
    ]) {
      await expect(importAll(db, { ...backup, tables }, { mode: 'replace' })).rejects.toThrow(/Текущие данные не изменены/);
      expect(await repos.users.get(user.id)).toBeDefined();
      expect((await exportAll(db)).tables).toEqual(backup.tables);
    }
  });

  it('слияние: более свежая версия побеждает', async () => {
    const user = await newUser();
    const oldBackup = JSON.parse(JSON.stringify(await exportAll(db)));
    await repos.users.update(user.id, { displayName: 'Новое имя' });
    await importAll(db, oldBackup, { mode: 'merge' });
    expect((await repos.users.get(user.id))!.displayName).toBe('Новое имя');
  });

  it('отклоняет чужой формат и копию из будущей версии', async () => {
    await expect(importAll(db, { foo: 1 }, { mode: 'replace' })).rejects.toBeInstanceOf(BackupFormatError);
    await expect(
      importAll(db, { format: 'fitcore-backup', schemaVersion: SCHEMA_VERSION + 1, tables: {} }, { mode: 'replace' }),
    ).rejects.toThrow(/более новой версией/);
    await expect(importAll(db, null, { mode: 'replace' })).rejects.toBeInstanceOf(BackupFormatError);
    await expect(importAll(db, { format: 'fitcore-backup', schemaVersion: 1, tables: {} }, { mode: 'replace' })).rejects.toThrow(/нет данных/);
    await expect(importAll(db, { format: 'fitcore-backup', schemaVersion: 1, tables: { users: [{ bad: true }] } }, { mode: 'merge' })).rejects.toThrow(/нет данных/);
  });

  it('статистика таблиц не считает удалённые', async () => {
    const a = await newUser();
    await newUser();
    await repos.users.softDelete(a.id);
    const stats = await tableStats(db);
    expect(stats.users).toBe(1);
    expect(stats.activityLog).toBe(3);
  });
});

describe('полная очистка', () => {
  it('удаляет всё, включая журнал и настройки', async () => {
    await newUser();
    await setMeta(db, 'currentUserId', 'x');
    const { wipeAll } = await import('./backup');
    await wipeAll(db);
    for (const name of TABLE_NAMES) expect(await db.table(name).count(), name).toBe(0);
  });
});
