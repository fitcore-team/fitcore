import Dexie, { type Table } from 'dexie';
import { TABLES, type RowOf, type TableName } from './tables';

export const DB_NAME = 'fitcore';

/**
 * Текущая версия схемы хранения.
 *
 * Как менять схему (миграция):
 *  1. Изменить таблицу в tables.ts (реестр всегда описывает ПОСЛЕДНЮЮ версию).
 *  2. Увеличить SCHEMA_VERSION и добавить блок в applyMigrations:
 *       db.version(N).stores({ только изменённые таблицы }).upgrade(tx => { перенос данных });
 *     Прошлые версии НЕ меняются — по ним проходят пользователи со старыми базами.
 *  3. Написать тест миграции в migrations.test.ts.
 */
export const SCHEMA_VERSION = 2;

type Tables = { [K in TableName]: Table<RowOf<K>, string> };

export type FitDB = Dexie & Tables;

/** Исходная схема IndexedDB. Изменения добавляются новыми миграциями. */
export const V1_STORES: Record<string, string> = {
  users: 'id',
  userProfiles: 'id, userId, [userId+effectiveFrom]',
  goals: 'id, userId, [userId+startedAt], [userId+status]',
  nutritionTargets: 'id, userId, [userId+effectiveFrom]',
  foods: 'id, ownerUserId, name, barcode',
  foodPortions: 'id, foodId',
  recipes: 'id, ownerUserId',
  recipeIngredients: 'id, recipeId, foodId',
  meals: 'id, userId, [userId+localDate]',
  mealItems: 'id, mealId, foodId, recipeId',
  exercises: 'id, ownerUserId, name, primaryMuscle',
  programs: 'id, ownerUserId, level',
  programDays: 'id, programId',
  programExercises: 'id, programDayId, exerciseId',
  progressionRules: 'id',
  userPrograms: 'id, userId, programId, [userId+status]',
  workoutSessions: 'id, userId, userProgramId, [userId+localDate], [userId+status]',
  workoutExercises: 'id, sessionId, exerciseId',
  workoutSets: 'id, workoutExerciseId',
  personalRecords: 'id, userId, exerciseId, [userId+exerciseId]',
  bodyMetrics: 'id, userId, [userId+localDate], [userId+type+localDate]',
  progressPhotos: 'id, userId, [userId+localDate]',
  dailyCheckins: 'id, userId, [userId+localDate]',
  dailySummaries: 'id, userId, &[userId+localDate]',
  insights: 'id, userId, ruleId, [userId+status]',
  activityLog: 'id, userId, entity, entityId, occurredAt',
  appMeta: 'key',
};

function applyMigrations(db: Dexie): void {
  db.version(1).stores(V1_STORES);

  // v2: категории продуктов и шаблоны приёмов пищи
  db.version(2)
    .stores({
      foods: TABLES.foods.indexes,
      mealTemplates: TABLES.mealTemplates.indexes,
    })
    .upgrade(async (tx) => {
      await tx
        .table('foods')
        .toCollection()
        .modify((f: { category?: string | null }) => {
          if (f.category === undefined) f.category = null;
        });
    });
}

/** Создаёт экземпляр БД. В тестах — с уникальным именем, в приложении — DB_NAME. */
export function createDatabase(name: string = DB_NAME): FitDB {
  const db = new Dexie(name) as FitDB;
  applyMigrations(db);
  return db;
}

/** Для тестов миграций: база только с версией 1. */
export function createDatabaseV1(name: string): Dexie {
  const db = new Dexie(name);
  db.version(1).stores(V1_STORES);
  return db;
}

export function tableOf<T extends TableName>(db: FitDB, name: T): Table<RowOf<T>, string> {
  return db.table(name) as Table<RowOf<T>, string>;
}
