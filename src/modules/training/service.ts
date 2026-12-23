/**
 * Модуль «Тренировки» (журнал). Владелец exercises, workoutSessions, workoutExercises, workoutSets, personalRecords.
 */
import type { EventBus } from '@/core/events/bus';
import { atomic } from '@/core/db/atomic';
import type { FitDB } from '@/core/db/database';
import type { Repositories } from '@/core/db/repository';
import type { Exercise, PersonalRecord, WorkoutExercise, WorkoutSession, WorkoutSet } from '@/core/db/schemas';
import { bestE1RM, isWorkingSet, volumeKg, workingSetsCount } from '@/core/calc/strength';
import { GROUP_LABEL, GROUP_OF } from './programs/validate';
import { matchScore } from '@/core/text';
import type { LocalDate } from '@/core/time/dates';
import { currentRecords, recordTimeline, type RecordPoint, type SessionSets } from './records';

export class TrainingError extends Error {}

export interface TrainingDeps {
  today(userId: string): Promise<LocalDate>;
  now?: () => Date;
}

export interface PreviousPerformance {
  date: LocalDate;
  sets: WorkoutSet[];
}

export interface ExerciseBlock {
  we: WorkoutExercise;
  exercise: Exercise;
  sets: WorkoutSet[];
  previous: PreviousPerformance | null;
  /** Отдых между подходами из программы (сек), если тренировка по программе. */
  restSec: number | null;
}

export interface WorkoutView {
  session: WorkoutSession;
  blocks: ExerciseBlock[];
  volumeKg: number;
  workingSets: number;
}

export interface NewRecord {
  recordId: string;
  exerciseId: string;
  exerciseName: string;
  recordType: RecordPoint['recordType'];
  value: number;
  previous: number | null;
}

export interface WorkoutSummary {
  sessionId: string;
  durationSec: number;
  volumeKg: number;
  workingSets: number;
  exercises: number;
  /** Набралось ли достаточно работы, чтобы поднять норму калорий на сегодня. */
  trainingDay: boolean;
  newRecords: NewRecord[];
  comparisons: { exerciseName: string; bestE1rm: number | null; prevBestE1rm: number | null }[];
}

export interface SetPatch {
  weightKg?: number | null;
  reps?: number | null;
  rpe?: number | null;
  durationSec?: number | null;
  distanceM?: number | null;
  setType?: WorkoutSet['setType'];
  completed?: boolean;
}

export interface ExerciseInput {
  name: string;
  primaryMuscle: Exercise['primaryMuscle'];
  equipment: Exercise['equipment'];
  trackingType: Exercise['trackingType'];
}

const ACTIVE_STATUSES = new Set(['in_progress', 'completed']);
const TRAINING_DAY_MIN_SETS = 3;
const TRAINING_DAY_MIN_CARDIO_SEC = 20 * 60;

export class TrainingService {
  private now: () => Date;

  constructor(
    private db: FitDB,
    private repos: Repositories,
    private bus: EventBus,
    private deps: TrainingDeps,
  ) {
    this.now = deps.now ?? (() => new Date());
  }

  // ───────────────────────── Каталог ─────────────────────────

  private visible(e: Exercise, userId: string) {
    return !e.deletedAt && (e.ownerUserId === null || e.ownerUserId === userId);
  }

  async listExercises(userId: string, f: { query?: string; muscles?: string[]; equipment?: string[] } = {}): Promise<Exercise[]> {
    const all = await this.db.exercises.filter((e) => this.visible(e, userId)).toArray();
    let rows = all.filter(
      (e) =>
        (!f.muscles?.length || f.muscles.includes(e.primaryMuscle)) &&
        (!f.equipment?.length || f.equipment.includes(e.equipment)),
    );
    if (f.query?.trim()) {
      const scored = rows.map((e) => ({ e, s: matchScore(e.name, f.query!) })).filter((x) => x.s !== null);
      return scored.sort((a, b) => b.s! - a.s!).map((x) => x.e);
    }
    rows = rows.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    return rows;
  }

  async getExercise(userId: string, id: string): Promise<Exercise> {
    const e = await this.db.exercises.get(id);
    if (!e || !this.visible(e, userId)) throw new TrainingError('Упражнение не найдено');
    return e;
  }

  async alternatives(userId: string, id: string): Promise<Exercise[]> {
    const e = await this.getExercise(userId, id);
    const listed = (await this.db.exercises.bulkGet(e.alternatives)).filter((x): x is Exercise => Boolean(x && this.visible(x, userId)));
    const own = (await this.db.exercises.filter((x) => x.ownerUserId === userId && !x.deletedAt && x.primaryMuscle === e.primaryMuscle && x.id !== e.id).toArray());
    return [...own, ...listed];
  }

  async createExercise(userId: string, input: ExerciseInput): Promise<Exercise> {
    if (!input.name.trim()) throw new TrainingError('Введите название упражнения');
    return this.repos.exercises.create({
      ownerUserId: userId,
      name: input.name.trim(),
      primaryMuscle: input.primaryMuscle,
      secondaryMuscles: [],
      equipment: input.equipment,
      mechanic: 'compound',
      movementPattern: input.trackingType === 'distance_time' ? 'cardio' : 'isolation',
      trackingType: input.trackingType,
      difficulty: 'beginner',
      instructions: '',
      alternatives: [],
    });
  }

  async deleteExercise(userId: string, id: string): Promise<void> {
    const e = await this.repos.exercises.get(id);
    if (!e || e.ownerUserId !== userId) throw new TrainingError('Можно удалять только свои упражнения');
    await this.repos.exercises.softDelete(id);
  }

  // ───────────────────────── Сессии ─────────────────────────

  async active(userId: string): Promise<WorkoutSession | null> {
    const rows = await this.repos.workoutSessions.where('[userId+status]', [userId, 'in_progress']);
    return rows.sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0] ?? null;
  }

  /** Начать тренировку. Если уже идёт — вернуть её (одновременно только одна). */
  async start(userId: string, program?: {
    userProgramId: string;
    programDayId: string;
    prepare: (sessionId: string) => Promise<void>;
  }): Promise<WorkoutSession> {
    const localDate = await this.deps.today(userId);
    return atomic(this.db, this.bus, async () => {
      const existing = await this.active(userId);
      if (existing) return existing;
      const session = await this.repos.workoutSessions.create({
        userId,
        userProgramId: program?.userProgramId ?? null,
        programDayId: program?.programDayId ?? null,
        localDate,
        startedAt: this.now().toISOString(),
        endedAt: null,
        status: 'in_progress',
        sessionRpe: null,
        note: null,
      });
      await this.bus.publish('WorkoutStarted', { sessionId: session.id }, { userId, localDate });
      if (program) await program.prepare(session.id);
      return session;
    });
  }

  private async ownedSession(userId: string, sessionId: string): Promise<WorkoutSession> {
    const s = await this.repos.workoutSessions.get(sessionId);
    if (!s || s.userId !== userId) throw new TrainingError('Тренировка не найдена');
    return s;
  }

  private async blocksOf(sessionId: string): Promise<{ we: WorkoutExercise; sets: WorkoutSet[] }[]> {
    const wes = (await this.repos.workoutExercises.where('sessionId', sessionId)).sort((a, b) => a.order - b.order);
    const sets = await this.setsFor(wes);
    return wes.map((we) => ({ we, sets: sets.filter((s) => s.workoutExerciseId === we.id).sort((a, b) => a.setIndex - b.setIndex) }));
  }

  private async setsFor(exercises: WorkoutExercise[]): Promise<WorkoutSet[]> {
    if (!exercises.length) return [];
    const table = this.db.workoutSets;
    // Запросы по одному ключу используют IndexedDB getAll вместо курсора anyOf.
    const groups = await this.db.transaction('r', table, () =>
      Promise.all(exercises.map((exercise) => table.where('workoutExerciseId').equals(exercise.id).toArray())),
    );
    return groups.flat().filter((set) => !set.deletedAt);
  }

  /** Завершённые тренировки с упражнением, новые первыми. limit ограничивает чтение подходов. */
  private async exerciseSessions(userId: string, exerciseId: string, excludeSessionId?: string, limit = Infinity, from?: LocalDate): Promise<{ session: WorkoutSession; sets: WorkoutSet[] }[]> {
    const wes = await this.repos.workoutExercises.where('exerciseId', exerciseId);
    const sessions = await this.db.workoutSessions.bulkGet([...new Set(wes.map((w) => w.sessionId))]);
    const okSessions = new Map(
      sessions
        .filter((s): s is WorkoutSession => Boolean(s && !s.deletedAt && s.userId === userId && s.status === 'completed' && s.id !== excludeSessionId && (!from || s.localDate >= from)))
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
        .slice(0, limit)
        .map((s) => [s.id, s]),
    );
    const relevant = wes.filter((w) => okSessions.has(w.sessionId));
    const sets = await this.setsFor(relevant);
    const byExercise = new Map<string, WorkoutSet[]>();
    for (const s of sets) {
      const list = byExercise.get(s.workoutExerciseId);
      if (list) list.push(s);
      else byExercise.set(s.workoutExerciseId, [s]);
    }
    const bySession = new Map<string, WorkoutSet[]>();
    for (const w of relevant) {
      const own = (byExercise.get(w.id) ?? []).sort((a, b) => a.setIndex - b.setIndex);
      bySession.set(w.sessionId, [...(bySession.get(w.sessionId) ?? []), ...own]);
    }
    return [...bySession.entries()]
      .map(([id, s]) => ({ session: okSessions.get(id)!, sets: s }))
      .sort((a, b) => b.session.startedAt.localeCompare(a.session.startedAt));
  }

  /** Выполненные рабочие подходы упражнения по тренировкам, новые первыми (для правил прогрессии). */
  async recentWorkingSets(userId: string, exerciseId: string, limit = 6): Promise<WorkoutSet[][]> {
    const list = await this.exerciseSessions(userId, exerciseId, undefined, limit);
    return list.slice(0, limit).map((x) => x.sets.filter(isWorkingSet));
  }

  async previousPerformance(userId: string, exerciseId: string, beforeSession?: WorkoutSession): Promise<PreviousPerformance | null> {
    const list = await this.exerciseSessions(userId, exerciseId, beforeSession?.id, 1);
    const prev = list.find((x) => !beforeSession || x.session.startedAt < beforeSession.startedAt);
    if (!prev) return null;
    return { date: prev.session.localDate, sets: prev.sets.filter(isWorkingSet) };
  }

  async getWorkout(userId: string, sessionId: string): Promise<WorkoutView> {
    const session = await this.ownedSession(userId, sessionId);
    const raw = await this.blocksOf(sessionId);
    const exercises = await this.db.exercises.bulkGet(raw.map((b) => b.we.exerciseId));
    const blocks: ExerciseBlock[] = [];
    for (let i = 0; i < raw.length; i++) {
      const ex = exercises[i];
      if (!ex) continue;
      const pe = raw[i]!.we.programExerciseId ? await this.db.programExercises.get(raw[i]!.we.programExerciseId!) : undefined;
      blocks.push({ ...raw[i]!, exercise: ex, previous: await this.previousPerformance(userId, ex.id, session), restSec: pe?.restSec ?? null });
    }
    const allSets = blocks.flatMap((b) => (b.exercise.trackingType === 'weight_reps' ? b.sets : []));
    return {
      session,
      blocks,
      volumeKg: volumeKg(allSets),
      workingSets: workingSetsCount(blocks.flatMap((b) => b.sets)),
    };
  }

  // ───────────────────────── Упражнения и подходы ─────────────────────────

  /** Добавить упражнение. Подходы предзаполняются прошлым результатом — останется отметить выполнение. */
  async addExercise(userId: string, sessionId: string, exerciseId: string): Promise<WorkoutExercise> {
    const session = await this.ownedSession(userId, sessionId);
    await this.getExercise(userId, exerciseId);
    const prev = await this.previousPerformance(userId, exerciseId, session);
    return atomic(this.db, this.bus, async () => {
      const existing = await this.repos.workoutExercises.where('sessionId', sessionId);
      const we = await this.repos.workoutExercises.create({
        sessionId,
        exerciseId,
        programExerciseId: null,
        order: existing.reduce((m, w) => Math.max(m, w.order + 1), 0),
        note: null,
      });
      const templates = prev?.sets.length ? prev.sets : [null];
      for (let i = 0; i < templates.length; i++) {
        const t = templates[i];
        await this.repos.workoutSets.create({
          workoutExerciseId: we.id,
          setIndex: i,
          setType: 'working',
          weightKg: t?.weightKg ?? null,
          reps: t?.reps ?? null,
          rpe: null,
          rir: null,
          durationSec: t?.durationSec ?? null,
          distanceM: t?.distanceM ?? null,
          completed: false,
        });
      }
      return we;
    });
  }

  private async ownedWe(userId: string, weId: string): Promise<{ we: WorkoutExercise; session: WorkoutSession }> {
    const we = await this.repos.workoutExercises.get(weId);
    if (!we) throw new TrainingError('Упражнение не найдено в тренировке');
    return { we, session: await this.ownedSession(userId, we.sessionId) };
  }

  async addSet(userId: string, weId: string): Promise<WorkoutSet> {
    await this.ownedWe(userId, weId);
    const sets = (await this.repos.workoutSets.where('workoutExerciseId', weId)).sort((a, b) => a.setIndex - b.setIndex);
    const last = sets.at(-1);
    return this.repos.workoutSets.create({
      workoutExerciseId: weId,
      setIndex: (last?.setIndex ?? -1) + 1,
      setType: 'working',
      weightKg: last?.weightKg ?? null,
      reps: last?.reps ?? null,
      rpe: null,
      rir: null,
      durationSec: last?.durationSec ?? null,
      distanceM: last?.distanceM ?? null,
      completed: false,
    });
  }

  private async ownedSet(userId: string, setId: string) {
    const set = await this.repos.workoutSets.get(setId);
    if (!set) throw new TrainingError('Подход не найден');
    const { we, session } = await this.ownedWe(userId, set.workoutExerciseId);
    const exercise = await this.db.exercises.get(we.exerciseId);
    return { set, we, session, exercise: exercise! };
  }

  async updateSet(userId: string, setId: string, patch: SetPatch): Promise<WorkoutSet> {
    const { set, we, session, exercise } = await this.ownedSet(userId, setId);
    const next = { ...set, ...patch };
    validateSetValues(next);
    if (next.completed) requireForCompletion(next, exercise.trackingType);
    const updated = await this.repos.workoutSets.update(setId, patch);
    if (session.status === 'completed') await this.recomputeRecords(userId, we.exerciseId);
    return updated;
  }

  async removeSet(userId: string, setId: string): Promise<void> {
    const { we, session } = await this.ownedSet(userId, setId);
    await this.repos.workoutSets.softDelete(setId);
    if (session.status === 'completed') await this.recomputeRecords(userId, we.exerciseId);
  }

  async removeExercise(userId: string, weId: string): Promise<void> {
    const { we, session } = await this.ownedWe(userId, weId);
    await atomic(this.db, this.bus, async () => {
      for (const s of await this.repos.workoutSets.where('workoutExerciseId', weId)) await this.repos.workoutSets.softDelete(s.id);
      await this.repos.workoutExercises.softDelete(weId);
    });
    if (session.status === 'completed') await this.recomputeRecords(userId, we.exerciseId);
  }

  /** Заменить упражнение (например, тренажёр занят). Подходы сохраняются. */
  async replaceExercise(userId: string, weId: string, exerciseId: string): Promise<void> {
    const { we, session } = await this.ownedWe(userId, weId);
    await this.getExercise(userId, exerciseId);
    await this.repos.workoutExercises.update(weId, { exerciseId });
    if (session.status === 'completed') {
      await this.recomputeRecords(userId, we.exerciseId);
      await this.recomputeRecords(userId, exerciseId);
    }
  }

  // ───────────────────────── Завершение ─────────────────────────

  async finish(userId: string, sessionId: string, extra: { sessionRpe?: number | null; note?: string | null } = {}): Promise<WorkoutSummary> {
    const session = await this.ownedSession(userId, sessionId);
    if (session.status !== 'in_progress') throw new TrainingError('Тренировка уже завершена');
    const view = await this.getWorkout(userId, sessionId);
    const done = view.blocks.flatMap((b) => b.sets).filter((s) => s.completed);
    if (!done.length) throw new TrainingError('Отметьте хотя бы один выполненный подход или отмените тренировку');
    if (extra.sessionRpe != null && !(Number.isInteger(extra.sessionRpe) && extra.sessionRpe >= 1 && extra.sessionRpe <= 10)) {
      throw new TrainingError('Оценка тяжести — от 1 до 10');
    }

    // рекорды до этой тренировки — для сравнения в итогах
    const before = new Map<string, ReturnType<typeof currentRecords>>();
    for (const b of view.blocks) before.set(b.exercise.id, currentRecords(await this.timelineFor(userId, b.exercise)));

    const endedAt = this.now().toISOString();
    await atomic(this.db, this.bus, async () => {
      // невыполненные подходы и упражнения без подходов убираем
      for (const b of view.blocks) {
        const pending = b.sets.filter((s) => !s.completed);
        for (const s of pending) await this.repos.workoutSets.softDelete(s.id);
        if (pending.length === b.sets.length) await this.repos.workoutExercises.softDelete(b.we.id);
      }
      await this.repos.workoutSessions.update(sessionId, {
        status: 'completed',
        endedAt,
        sessionRpe: extra.sessionRpe ?? null,
        note: extra.note?.trim() || null,
      });
    });

    const finalView = await this.getWorkout(userId, sessionId);
    const newRecords: NewRecord[] = [];
    for (const b of finalView.blocks) {
      const timeline = await this.recomputeRecords(userId, b.exercise.id);
      for (const p of timeline.filter((t) => t.sessionId === sessionId)) {
        const prev = before.get(b.exercise.id)?.[p.recordType]?.value ?? null;
        // первая тренировка с упражнением — это точка отсчёта, а не рекорд
        if (prev === null) continue;
        newRecords.push({ recordId: p.id, exerciseId: b.exercise.id, exerciseName: b.exercise.name, recordType: p.recordType, value: p.value, previous: prev });
      }
    }

    await this.bus.publish('WorkoutCompleted', { sessionId, totalVolumeKg: finalView.volumeKg, setsCount: finalView.workingSets }, { userId, localDate: session.localDate });
    for (const r of newRecords) await this.bus.publish('PRAchieved', { recordId: r.recordId, exerciseId: r.exerciseId }, { userId, localDate: session.localDate });

    return {
      sessionId,
      durationSec: Math.round((Date.parse(endedAt) - Date.parse(session.startedAt)) / 1000),
      volumeKg: finalView.volumeKg,
      workingSets: finalView.workingSets,
      exercises: finalView.blocks.length,
      trainingDay: await this.isTrainingDay(userId, session.localDate),
      newRecords,
      comparisons: finalView.blocks
        .filter((b) => b.exercise.trackingType === 'weight_reps')
        .map((b) => ({ exerciseName: b.exercise.name, bestE1rm: bestE1RM(b.sets), prevBestE1rm: b.previous ? bestE1RM(b.previous.sets) : null })),
    };
  }

  /** Отменить незавершённую тренировку: всё помечается удалённым. */
  async discard(userId: string, sessionId: string): Promise<void> {
    const session = await this.ownedSession(userId, sessionId);
    if (session.status !== 'in_progress') throw new TrainingError('Завершённую тренировку удаляйте из истории');
    await this.softDeleteSession(sessionId, 'abandoned');
  }

  /** Удалить тренировку из истории; рекорды пересчитываются. */
  async deleteWorkout(userId: string, sessionId: string): Promise<void> {
    await this.ownedSession(userId, sessionId);
    const blocks = await this.blocksOf(sessionId);
    await this.softDeleteSession(sessionId, null);
    for (const id of new Set(blocks.map((b) => b.we.exerciseId))) await this.recomputeRecords(userId, id);
  }

  private async softDeleteSession(sessionId: string, status: 'abandoned' | null) {
    const blocks = await this.blocksOf(sessionId);
    await atomic(this.db, this.bus, async () => {
      for (const b of blocks) {
        for (const s of b.sets) await this.repos.workoutSets.softDelete(s.id);
        await this.repos.workoutExercises.softDelete(b.we.id);
      }
      if (status) await this.repos.workoutSessions.update(sessionId, { status, endedAt: this.now().toISOString() });
      await this.repos.workoutSessions.softDelete(sessionId);
    });
  }

  // ───────────────────────── Рекорды и история ─────────────────────────

  private async timelineFor(userId: string, exercise: Exercise): Promise<RecordPoint[]> {
    const list = await this.exerciseSessions(userId, exercise.id);
    const sessions: SessionSets[] = list.map((x) => ({ sessionId: x.session.id, achievedAt: x.session.startedAt, sets: x.sets }));
    return recordTimeline(sessions, exercise.trackingType);
  }

  /** Пересобирает таблицу рекордов упражнения из истории (производные данные). */
  async recomputeRecords(userId: string, exerciseId: string): Promise<(RecordPoint & { id: string })[]> {
    const exercise = await this.db.exercises.get(exerciseId);
    if (!exercise) return [];
    const timeline = await this.timelineFor(userId, exercise);
    return atomic(this.db, this.bus, async () => {
      // Меняем только то, что отличается: иначе каждая тренировка заново удаляла и создавала всю
      // историю рекордов, и база разрасталась квадратично.
      const old = await this.repos.personalRecords.where('[userId+exerciseId]', [userId, exerciseId]);
      const key = (r: { recordType: string; value: number; achievedAt: string; workoutSetId: string | null }) => `${r.recordType}|${r.value}|${r.achievedAt}|${r.workoutSetId}`;
      const wanted = new Set(timeline.map(key));
      const have = new Map(old.map((record) => [key(record), record]));
      for (const r of old) if (!wanted.has(key(r))) await this.repos.personalRecords.softDelete(r.id);
      const records: (RecordPoint & { id: string })[] = [];
      for (const p of timeline) {
        const record = have.get(key(p)) ?? await this.repos.personalRecords.create({
          userId, exerciseId, recordType: p.recordType, value: p.value, achievedAt: p.achievedAt, workoutSetId: p.workoutSetId,
        });
        records.push({ ...p, id: record.id });
      }
      return records;
    });
  }

  /** Лучший расчётный максимум по тренировкам, новые первыми (для графиков и правил аналитики). */
  async exerciseBest(userId: string, exerciseId: string, from?: LocalDate): Promise<{ date: LocalDate; bestE1rm: number | null }[]> {
    const list = await this.exerciseSessions(userId, exerciseId, undefined, Infinity, from);
    return list.map((x) => ({ date: x.session.localDate, bestE1rm: bestE1RM(x.sets.filter(isWorkingSet)) }));
  }

  async exerciseHistory(userId: string, exerciseId: string) {
    const exercise = await this.getExercise(userId, exerciseId);
    const list = await this.exerciseSessions(userId, exerciseId);
    const timeline = await this.timelineFor(userId, exercise);
    return {
      exercise,
      sessions: list.map((x) => {
        const working = x.sets.filter(isWorkingSet);
        return { sessionId: x.session.id, date: x.session.localDate, sets: working, bestE1rm: bestE1RM(working), volumeKg: volumeKg(working) };
      }),
      timeline,
      current: currentRecords(timeline),
    };
  }

  /** Текущие рекорды по всем упражнениям (из производной таблицы). */
  async records(userId: string): Promise<{ exercise: Exercise; records: Partial<Record<string, PersonalRecord>> }[]> {
    const rows = await this.repos.personalRecords.where('userId', userId);
    const byExercise = new Map<string, Partial<Record<string, PersonalRecord>>>();
    for (const r of rows.sort((a, b) => a.achievedAt.localeCompare(b.achievedAt) || a.value - b.value)) {
      const cur = byExercise.get(r.exerciseId) ?? {};
      cur[r.recordType] = r;
      byExercise.set(r.exerciseId, cur);
    }
    const exercises = await this.db.exercises.bulkGet([...byExercise.keys()]);
    return exercises
      .filter((e): e is Exercise => Boolean(e))
      .map((e) => ({ exercise: e, records: byExercise.get(e.id)! }))
      .sort((a, b) => a.exercise.name.localeCompare(b.exercise.name, 'ru'));
  }

  async history(userId: string, limit = 50) {
    const sessions = (await this.repos.workoutSessions.where('userId', userId))
      .filter((s) => s.status === 'completed')
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, limit);
    const summaries = await this.summarize(sessions);
    return sessions.map((s, i) => ({
      session: s,
      exercises: summaries[i]!.exerciseNames,
      workingSets: summaries[i]!.workingSets,
      volumeKg: summaries[i]!.volumeKg,
      durationSec: s.endedAt ? Math.round((Date.parse(s.endedAt) - Date.parse(s.startedAt)) / 1000) : 0,
    }));
  }

  /**
   * Сводка завершённых тренировок за период (для прогресса и сравнения): без «прошлых результатов»,
   * одним проходом по таблицам — быстро даже за год.
   */
  async completedSummaries(userId: string, from: LocalDate, to: LocalDate): Promise<{ sessionId: string; date: LocalDate; volumeKg: number; workingSets: number; exerciseIds: string[]; sessionRpe: number | null }[]> {
    const sessions = await this.completedBetween(userId, from, to);
    return this.summarize(sessions);
  }

  async completedDates(userId: string, from: LocalDate, to: LocalDate): Promise<Set<LocalDate>> {
    return new Set((await this.completedBetween(userId, from, to)).map((session) => session.localDate));
  }

  private completedBetween(userId: string, from: LocalDate, to: LocalDate): Promise<WorkoutSession[]> {
    return this.db.workoutSessions
      .where('[userId+localDate]')
      .between([userId, from], [userId, to], true, true)
      .filter((s) => !s.deletedAt && s.status === 'completed')
      .toArray();
  }

  /** Итоги тренировок одним проходом по таблицам: быстро даже за год. Порядок результата — как у sessions. */
  private async summarize(sessions: WorkoutSession[]) {
    if (!sessions.length) return [];
    const wes = await this.db.workoutExercises.where('sessionId').anyOf(sessions.map((s) => s.id)).filter((w) => !w.deletedAt).toArray();
    const sets = await this.setsFor(wes);
    const exercises = new Map((await this.db.exercises.bulkGet([...new Set(wes.map((w) => w.exerciseId))])).filter((e): e is Exercise => Boolean(e)).map((e) => [e.id, e]));
    const wesOf = new Map<string, WorkoutExercise[]>();
    for (const w of wes) wesOf.set(w.sessionId, [...(wesOf.get(w.sessionId) ?? []), w]);
    const setsOf = new Map<string, WorkoutSet[]>();
    for (const s of sets) setsOf.set(s.workoutExerciseId, [...(setsOf.get(s.workoutExerciseId) ?? []), s]);
    return sessions.map((s) => {
      const own = (wesOf.get(s.id) ?? []).filter((w) => exercises.has(w.exerciseId)).sort((a, b) => a.order - b.order);
      const ownSets = own.flatMap((w) => setsOf.get(w.id) ?? []);
      const weighted = own.filter((w) => exercises.get(w.exerciseId)!.trackingType === 'weight_reps').flatMap((w) => setsOf.get(w.id) ?? []);
      return {
        sessionId: s.id,
        date: s.localDate,
        volumeKg: volumeKg(weighted),
        workingSets: workingSetsCount(ownSets),
        exerciseIds: own.map((w) => w.exerciseId),
        exerciseNames: own.map((w) => exercises.get(w.exerciseId)!.name),
        sessionRpe: s.sessionRpe,
      };
    });
  }

  /** Упражнения с весом, которые пользователь делает чаще всего (для обзора силы). */
  async frequentExercises(userId: string, from: LocalDate, to: LocalDate, limit = 6): Promise<Exercise[]> {
    const summaries = await this.completedSummaries(userId, from, to);
    const count = new Map<string, number>();
    for (const s of summaries) for (const id of new Set(s.exerciseIds)) count.set(id, (count.get(id) ?? 0) + 1);
    const ids = [...count.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id);
    const rows = (await this.db.exercises.bulkGet(ids)).filter((e): e is Exercise => Boolean(e && e.trackingType === 'weight_reps'));
    return rows.slice(0, limit);
  }

  /** Рабочие подходы по группам мышц: основная мышца — 1, вспомогательная — 0,5. */
  async muscleSets(userId: string, from: LocalDate, to: LocalDate): Promise<{ group: string; label: string; sets: number }[]> {
    const sessions = await this.completedBetween(userId, from, to);
    const totals = new Map<string, number>();
    if (sessions.length) {
      const wes = await this.db.workoutExercises.where('sessionId').anyOf(sessions.map((s) => s.id)).filter((w) => !w.deletedAt).toArray();
      const sets = wes.length ? await this.db.workoutSets.where('workoutExerciseId').anyOf(wes.map((w) => w.id)).filter((s) => !s.deletedAt && isWorkingSet(s)).toArray() : [];
      const exercises = new Map((await this.db.exercises.bulkGet([...new Set(wes.map((w) => w.exerciseId))])).filter((e): e is Exercise => Boolean(e)).map((e) => [e.id, e]));
      const exerciseOf = new Map(wes.map((w) => [w.id, exercises.get(w.exerciseId)]));
      for (const s of sets) {
        const ex = exerciseOf.get(s.workoutExerciseId);
        if (!ex || ex.trackingType === 'distance_time' || ex.movementPattern === 'cardio') continue;
        const main = GROUP_OF[ex.primaryMuscle];
        if (main) totals.set(main, (totals.get(main) ?? 0) + 1);
        const extra = new Set(ex.secondaryMuscles.map((m) => GROUP_OF[m]).filter((g): g is string => Boolean(g) && g !== main));
        for (const g of extra) totals.set(g, (totals.get(g) ?? 0) + 0.5);
      }
    }
    return Object.entries(GROUP_LABEL).map(([group, label]) => ({ group, label, sets: totals.get(group) ?? 0 }));
  }

  /** Рабочие подходы за период по типам движений: жимы, тяги, приседы/выпады, наклоны (для анализа баланса). */
  async patternSets(userId: string, from: LocalDate, to: LocalDate): Promise<{ push: number; pull: number; legs: number; hinge: number }> {
    const sessions = await this.db.workoutSessions
      .where('[userId+localDate]')
      .between([userId, from], [userId, to], true, true)
      .filter((s) => !s.deletedAt && s.status === 'completed')
      .toArray();
    const out = { push: 0, pull: 0, legs: 0, hinge: 0 };
    if (!sessions.length) return out;
    const wes = await this.db.workoutExercises.where('sessionId').anyOf(sessions.map((s) => s.id)).filter((w) => !w.deletedAt).toArray();
    const sets = wes.length ? await this.db.workoutSets.where('workoutExerciseId').anyOf(wes.map((w) => w.id)).filter((s) => !s.deletedAt && isWorkingSet(s)).toArray() : [];
    const ex = new Map((await this.db.exercises.bulkGet([...new Set(wes.map((w) => w.exerciseId))])).filter((e): e is Exercise => Boolean(e)).map((e) => [e.id, e]));
    for (const s of sets) {
      const p = ex.get(wes.find((w) => w.id === s.workoutExerciseId)!.exerciseId)?.movementPattern;
      if (p === 'horizontal_push' || p === 'vertical_push') out.push++;
      else if (p === 'horizontal_pull' || p === 'vertical_pull') out.pull++;
      else if (p === 'squat' || p === 'lunge') out.legs++;
      else if (p === 'hinge') out.hinge++;
    }
    return out;
  }

  /** Настоящие рекорды за период: значение превысило прежнее (первая тренировка — точка отсчёта, не рекорд). */
  async recordsBetween(userId: string, from: LocalDate, to: LocalDate): Promise<{ exerciseId: string; exerciseName: string; recordType: string; value: number; previous: number; date: LocalDate }[]> {
    const rows = (await this.repos.personalRecords.where('userId', userId)).sort((a, b) => a.achievedAt.localeCompare(b.achievedAt));
    const out: { exerciseId: string; exerciseName: string; recordType: string; value: number; previous: number; date: LocalDate }[] = [];
    const lastOf = new Map<string, number>();
    const names = new Map((await this.db.exercises.bulkGet([...new Set(rows.map((r) => r.exerciseId))])).filter((e): e is Exercise => Boolean(e)).map((e) => [e.id, e.name]));
    for (const r of rows) {
      const k = `${r.exerciseId}:${r.recordType}`;
      const prev = lastOf.get(k);
      const date = r.achievedAt.slice(0, 10);
      if (prev !== undefined && date >= from && date <= to) out.push({ exerciseId: r.exerciseId, exerciseName: names.get(r.exerciseId) ?? '', recordType: r.recordType, value: r.value, previous: prev, date });
      lastOf.set(k, r.value);
    }
    return out;
  }

  /**
   * Тренировочный день для нормы калорий: минимум 3 рабочих подхода за день
   * или одно долгое кардио (там вся работа записана одним подходом).
   */
  async isTrainingDay(userId: string, date: LocalDate): Promise<boolean> {
    const sessions = (await this.repos.workoutSessions.where('[userId+localDate]', [userId, date])).filter((s) => ACTIVE_STATUSES.has(s.status));
    if (!sessions.length) return false;
    const wes = await this.db.workoutExercises.where('sessionId').anyOf(sessions.map((s) => s.id)).filter((w) => !w.deletedAt).toArray();
    const sets = wes.length ? await this.db.workoutSets.where('workoutExerciseId').anyOf(wes.map((w) => w.id)).filter((x) => !x.deletedAt).toArray() : [];
    return workingSetsCount(sets) >= TRAINING_DAY_MIN_SETS || sets.some((x) => isWorkingSet(x) && (x.durationSec ?? 0) >= TRAINING_DAY_MIN_CARDIO_SEC);
  }

  async sessionsOn(userId: string, date: LocalDate): Promise<WorkoutSession[]> {
    return (await this.repos.workoutSessions.where('[userId+localDate]', [userId, date])).filter((s) => ACTIVE_STATUSES.has(s.status));
  }
}

function validateSetValues(s: Pick<WorkoutSet, 'weightKg' | 'reps' | 'rpe' | 'durationSec' | 'distanceM'>) {
  if (s.weightKg != null && !(Number.isFinite(s.weightKg) && s.weightKg >= 0 && s.weightKg <= 1000)) throw new TrainingError('Вес — от 0 до 1000 кг');
  if (s.reps != null && !(Number.isInteger(s.reps) && s.reps >= 0 && s.reps <= 1000)) throw new TrainingError('Повторы — целое число от 0 до 1000');
  if (s.rpe != null && !(s.rpe >= 1 && s.rpe <= 10)) throw new TrainingError('RPE — от 1 до 10');
  if (s.durationSec != null && !(s.durationSec >= 0 && s.durationSec <= 24 * 3600)) throw new TrainingError('Некорректное время');
  if (s.distanceM != null && !(s.distanceM >= 0 && s.distanceM <= 500_000)) throw new TrainingError('Некорректная дистанция');
}

function requireForCompletion(s: Pick<WorkoutSet, 'weightKg' | 'reps' | 'durationSec' | 'distanceM'>, tracking: string) {
  if (tracking === 'weight_reps') {
    if (s.weightKg == null) throw new TrainingError('Укажите вес (0 — если без веса)');
    if (!(s.reps && s.reps >= 1)) throw new TrainingError('Укажите количество повторов');
  } else if (tracking === 'reps') {
    if (!(s.reps && s.reps >= 1)) throw new TrainingError('Укажите количество повторов');
  } else if (tracking === 'time') {
    if (!(s.durationSec && s.durationSec > 0)) throw new TrainingError('Укажите время');
  } else if (!(s.distanceM && s.distanceM > 0) && !(s.durationSec && s.durationSec > 0)) {
    throw new TrainingError('Укажите дистанцию или время');
  }
}
