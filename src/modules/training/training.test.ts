import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventBus } from '@/core/events/bus';
import { createDatabase, type FitDB } from '@/core/db/database';
import { createRepositories, type Repositories } from '@/core/db/repository';
import { ExerciseSchema } from '@/core/db/schemas';
import { stableId } from '@/core/ids';
import { normalize } from '@/core/text';
import { SEED_EXERCISES } from './seed/exercises';
import { buildExerciseRows, exerciseKey, seedExercises } from './seed/seed';
import { recordTimeline } from './records';
import { TrainingError, TrainingService } from './service';
import { MUSCLE_LABEL, PATTERN_LABEL } from './labels';

describe('каталог упражнений', () => {
  it('≥ 150 упражнений, все проходят схему, названия уникальны', async () => {
    expect(SEED_EXERCISES.length).toBeGreaterThanOrEqual(150);
    const rows = await buildExerciseRows('2026-11-07T10:00:00.000Z');
    expect(rows.every((r) => ExerciseSchema.safeParse(r).success)).toBe(true);
    const names = SEED_EXERCISES.map((r) => normalize(r[0]));
    expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
  });

  it('у каждого упражнения есть подпись мышцы и типа движения, техника описана', () => {
    for (const [name, primary, secondary, , , pattern, , , instructions] of SEED_EXERCISES) {
      expect(MUSCLE_LABEL[primary], name).toBeDefined();
      for (const m of secondary ? secondary.split(',') : []) expect(MUSCLE_LABEL[m], `${name}: ${m}`).toBeDefined();
      expect(PATTERN_LABEL[pattern], name).toBeDefined();
      expect(instructions.length, name).toBeGreaterThan(20);
    }
  });

  it('все группы мышц и уровни представлены', () => {
    const muscles = new Set(SEED_EXERCISES.map((r) => r[1]));
    for (const m of ['chest', 'lats', 'quads', 'hamstrings', 'glutes', 'front_delts', 'side_delts', 'biceps', 'triceps', 'abs', 'calves']) expect(muscles.has(m), m).toBe(true);
    const levels = new Set(SEED_EXERCISES.map((r) => r[7]));
    expect([...levels].sort()).toEqual(['a', 'b', 'i', 'p']);
  });

  it('аналоги: та же основная мышца, у силовых упражнений они есть', async () => {
    const rows = await buildExerciseRows('2026-11-07T10:00:00.000Z');
    const byId = new Map(rows.map((r) => [r.id, r]));
    for (const r of rows) {
      for (const a of r.alternatives) expect(byId.get(a)!.primaryMuscle, r.name).toBe(r.primaryMuscle);
    }
    const bench = rows.find((r) => r.name === 'Жим штанги лёжа')!;
    expect(bench.alternatives.map((id) => byId.get(id)!.name)).toContain('Жим гантелей лёжа');
    const withoutAlt = rows.filter((r) => r.alternatives.length === 0 && r.trackingType !== 'distance_time');
    expect(withoutAlt.length).toBeLessThan(5);
  });
});

describe('рекорды', () => {
  const S = (id: string, at: string, sets: [number | null, number | null, boolean?, string?][]) => ({
    sessionId: id,
    achievedAt: at,
    sets: sets.map(([w, r, done = true, type = 'working'], i) => ({ id: `${id}-${i}`, weightKg: w, reps: r, completed: done, setType: type as 'working' })),
  });

  it('рекорд фиксируется только при превышении', () => {
    const t = recordTimeline(
      [
        S('a', '2026-11-01', [[100, 5], [100, 5]]),
        S('b', '2026-11-03', [[95, 5]]), // слабее — без рекорда
        S('c', '2026-11-05', [[110, 3], [60, 10, true, 'warmup']]), // 110×3 ≈ 118,7 > 114,6
      ],
      'weight_reps',
    );
    const e1 = t.filter((p) => p.recordType === 'e1rm').map((p) => p.sessionId);
    expect(e1).toEqual(['a', 'c']);
    expect(t.filter((p) => p.recordType === 'max_weight').map((p) => p.value)).toEqual([100, 110]);
    expect(t.filter((p) => p.recordType === 'max_volume_session').map((p) => p.sessionId)).toEqual(['a']); // 1000 кг, дальше меньше
  });

  it('разминка и невыполненные подходы не считаются; порядок входа не важен', () => {
    const t = recordTimeline([S('b', '2026-11-05', [[200, 1, false]]), S('a', '2026-11-01', [[150, 1, true, 'warmup']])], 'weight_reps');
    expect(t).toEqual([]);
  });

  it('упражнения на повторы — рекорд повторов', () => {
    const t = recordTimeline([S('a', '1', [[null, 8]]), S('b', '2', [[null, 12], [null, 10]])], 'reps');
    expect(t.map((p) => [p.recordType, p.value])).toEqual([
      ['max_reps', 8],
      ['max_reps', 12],
    ]);
  });
});

describe('TrainingService', () => {
  let db: FitDB;
  let bus: EventBus;
  let repos: Repositories;
  let svc: TrainingService;
  let clock: Date;
  let today: string;
  const U = '11111111-1111-4111-8111-111111111111';
  const OTHER = '99999999-9999-4999-8999-999999999999';
  let bench: string;
  let pullups: string;
  let plank: string;

  beforeEach(async () => {
    db = createDatabase(`tr-${crypto.randomUUID()}`);
    await db.open();
    bus = new EventBus();
    repos = createRepositories(db, bus);
    clock = new Date('2026-11-01T17:00:00Z');
    today = '2026-11-01';
    svc = new TrainingService(db, repos, bus, { today: async () => today, now: () => clock });
    await seedExercises(db);
    bench = await stableId(exerciseKey('Жим штанги лёжа'));
    pullups = await stableId(exerciseKey('Подтягивания широким хватом'));
    plank = await stableId(exerciseKey('Планка'));
  });

  afterEach(async () => {
    await db.delete();
  });

  const later = (iso: string, date: string) => {
    clock = new Date(iso);
    today = date;
  };

  /** Провести тренировку жима с заданными подходами и завершить. */
  async function benchWorkout(sets: [number, number][]) {
    const s = await svc.start(U);
    const we = await svc.addExercise(U, s.id, bench);
    let view = await svc.getWorkout(U, s.id);
    while (view.blocks[0]!.sets.length < sets.length) {
      await svc.addSet(U, we.id);
      view = await svc.getWorkout(U, s.id);
    }
    const rows = view.blocks[0]!.sets;
    for (let i = 0; i < sets.length; i++) {
      await svc.updateSet(U, rows[i]!.id, { weightKg: sets[i]![0], reps: sets[i]![1], completed: true });
    }
    for (const extra of rows.slice(sets.length)) await svc.removeSet(U, extra.id);
    clock = new Date(clock.getTime() + 50 * 60_000);
    return svc.finish(U, s.id, { sessionRpe: 8 });
  }

  it('одна активная тренировка; начатая без подходов не считается тренировочным днём', async () => {
    expect(await svc.isTrainingDay(U, today)).toBe(false);
    const [a, b] = await Promise.all([svc.start(U), svc.start(U)]);
    expect(b.id).toBe(a.id);
    expect(await repos.workoutSessions.count()).toBe(1);
    expect((await svc.active(U))!.id).toBe(a.id);
    expect(await svc.isTrainingDay(U, today)).toBe(false);
  });

  it('первая тренировка: итоги, без «рекордов» (это точка отсчёта), событие WorkoutCompleted', async () => {
    const completed = vi.fn();
    bus.on('WorkoutCompleted', completed);
    const sum = await benchWorkout([
      [80, 8],
      [80, 8],
      [80, 7],
    ]);
    expect(sum).toMatchObject({ volumeKg: 1840, workingSets: 3, exercises: 1, durationSec: 3000, newRecords: [] });
    expect(completed.mock.calls[0]![0].payload).toEqual({ sessionId: sum.sessionId, totalVolumeKg: 1840, setsCount: 3 });
    expect(await svc.active(U)).toBeNull();
    // рекорды как точка отсчёта записаны
    const rec = await svc.records(U);
    expect(rec[0]!.records.max_weight!.value).toBe(80);
  });

  it('вторая тренировка: подходы предзаполнены прошлым результатом, новый рекорд распознан', async () => {
    await benchWorkout([
      [80, 8],
      [80, 8],
    ]);
    later('2026-11-04T17:00:00Z', '2026-11-04');
    const s = await svc.start(U);
    await svc.addExercise(U, s.id, bench);
    const view = await svc.getWorkout(U, s.id);
    const block = view.blocks[0]!;
    expect(block.previous).toMatchObject({ date: '2026-11-01' });
    expect(block.sets.map((x) => [x.weightKg, x.reps, x.completed])).toEqual([
      [80, 8, false],
      [80, 8, false],
    ]);
    await svc.updateSet(U, block.sets[0]!.id, { weightKg: 85, reps: 8, completed: true });
    await svc.updateSet(U, block.sets[1]!.id, { completed: true });
    const recordEvents = vi.fn();
    bus.on('PRAchieved', recordEvents);
    const sum = await svc.finish(U, s.id);
    for (const event of recordEvents.mock.calls) {
      const saved = await repos.personalRecords.get(event[0].payload.recordId);
      expect(saved).toMatchObject({ exerciseId: bench });
    }
    expect(recordEvents).toHaveBeenCalledTimes(sum.newRecords.length);
    const types = sum.newRecords.map((r) => r.recordType).sort();
    expect(types).toEqual(['e1rm', 'max_volume_session', 'max_weight']);
    expect(sum.newRecords.find((r) => r.recordType === 'max_weight')).toMatchObject({ value: 85, previous: 80 });
    expect(sum.comparisons[0]!.bestE1rm).toBeGreaterThan(sum.comparisons[0]!.prevBestE1rm!);
  });

  it('незавершённые подходы удаляются при завершении; без выполненных — завершить нельзя', async () => {
    const s = await svc.start(U);
    const we = await svc.addExercise(U, s.id, bench);
    await expect(svc.finish(U, s.id)).rejects.toThrow(/хотя бы один/);
    const set = (await svc.getWorkout(U, s.id)).blocks[0]!.sets[0]!;
    await svc.updateSet(U, set.id, { weightKg: 60, reps: 10, completed: true });
    await svc.addSet(U, we.id); // лишний, не выполнен
    await svc.addExercise(U, s.id, pullups); // упражнение без выполненных подходов
    await svc.finish(U, s.id);
    const view = await svc.getWorkout(U, s.id);
    expect(view.blocks).toHaveLength(1);
    expect(view.blocks[0]!.sets).toHaveLength(1);
  });

  it('проверки подходов: обязательные поля по типу учёта и диапазоны', async () => {
    const s = await svc.start(U);
    await svc.addExercise(U, s.id, bench);
    await svc.addExercise(U, s.id, pullups);
    await svc.addExercise(U, s.id, plank);
    const [b, p, pl] = (await svc.getWorkout(U, s.id)).blocks.map((x) => x.sets[0]!);
    await expect(svc.updateSet(U, b!.id, { completed: true })).rejects.toThrow(/вес/);
    await expect(svc.updateSet(U, b!.id, { weightKg: 60, completed: true })).rejects.toThrow(/повтор/);
    await expect(svc.updateSet(U, b!.id, { weightKg: -5 })).rejects.toThrow(TrainingError);
    await expect(svc.updateSet(U, b!.id, { reps: 2.5 })).rejects.toThrow(/целое/);
    await expect(svc.updateSet(U, b!.id, { rpe: 11 })).rejects.toThrow(/RPE/);
    await expect(svc.updateSet(U, p!.id, { completed: true })).rejects.toThrow(/повтор/);
    await svc.updateSet(U, p!.id, { reps: 10, completed: true });
    await expect(svc.updateSet(U, pl!.id, { completed: true })).rejects.toThrow(/время/);
    await svc.updateSet(U, pl!.id, { durationSec: 60, completed: true });
  });

  it('правка и удаление прошлой тренировки пересчитывают рекорды', async () => {
    const first = await benchWorkout([[100, 5]]);
    later('2026-11-04T17:00:00Z', '2026-11-04');
    const second = await benchWorkout([[110, 5]]);
    expect((await svc.records(U))[0]!.records.max_weight!.value).toBe(110);

    // исправили опечатку во второй тренировке: на самом деле было 90
    const set = (await svc.getWorkout(U, second.sessionId)).blocks[0]!.sets[0]!;
    await svc.updateSet(U, set.id, { weightKg: 90 });
    expect((await svc.records(U))[0]!.records.max_weight!.value).toBe(100);

    await svc.deleteWorkout(U, first.sessionId);
    expect((await svc.records(U))[0]!.records.max_weight!.value).toBe(90);
    expect((await svc.history(U)).map((h) => h.session.id)).toEqual([second.sessionId]);
  });

  it('история упражнения и общая история', async () => {
    await benchWorkout([[80, 8]]);
    later('2026-11-04T17:00:00Z', '2026-11-04');
    await benchWorkout([[82.5, 8]]);
    const h = await svc.exerciseHistory(U, bench);
    expect(h.sessions.map((s) => s.date)).toEqual(['2026-11-04', '2026-11-01']);
    expect(h.current.max_weight!.value).toBe(82.5);
    const all = await svc.history(U);
    expect(all).toHaveLength(2);
    expect(all[0]).toMatchObject({ exercises: ['Жим штанги лёжа'], workingSets: 1, durationSec: 3000 });
  });

  it('отмена тренировки: ничего не остаётся, день не тренировочный', async () => {
    const s = await svc.start(U);
    await svc.addExercise(U, s.id, bench);
    await svc.discard(U, s.id);
    expect(await svc.active(U)).toBeNull();
    expect(await svc.isTrainingDay(U, today)).toBe(false);
    expect(await repos.workoutSets.count()).toBe(0);
  });

  it('замена упражнения сохраняет подходы; аналоги подбираются', async () => {
    const s = await svc.start(U);
    const we = await svc.addExercise(U, s.id, bench);
    const alts = await svc.alternatives(U, bench);
    expect(alts.length).toBeGreaterThan(2);
    const db2 = alts.find((a) => a.name === 'Жим гантелей лёжа')!;
    await svc.replaceExercise(U, we.id, db2.id);
    const view = await svc.getWorkout(U, s.id);
    expect(view.blocks[0]!.exercise.name).toBe('Жим гантелей лёжа');
    expect(view.blocks[0]!.sets).toHaveLength(1);
  });

  it('свои упражнения: создание, поиск, чужие не видны', async () => {
    const own = await svc.createExercise(U, { name: 'Жим в тренажёре Хаммер', primaryMuscle: 'chest', equipment: 'machine', trackingType: 'weight_reps' });
    expect((await svc.listExercises(U, { query: 'хаммер' }))[0]!.id).toBe(own.id);
    expect(await svc.listExercises(OTHER, { query: 'хаммер' })).toEqual([]);
    expect((await svc.listExercises(U, { muscles: ['chest'] })).every((e) => e.primaryMuscle === 'chest')).toBe(true);
    await expect(svc.deleteExercise(OTHER, own.id)).rejects.toThrow();
    await expect(svc.createExercise(U, { name: ' ', primaryMuscle: 'chest', equipment: 'machine', trackingType: 'reps' })).rejects.toThrow(/название/);
  });

  it('чужую тренировку нельзя читать и менять', async () => {
    const s = await svc.start(U);
    await expect(svc.getWorkout(OTHER, s.id)).rejects.toThrow(/не найдена/);
    await expect(svc.addExercise(OTHER, s.id, bench)).rejects.toThrow(/не найдена/);
    await expect(svc.discard(OTHER, s.id)).rejects.toThrow(/не найдена/);
  });
});
