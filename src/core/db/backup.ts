import type { z } from 'zod';
import type { EventBus } from '../events/bus';
import { nowIso } from '../time/dates';
import { SCHEMA_VERSION, V1_STORES, tableOf, type FitDB } from './database';
import { TABLES, TABLE_NAMES, type TableName } from './tables';

export const BACKUP_FORMAT = 'fitcore-backup';

export interface Backup {
  format: typeof BACKUP_FORMAT;
  schemaVersion: number;
  exportedAt: string;
  tables: Partial<Record<TableName, unknown[]>>;
}

/** Полная выгрузка базы (включая удалённые записи и журнал). */
export async function exportAll(db: FitDB): Promise<Backup> {
  const tables: Partial<Record<TableName, unknown[]>> = {};
  await db.transaction('r', TABLE_NAMES.map((n) => db.table(n)), async () => {
    for (const name of TABLE_NAMES) tables[name] = await db.table(name).toArray();
  });
  return { format: BACKUP_FORMAT, schemaVersion: SCHEMA_VERSION, exportedAt: nowIso(), tables };
}

export interface ImportReport {
  imported: Partial<Record<TableName, number>>;
  rejected: { table: string; index: number; reason: string }[];
  skippedTables: string[];
}

export class BackupFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BackupFormatError';
  }
}

/**
 * Загрузка резервной копии.
 *  - replace — база очищается и заполняется копией;
 *  - merge   — записи добавляются; при совпадении id побеждает более свежая (updatedAt).
 * При замене нужна полная копия без повреждённых строк. При объединении ошибки попадают в отчёт.
 * Всё выполняется одной транзакцией: при сбое база остаётся как была.
 */
export async function importAll(
  db: FitDB,
  data: unknown,
  opts: { mode: 'replace' | 'merge'; bus?: EventBus },
): Promise<ImportReport> {
  if (!data || typeof data !== 'object') throw new BackupFormatError('Файл не является резервной копией');
  const backup = data as Partial<Backup>;
  if (backup.format !== BACKUP_FORMAT) throw new BackupFormatError('Неизвестный формат файла');
  if (typeof backup.schemaVersion !== 'number' || !Number.isInteger(backup.schemaVersion) || backup.schemaVersion < 1) {
    throw new BackupFormatError('Неверная версия резервной копии');
  }
  if (backup.schemaVersion > SCHEMA_VERSION) {
    throw new BackupFormatError('Копия создана более новой версией приложения — обновите приложение');
  }
  if (!backup.tables || typeof backup.tables !== 'object' || Array.isArray(backup.tables)) throw new BackupFormatError('В копии нет данных');

  const report: ImportReport = { imported: {}, rejected: [], skippedTables: [] };
  const valid: Partial<Record<TableName, Record<string, unknown>[]>> = {};

  for (const [name, rows] of Object.entries(backup.tables)) {
    if (!Object.hasOwn(TABLES, name)) {
      report.skippedTables.push(name);
      continue;
    }
    const table = name as TableName;
    if (!Array.isArray(rows)) {
      report.skippedTables.push(name);
      continue;
    }
    const schema = TABLES[table].schema as z.ZodType;
    valid[table] = [];
    rows.forEach((row, index) => {
      const res = schema.safeParse(row);
      if (res.success) valid[table]!.push(res.data as Record<string, unknown>);
      else report.rejected.push({ table, index, reason: res.error.issues[0]?.message ?? 'ошибка' });
    });
  }

  const total = Object.values(valid).reduce((a, rows) => a + rows.length, 0);
  if (total === 0) throw new BackupFormatError('В файле нет данных, которые можно восстановить. Текущие данные не изменены.');
  if (opts.mode === 'replace') {
    const expectedTables = backup.schemaVersion === 1 ? Object.keys(V1_STORES) : TABLE_NAMES;
    const missingTable = expectedTables.some((name) => !Object.hasOwn(valid, name));
    const activeProfiles = new Set(valid.userProfiles?.filter((row) => !row.deletedAt).map((row) => row.userId));
    const missingProfile = !valid.users?.length || valid.users.some((row) => !row.deletedAt && !activeProfiles.has(row.id));
    const duplicateKeys = Object.entries(valid).some(([name, rows]) => {
      const key = name === 'appMeta' ? 'key' : 'id';
      return new Set(rows.map((row) => row[key])).size !== rows.length;
    });
    const missingParents = ([
      ['mealItems', 'mealId', 'meals'],
      ['workoutExercises', 'sessionId', 'workoutSessions'],
      ['workoutSets', 'workoutExerciseId', 'workoutExercises'],
    ] as const).some(([child, foreignKey, parent]) => {
      const ids = new Set(valid[parent]?.map((row) => row.id));
      return valid[child]?.some((row) => !row.deletedAt && !ids.has(row[foreignKey]));
    });
    if (missingTable || missingProfile || report.rejected.length || duplicateKeys || missingParents) {
      throw new BackupFormatError('Для полной замены нужна неповреждённая резервная копия FitCore. Текущие данные не изменены.');
    }
  }

  await db.transaction('rw', TABLE_NAMES.map((n) => db.table(n)), async () => {
    if (opts.mode === 'replace') {
      for (const name of TABLE_NAMES) await db.table(name).clear();
    }
    for (const [name, rows] of Object.entries(valid) as [TableName, Record<string, unknown>[]][]) {
      const table = tableOf(db, name);
      let toWrite = rows;
      if (opts.mode === 'merge' && !('system' in TABLES[name])) {
        const pk = 'id';
        const existing = await table.bulkGet(rows.map((r) => r[pk] as string));
        toWrite = rows.filter((r, i) => {
          const cur = existing[i] as { updatedAt?: string } | undefined;
          return !cur || !cur.updatedAt || (r.updatedAt as string) >= cur.updatedAt;
        });
      }
      await table.bulkPut(toWrite as never[]);
      report.imported[name] = toWrite.length;
    }
  });

  const counts = Object.fromEntries(Object.entries(report.imported)) as Record<string, number>;
  await opts.bus?.publish('DataImported', { tables: counts });
  return report;
}

/** Количество записей по таблицам (без удалённых) — для экрана «Данные». */
export async function tableStats(db: FitDB): Promise<Record<TableName, number>> {
  const out = {} as Record<TableName, number>;
  for (const name of TABLE_NAMES) {
    out[name] =
      'system' in TABLES[name]
        ? await db.table(name).count()
        : await db
            .table(name)
            .filter((r: { deletedAt?: string | null }) => !r.deletedAt)
            .count();
  }
  return out;
}

/** Полная очистка базы (необратимо). Перед вызовом интерфейс обязан получить подтверждение. */
export async function wipeAll(db: FitDB): Promise<void> {
  await db.transaction('rw', TABLE_NAMES.map((n) => db.table(n)), async () => {
    for (const name of TABLE_NAMES) await db.table(name).clear();
  });
}
