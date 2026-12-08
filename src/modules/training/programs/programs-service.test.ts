import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EventBus } from '@/core/events/bus';
import { createDatabase, type FitDB } from '@/core/db/database';
import { createRepositories, type Repositories } from '@/core/db/repository';
import { stableId } from '@/core/ids';
import { addDays } from '@/core/time/dates';
import { seedExercises, exerciseKey } from '../seed/seed';
import { TrainingService } from '../service';
import { LIBRARY } from './library';
import { seedPrograms } from './seed';
import { ProgramError, ProgramService, registerProgramSubscriptions, type ProgramDraft, type ProgramProfile } from './service';

let db: FitDB;
let bus: EventBus;
let repos: Repositories;
let training: TrainingService;
let programs: ProgramService;
let today: string;
let clock: Date;
let profile: ProgramProfile | null;
const U = '11111111-1111-4111-8111-111111111111';
const OTHER = '99999999-9999-4999-8999-999999999999';
const pid = (key: string) => stableId(`program:${key}`);
const exId = (name: string) => stableId(exerciseKey(name));

beforeEach(async () => {
  db = createDatabase(`pr-${crypto.randomUUID()}`);
  await db.open();
  bus = new EventBus();
  repos = createRepositories(db, bus);
  today = '2026-11-02';
  clock = new Date('2026-11-02T17:00:00Z');
  profile = { age: 30, experienceLevel: 'beginner', trainingDaysPerWeek: 3, trainingLocation: 'gym', goalType: 'lose_fat' };
  training = new TrainingService(db, repos, bus, { today: async () => today, now: () => clock });
  programs = new ProgramService(db, repos, bus, training, { today: async () => today, profile: async () => profile });
  registerProgramSubscriptions(bus, db, programs);
  await seedExercises(db);
  await seedPrograms(db);
});

afterEach(async () => {
  await db.delete();
});

function nextDay() {
  today = addDays(today, 1);
  clock = new Date(clock.getTime() + 86_400_000);
}

const START: Record<string, number> = { barbell: 40, dumbbell: 12, kettlebell: 12, machine: 30, cable: 25, smith: 30, trap_bar: 50, ez_bar: 20, other: 10, pullup_bar: 10 };

/** Выполнить следующую тренировку программы: все подходы с предложенными значениями (или стартовыми). */
async function doProgramWorkout(opts: { failFirst?: boolean } = {}) {
  const s = await programs.startWorkout(U);
  const view = await training.getWorkout(U, s.id);
  const log: { name: string; weight: number | null; sets: number; reps: number | null }[] = [];
  for (const b of view.blocks) {
    const t = b.exercise.trackingType;
    for (const [k, set] of b.sets.entries()) {
      const weight = t === 'weight_reps' ? (set.weightKg ?? START[b.exercise.equipment] ?? 20) : null;
      const reps = t === 'time' ? null : (set.reps ?? 8) - (opts.failFirst && k === b.sets.length - 1 ? 2 : 0);
      await training.updateSet(U, set.id, {
        weightKg: weight,
        reps,
        durationSec: t === 'time' ? (set.durationSec ?? 30) : null,
        rpe: 8,
        completed: true,
      });
    }
    log.push({ name: b.exercise.name, weight: b.sets[0]?.weightKg ?? null, sets: b.sets.length, reps: b.sets[0]?.reps ?? null });
  }
  clock = new Date(clock.getTime() + 60 * 60_000);
  await training.finish(U, s.id);
  nextDay();
  return { log, note: view.blocks[0]?.we.note ?? '' };
}

describe('библиотека в базе', () => {
  it('14 программ, загрузка идемпотентна', async () => {
    expect(await db.programs.count()).toBe(14);
    expect(await db.progressionRules.count()).toBe(8);
    expect(await seedPrograms(db)).toEqual({ updated: false });
    const v = await programs.get(U, await pid('upper_lower'));
    expect(v.days.map((d) => d.day.name)).toEqual(['Верх А', 'Низ А', 'Верх Б', 'Низ Б']);
    expect(v.validation.errors).toEqual([]);
    expect(v.maxLifts).toEqual([]);
    const pl = await programs.get(U, await pid('pl_peak12'));
    expect(pl.maxLifts.map((e) => e.name).sort()).toEqual(['Жим штанги лёжа', 'Приседания со штангой', 'Становая тяга']);
  });
});

describe('подбор программ', () => {
  it('новичок в зале, похудение, 3 дня → «Похудение + сила» первой, без продвинутых', async () => {
    const rec = await programs.recommend(U);
    expect(rec[0]!.name).toBe('Похудение + сила');
    expect(rec.every((p) => p.level === 'beginner')).toBe(true);
  });

  it('дома → домашняя программа', async () => {
    profile = { ...profile!, trainingLocation: 'home', goalType: 'health' };
    expect((await programs.recommend(U))[0]!.name).toBe('Дома: свой вес');
  });

  it('опытный на силу 4 дня → продвинутые/профи силовые', async () => {
    profile = { ...profile!, experienceLevel: 'pro', goalType: 'strength', trainingDaysPerWeek: 4 };
    const rec = await programs.recommend(U);
    expect(['pro', 'advanced']).toContain(rec[0]!.level);
    expect(['strength', 'powerlifting']).toContain(rec[0]!.goal);
  });

  it('подростку не предлагаются продвинутые и профи', async () => {
    profile = { ...profile!, age: 16, experienceLevel: 'pro', goalType: 'strength' };
    expect((await programs.recommend(U, 14)).some((p) => p.level === 'advanced' || p.level === 'pro')).toBe(false);
  });
});

describe('запись на программу', () => {
  it('подростку нельзя записаться на программу профи', async () => {
    profile = { ...profile!, age: 15 };
    await expect(programs.enroll(U, await pid('pl_peak12'), {})).rejects.toThrow(/До 18 лет/);
  });

  it('процентная программа требует максимумов; с ними — запись, прошлая программа закрывается', async () => {
    await programs.enroll(U, await pid('start_ab'));
    await expect(programs.enroll(U, await pid('pl_peak12'))).rejects.toThrow(/тренировочный максимум.*Приседания/);
    const maxes = { [await exId('Приседания со штангой')]: 140, [await exId('Жим штанги лёжа')]: 100, [await exId('Становая тяга')]: 170 };
    await programs.enroll(U, await pid('pl_peak12'), maxes);
    const all = await repos.userPrograms.getAll();
    expect(all.map((u) => u.status).sort()).toEqual(['abandoned', 'active']);
    const a = (await programs.active(U))!;
    expect(a.program.name).toBe('Пауэрлифтинг: подводка 12 недель');
    expect(a).toMatchObject({ week: 1, sessionsDone: 0 });
  });

  it('максимум оценивается по истории, если не указан', async () => {
    // сделать свободную тренировку с жимом — появится история
    const s = await training.start(U);
    await training.addExercise(U, s.id, await exId('Жим штанги лёжа'));
    const set = (await training.getWorkout(U, s.id)).blocks[0]!.sets[0]!;
    await training.updateSet(U, set.id, { weightKg: 100, reps: 5, completed: true });
    await training.finish(U, s.id);
    const sug = await programs.suggestedMaxes(U, await pid('pl_peak12'));
    expect(sug[await exId('Жим штанги лёжа')]).toBe(103); // 114,6 × 0,9 = 103,1 → 103
    expect(sug[await exId('Становая тяга')]).toBeNull();
  });
});

describe('тренировка по программе', () => {
  it('день программы → упражнения с планом и подходами; после завершения — следующий день', async () => {
    await programs.enroll(U, await pid('start_ab'));
    const [s, sameSession] = await Promise.all([programs.startWorkout(U), programs.startWorkout(U)]);
    expect(sameSession.id).toBe(s.id);
    expect(s.userProgramId).not.toBeNull();
    const view = await training.getWorkout(U, s.id);
    expect(view.blocks.map((b) => b.exercise.name)).toEqual(['Приседания со штангой', 'Жим штанги лёжа', 'Тяга штанги в наклоне', 'Румынская тяга со штангой', 'Планка']);
    expect(view.blocks[0]!.sets).toHaveLength(3);
    expect(view.blocks[0]!.we.note).toMatch(/План: 3×5 .*Подберите вес/);
    expect(view.blocks[4]!.sets[0]!.durationSec).toBe(30); // планка — время
    // повторный старт возвращает ту же тренировку
    expect((await programs.startWorkout(U)).id).toBe(s.id);

    for (const b of view.blocks) for (const set of b.sets) await training.updateSet(U, set.id, { weightKg: b.exercise.trackingType === 'weight_reps' ? 40 : null, reps: b.exercise.trackingType === 'time' ? null : set.reps, durationSec: set.durationSec, completed: true });
    await training.finish(U, s.id);
    const a = (await programs.active(U))!;
    expect(a.nextDay.name).toBe('Б — тяга и плечи');
    expect(a.sessionsDone).toBe(1);
  });

  it('удаление тренировки возвращает позицию в программе', async () => {
    await programs.enroll(U, await pid('start_ab'));
    await doProgramWorkout();
    const s = (await repos.workoutSessions.getAll()).find((x) => x.status === 'completed')!;
    await training.deleteWorkout(U, s.id);
    expect((await programs.active(U))!.nextDay.name).toBe('А — присед и жим');
  });
});

describe('симуляция программ', () => {
  it('линейная (Старт А/Б): вес растёт каждую тренировку, без скачков больше 10%', async () => {
    await programs.enroll(U, await pid('start_ab'));
    const squats: number[] = [];
    for (let i = 0; i < 12; i++) {
      const { log } = await doProgramWorkout();
      const sq = log.find((l) => l.name === 'Приседания со штангой');
      if (sq?.weight) squats.push(sq.weight);
    }
    expect(squats[0]).toBe(42.5); // старт 40: шаг +5, но не больше +10% → 42,5
    for (let i = 1; i < squats.length; i++) {
      expect(squats[i]!).toBeGreaterThan(squats[i - 1]!);
      expect(squats[i]! - squats[i - 1]!).toBeLessThanOrEqual(Math.max(squats[i - 1]! * 0.1, 2.5) + 1e-9);
    }
    expect((await programs.active(U))!.week).toBe(5); // 12 тренировок по 3 в неделю
  });

  it('линейная: два провала подряд → разгрузка −10%', async () => {
    await programs.enroll(U, await pid('strength5x5'));
    const w: number[] = [];
    for (let i = 0; i < 6; i++) {
      // тренировки 3 и 4 (обе — день А с жимом лёжа) — с провалом последнего подхода
      const { log } = await doProgramWorkout({ failFirst: i === 2 || i === 4 });
      const bench = log.find((l) => l.name === 'Жим штанги лёжа');
      if (bench?.weight) w.push(bench.weight);
    }
    // день А: тренировки 1, 3, 5 → 42,5 (старт 40 +2,5), 45, 45 (провал → повтор)…
    expect(w.length).toBeGreaterThanOrEqual(2);
    const a = (await programs.active(U))!;
    const plan = await programs.planForDay(U, a, (await programs.get(U, a.program.id)).days[0]!.day);
    const bench = plan.find((p) => p.view.exercise.name === 'Жим штанги лёжа')!;
    expect(bench.suggestion.note).toMatch(/снижение/);
  });

  it('мезоцикл: подходы растут, 6-я неделя — разгрузка, программа завершается', async () => {
    await programs.enroll(U, await pid('meso'));
    const firstEx: { sets: number; week: number }[] = [];
    for (let i = 0; i < 30; i++) {
      const before = (await programs.active(U))!;
      const { log } = await doProgramWorkout();
      if (before.nextDay.dayIndex === 0) firstEx.push({ sets: log[0]!.sets, week: before.week });
    }
    expect(firstEx.find((x) => x.week === 1)!.sets).toBe(3);
    expect(firstEx.find((x) => x.week === 3)!.sets).toBe(4);
    expect(firstEx.find((x) => x.week === 5)!.sets).toBe(5);
    expect(firstEx.find((x) => x.week === 6)!.sets).toBe(2); // разгрузка
    const up = (await repos.userPrograms.getAll())[0]!;
    expect(up.status).toBe('completed');
    expect(await programs.active(U)).toBeNull();
  }, 60_000);

  it('процентная подводка: веса идут по таблице недель от максимума', async () => {
    const sq = await exId('Приседания со штангой');
    await programs.enroll(U, await pid('pl_peak12'), { [sq]: 100, [await exId('Жим штанги лёжа')]: 80, [await exId('Становая тяга')]: 120 });
    const squatByWeek: Record<number, number> = {};
    for (let i = 0; i < 48; i++) {
      const before = (await programs.active(U))!;
      const { log } = await doProgramWorkout();
      const s = log.find((l) => l.name === 'Приседания со штангой');
      if (s && before.nextDay.dayIndex === 0) squatByWeek[before.week] = s.weight!;
    }
    expect(squatByWeek[1]).toBe(70);
    expect(squatByWeek[4]).toBe(60); // разгрузка
    expect(squatByWeek[7]).toBe(85);
    expect(squatByWeek[11]).toBe(95);
    expect(squatByWeek[12]).toBe(60); // снижение перед стартом
    expect((await repos.userPrograms.getAll())[0]!.status).toBe('completed');
  }, 90_000);

  for (const p of LIBRARY) {
    it(`«${p.name}»: две недели проходят без ошибок`, async () => {
      profile = { ...profile!, age: 30 };
      const maxes: Record<string, number> = {};
      const view = await programs.get(U, await pid(p.key));
      for (const e of view.maxLifts) maxes[e.id] = 100;
      await programs.enroll(U, view.program.id, maxes);
      for (let i = 0; i < p.daysPerWeek * 2; i++) await doProgramWorkout();
      const a = await programs.active(U);
      expect(a?.week ?? p.durationWeeks).toBe(3);
    }, 60_000);
  }
});

describe('конструктор', () => {
  async function draft(): Promise<ProgramDraft> {
    const E = async (name: string, sets = 3) => ({ exerciseId: await exId(name), sets, repsMin: 8, repsMax: 12, restSec: 90, ruleKey: 'dbl' as const, rpe: null });
    return {
      name: 'Моя фулбоди',
      description: '',
      level: 'beginner',
      goal: 'general',
      location: 'gym',
      daysPerWeek: 3,
      durationWeeks: null,
      days: [
        {
          name: 'День 1',
          exercises: [
            await E('Приседания со штангой'),
            await E('Румынская тяга со штангой'),
            await E('Жим штанги лёжа'),
            await E('Тяга штанги в наклоне'),
            await E('Жим гантелей сидя'),
            await E('Тяга верхнего блока к груди'),
          ],
        },
      ],
    };
  }

  it('сохранение, правка, запись и тренировка по своей программе', async () => {
    const d = await draft();
    const { program, validation } = await programs.save(U, d);
    expect(validation.warnings).toEqual([]);
    expect((await programs.list(U))[0]!.id).toBe(program.id); // свои — первыми
    expect((await programs.list(OTHER)).some((p) => p.id === program.id)).toBe(false);

    const edited = { ...d, days: [...d.days, { name: 'День 2', exercises: d.days[0]!.exercises.slice(0, 2) }] };
    await programs.save(U, edited, program.id);
    const v = await programs.get(U, program.id);
    expect(v.days).toHaveLength(2);
    expect(v.days[1]!.exercises).toHaveLength(2);

    await programs.enroll(U, program.id);
    const { log } = await doProgramWorkout();
    expect(log).toHaveLength(6);
  });

  it('ошибки проверки блокируют сохранение; чужую программу менять нельзя', async () => {
    const d = await draft();
    await expect(programs.save(U, { ...d, days: [{ name: 'x', exercises: [] }] })).rejects.toThrow(ProgramError);
    await expect(programs.save(U, { ...d, name: '' })).rejects.toThrow(/название/);
    await expect(programs.save(U, { ...d, durationWeeks: 100 })).rejects.toThrow(/52/);
    const { program } = await programs.save(U, d);
    await expect(programs.save(OTHER, d, program.id)).rejects.toThrow(/только свои/);
    await expect(programs.delete(U, await pid('ppl'))).rejects.toThrow(/только свои/);
  });

  it('копия из библиотеки сохраняет правила (включая процентные) и ссылку на оригинал', async () => {
    const copy = await programs.copy(U, await pid('pl_peak12'));
    expect(copy.name).toMatch(/\(моя\)/);
    const v = await programs.get(U, copy.id);
    expect((await repos.programs.get(copy.id))!.basedOnProgramId).toBe(await pid('pl_peak12'));
    expect(v.maxLifts).toHaveLength(3);
    expect(v.days[0]!.exercises[0]!.ruleKey).toBe('wave12');
    // оригинал не изменился
    expect((await programs.get(U, await pid('pl_peak12'))).own).toBe(false);
  });

  it('удаление своей программы снимает с неё запись', async () => {
    const { program } = await programs.save(U, await draft());
    await programs.enroll(U, program.id);
    await programs.delete(U, program.id);
    expect(await programs.active(U)).toBeNull();
  });
});
