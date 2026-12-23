import { useRef, useState } from 'react';
import { useDbQuery } from '@/app/useDbQuery';
import { bus, db, seedReference } from './services';
import { IS_ARTIFACT } from './env';
import { CSV_KINDS, csvRows, toDelimited, type CsvKind } from './exportCsv';
import { exportAll, importAll, tableStats, wipeAll } from '@/core/db/backup';
import { recentActivity, setMeta } from '@/core/db/meta';
import { toLocalDate } from '@/core/time/dates';
import { Button, Card } from '@/ui/components';

const TABLE_LABELS: Record<string, string> = {
  users: 'Пользователи',
  userProfiles: 'Версии профиля',
  goals: 'Цели',
  nutritionTargets: 'Нормы КБЖУ',
  foods: 'Продукты',
  foodPortions: 'Порции',
  recipes: 'Рецепты',
  recipeIngredients: 'Ингредиенты',
  meals: 'Приёмы пищи',
  mealItems: 'Продукты в приёмах',
  mealTemplates: 'Шаблоны приёмов пищи',
  exercises: 'Упражнения',
  programs: 'Программы',
  programDays: 'Дни программ',
  programExercises: 'Упражнения программ',
  progressionRules: 'Правила прогрессии',
  userPrograms: 'Мои программы',
  workoutSessions: 'Тренировки',
  workoutExercises: 'Упражнения в тренировках',
  workoutSets: 'Подходы',
  personalRecords: 'Рекорды',
  bodyMetrics: 'Замеры',
  progressPhotos: 'Фото',
  dailyCheckins: 'Самочувствие',
  dailySummaries: 'Дневные сводки',
  insights: 'Рекомендации',
  activityLog: 'Журнал изменений',
  appMeta: 'Настройки',
};

const ACTION_LABELS = { create: 'создано', update: 'изменено', delete: 'удалено', restore: 'восстановлено' } as const;

/** Импорт резервной копии: выбор файла → выбор режима → отчёт. */
export function ImportControl({ onDone, label = 'Импорт из файла' }: { onDone?: () => void; label?: string }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const importing = useRef(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{ name: string; data: unknown } | null>(null);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  async function handleFile(file: File | undefined) {
    if (!file) return;
    try {
      setPending({ name: file.name, data: JSON.parse(await file.text()) });
      setMessage(null);
    } catch {
      setMessage({ kind: 'error', text: 'Файл не читается: это не JSON.' });
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  async function run(mode: 'replace' | 'merge') {
    if (!pending || importing.current) return;
    importing.current = true;
    setBusy(true);
    try {
      const report = await importAll(db, pending.data, { mode, bus });
      await seedReference(); // копия могла быть сделана со старыми справочниками
      const count = Object.values(report.imported).reduce((a, b) => a + (b ?? 0), 0);
      const rejected = report.rejected.length ? `, отклонено строк: ${report.rejected.length}` : '';
      setMessage({ kind: 'ok', text: `Загружено записей: ${count}${rejected}.` });
      onDone?.();
    } catch (e) {
      setMessage({ kind: 'error', text: e instanceof Error ? e.message : 'Ошибка импорта' });
    } finally {
      importing.current = false;
      setBusy(false);
      setPending(null);
    }
  }

  return (
    <>
      <Button icon="upload" variant="secondary" disabled={busy} onClick={() => fileRef.current?.click()}>
        {label}
      </Button>
      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json"
        hidden
        data-testid="import-input"
        onChange={(e) => handleFile(e.target.files?.[0])}
      />
      {pending && (
        <div className="confirm" role="alert">
          <p>
            Файл <strong>{pending.name}</strong>. Как загрузить?
          </p>
          <div className="btn-row">
            <Button variant="danger" disabled={busy} onClick={() => run('replace')}>
              Заменить все данные
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => run('merge')}>
              Объединить
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => setPending(null)}>
              Отмена
            </Button>
          </div>
        </div>
      )}
      {message && (
        <p className={`msg msg-${message.kind}`} role="status">
          {message.text}
        </p>
      )}
    </>
  );
}

export function DataCard() {
  const stats = useDbQuery(() => tableStats(db), []);
  const activity = useDbQuery(() => recentActivity(db, 20), []);
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [exported, setExported] = useState<string | null>(null);
  const [csvKind, setCsvKind] = useState<CsvKind>('nutrition');
  const total = stats ? Object.values(stats).reduce((a, b) => a + b, 0) : 0;

  const [copyText, setCopyText] = useState<{ text: string; hint: string } | null>(null);

  /** По ссылке браузер не даёт скачивать файлы — отдаём через буфер обмена. */
  async function copy(text: string, done: string, hint: string) {
    setCopyText(null);
    try {
      await navigator.clipboard.writeText(text);
      setExported(done);
    } catch {
      setExported(null);
      setCopyText({ text, hint });
    }
  }

  function download(content: string, name: string, type: string, done: string) {
    const url = URL.createObjectURL(new Blob([content], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
    setExported(done);
  }

  async function handleExport() {
    const backup = await exportAll(db);
    await setMeta(db, 'lastBackupAt', toLocalDate());
    if (IS_ARTIFACT) {
      return copy(JSON.stringify(backup), 'Копия в буфере обмена — вставьте её в текстовый файл и сохраните с расширением .json.', 'Скопируйте текст вручную и сохраните в файл .json');
    }
    download(JSON.stringify(backup, null, 2), `fitcore-backup-${toLocalDate()}.json`, 'application/json', 'Резервная копия сохранена.');
  }

  async function handleCsv() {
    const rows = await csvRows(db, csvKind);
    if (IS_ARTIFACT) {
      return copy(toDelimited(rows, '\t'), 'Таблица в буфере обмена — вставьте её в Excel или Google Таблицы.', 'Скопируйте текст вручную и вставьте в таблицу');
    }
    // BOM — чтобы Excel распознал кириллицу
    download(`\uFEFF${toDelimited(rows, ';')}`, `fitcore-${csvKind}-${toLocalDate()}.csv`, 'text/csv;charset=utf-8', 'Таблица CSV сохранена.');
  }

  return (
    <Card title="Данные" className="span-2" testId="data-card">
      <p className="muted">
        Всего записей: <strong data-testid="total-records">{total}</strong>. Все данные хранятся на этом устройстве —
        делайте резервные копии.
      </p>
      <div className="btn-row">
        <Button icon="download" onClick={handleExport}>
          {IS_ARTIFACT ? 'Скопировать резервную копию' : 'Экспорт в JSON'}
        </Button>
        <ImportControl />
      </div>
      <div className="btn-row">
        <select className="input csv-kind" aria-label="Что выгрузить таблицей" value={csvKind} onChange={(e) => setCsvKind(e.target.value as CsvKind)}>
          {CSV_KINDS.map((k) => (
            <option key={k.value} value={k.value}>
              {k.label}
            </option>
          ))}
        </select>
        <Button variant="secondary" icon="download" onClick={() => void handleCsv()}>
          {IS_ARTIFACT ? 'Скопировать таблицу' : 'Экспорт в CSV'}
        </Button>
      </div>
      {exported && (
        <p className="msg msg-ok" role="status">
          {exported}
        </p>
      )}
      {copyText && (
        <div className="field">
          <label htmlFor="backup-text" className="field-label">
            {copyText.hint}
          </label>
          <textarea id="backup-text" className="input mono" rows={4} readOnly value={copyText.text} onFocus={(e) => e.currentTarget.select()} />
        </div>
      )}

      <details className="details">
        <summary>Таблицы базы данных</summary>
        <table className="table">
          <tbody>
            {stats &&
              Object.entries(stats).map(([name, count]) => (
                <tr key={name}>
                  <td>{TABLE_LABELS[name] ?? name}</td>
                  <td className="muted mono">{name}</td>
                  <td className="num">{count}</td>
                </tr>
              ))}
          </tbody>
        </table>
      </details>

      <details className="details">
        <summary>Журнал изменений (последние 20)</summary>
        {activity && activity.length > 0 ? (
          <ul className="log">
            {activity.map((e) => (
              <li key={e.id}>
                <span className="mono muted">{new Date(e.occurredAt).toLocaleString('ru-RU')}</span>{' '}
                {TABLE_LABELS[e.entity] ?? e.entity} — {ACTION_LABELS[e.action]}
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">Изменений пока нет.</p>
        )}
      </details>

      <details className="details">
        <summary>Опасная зона</summary>
        {!confirmWipe ? (
          <div className="btn-row">
            <Button variant="ghost" className="text-danger" onClick={() => setConfirmWipe(true)}>
              Удалить все данные
            </Button>
          </div>
        ) : (
          <div className="confirm" role="alert">
            <p>
              <strong>Удалить все данные без возможности восстановления?</strong> Профиль, история, замеры — всё. Сначала
              сделайте экспорт, если данные нужны.
            </p>
            <div className="btn-row">
              <Button variant="danger" onClick={() => wipeAll(db).then(() => seedReference()).then(() => setConfirmWipe(false))}>
                Да, удалить всё
              </Button>
              <Button variant="ghost" onClick={() => setConfirmWipe(false)}>
                Отмена
              </Button>
            </div>
          </div>
        )}
      </details>
    </Card>
  );
}
