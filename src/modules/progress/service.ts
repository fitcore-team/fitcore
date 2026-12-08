/**
 * Модуль «Прогресс»: общая картина изменений. Свои данные — вес и замеры; остальное
 * (питание, тренировки, самочувствие) читается через сервисы других модулей.
 */
import type { EventBus } from '@/core/events/bus';
import type { FitDB } from '@/core/db/database';
import type { Repositories } from '@/core/db/repository';
import type { BodyMetric, DailyCheckin, Exercise } from '@/core/db/schemas';
import { navyBodyFat } from '@/core/calc/body';
import { smoothedTrend, weeklyRate } from '@/core/calc/trend';
import { addDays, dateRange, diffDays, startOfWeek, type LocalDate } from '@/core/time/dates';
import { summarizeRange, type RangeDay } from '../nutrition/service';
import { MEASUREMENTS, MeasurementService, type MeasurementType } from './measurements';
import { WeightService, type WeightSummary } from './weight';

export interface ProgressProfile {
  sex: 'male' | 'female';
  heightCm: number;
  trainingDaysPerWeek: number;
  targetWeightKg: number | null;
  /** С какого дня пользователь ведёт учёт (дата онбординга): дни до неё не считаются пропусками. */
  since: LocalDate;
}

export interface WorkoutSummaryLite {
  sessionId: string;
  date: LocalDate;
  volumeKg: number;
  workingSets: number;
  exerciseIds: string[];
  sessionRpe?: number | null;
}

export interface ProgressDeps {
  today(userId: string): Promise<LocalDate>;
  profile(userId: string): Promise<ProgressProfile | null>;
  nutritionRange(userId: string, from: LocalDate, to: LocalDate): Promise<RangeDay[]>;
  loggedDates(userId: string, from: LocalDate, to: LocalDate): Promise<Set<LocalDate>>;
  workouts(userId: string, from: LocalDate, to: LocalDate): Promise<WorkoutSummaryLite[]>;
  completedDates(userId: string, from: LocalDate, to: LocalDate): Promise<Set<LocalDate>>;
  frequentExercises(userId: string, from: LocalDate, to: LocalDate, limit: number): Promise<Exercise[]>;
  exerciseBest(userId: string, exerciseId: string, from?: LocalDate): Promise<{ date: LocalDate; bestE1rm: number | null }[]>;
  checkins(userId: string, from: LocalDate, to: LocalDate): Promise<DailyCheckin[]>;
}

export interface Period {
  from: LocalDate;
  to: LocalDate;
}

export interface DayMark {
  date: LocalDate;
  food: boolean;
  trained: boolean;
  checkin: boolean;
  weighed: boolean;
}

export interface PeriodStats {
  period: Period;
  days: number;
  weightAvg: number | null;
  weightLast: number | null;
  measurements: Partial<Record<MeasurementType, number>>;
  nutrition: ReturnType<typeof summarizeRange>;
  workouts: number;
  volumeKg: number;
  workingSets: number;
  sleepAvg: number | null;
  energyAvg: number | null;
  stressAvg: number | null;
  sorenessAvg: number | null;
  checkinDays: number;
}

const avg = (xs: (number | null)[]): number | null => {
  const v = xs.filter((x): x is number => x !== null && Number.isFinite(x));
  return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : null;
};

/** Готовые пары периодов для сравнения: текущий (A) и предыдущий (B). */
export function presetPeriods(kind: 'week' | 'month' | '30d', today: LocalDate): { a: Period; b: Period } {
  if (kind === 'week') {
    const mon = startOfWeek(today);
    return { a: { from: mon, to: today }, b: { from: addDays(mon, -7), to: addDays(mon, -1) } };
  }
  if (kind === 'month') {
    const first = `${today.slice(0, 8)}01`;
    const prevLast = addDays(first, -1);
    return { a: { from: first, to: today }, b: { from: `${prevLast.slice(0, 8)}01`, to: prevLast } };
  }
  return { a: { from: addDays(today, -29), to: today }, b: { from: addDays(today, -59), to: addDays(today, -30) } };
}

/** Текущая серия дней подряд (заканчивается сегодня или вчера — сегодня ещё можно успеть) и лучшая серия. */
export function streaks(days: { date: LocalDate; ok: boolean }[], today: LocalDate): { current: number; best: number } {
  const ok = new Set(days.filter((d) => d.ok).map((d) => d.date));
  let best = 0;
  let run = 0;
  for (const d of [...days].sort((a, b) => a.date.localeCompare(b.date))) {
    run = d.ok ? run + 1 : 0;
    best = Math.max(best, run);
  }
  let current = 0;
  let cursor = ok.has(today) ? today : addDays(today, -1);
  while (ok.has(cursor)) {
    current++;
    cursor = addDays(cursor, -1);
  }
  return { current, best };
}

export class ProgressService {
  readonly weight: WeightService;
  readonly measurements: MeasurementService;

  constructor(
    db: FitDB,
    repos: Repositories,
    bus: EventBus,
    private deps: ProgressDeps,
  ) {
    this.weight = new WeightService(db, repos, bus);
    this.measurements = new MeasurementService(db, repos, bus);
  }

  /** Тело: вес с трендом, замеры, оценка % жира. */
  async body(userId: string) {
    const [weight, profile] = await Promise.all([this.weight.summary(userId), this.deps.profile(userId)]);
    const series: Partial<Record<MeasurementType, BodyMetric[]>> = {};
    for (const m of MEASUREMENTS) {
      const s = await this.measurements.series(userId, m.type);
      if (s.length) series[m.type] = s;
    }
    const last = (t: MeasurementType) => series[t]?.at(-1)?.value ?? null;
    const navy =
      profile && last('waist') && last('neck')
        ? navyBodyFat({ sex: profile.sex, heightCm: profile.heightCm, waistCm: last('waist')!, neckCm: last('neck')!, hipsCm: last('hips') })
        : null;
    return { weight, series, navyBodyFat: navy, targetWeightKg: profile?.targetWeightKg ?? null, sex: profile?.sex ?? 'male' };
  }

  /** Сила: расчётный 1ПМ по самым частым упражнениям за период. */
  async strength(userId: string, days = 180) {
    const today = await this.deps.today(userId);
    const from = addDays(today, -days);
    const list = await this.deps.frequentExercises(userId, from, today, 6);
    return Promise.all(
      list.map(async (exercise) => {
        const points = (await this.deps.exerciseBest(userId, exercise.id, from))
          .filter((p) => p.bestE1rm !== null && p.date >= from)
          .map((p) => ({ date: p.date, value: p.bestE1rm! }))
          .sort((a, b) => a.date.localeCompare(b.date));
        const first = points[0]?.value ?? null;
        const best = points.length ? Math.max(...points.map((p) => p.value)) : null;
        return { exercise, points, best, change: first !== null && best !== null ? Math.round((best - first) * 10) / 10 : null };
      }),
    );
  }

  /** Регулярность: отметки по дням и серии. */
  async regularity(userId: string, period: Period) {
    const today = await this.deps.today(userId);
    const [foodDays, trained, checkins, weight, profile] = await Promise.all([
      this.deps.loggedDates(userId, period.from, period.to),
      this.deps.completedDates(userId, period.from, period.to),
      this.deps.checkins(userId, period.from, period.to),
      this.weight.entries(userId),
      this.deps.profile(userId),
    ]);
    const checked = new Set(checkins.map((c) => c.localDate));
    const weighed = new Set(weight.map((w) => w.localDate));
    const days: DayMark[] = dateRange(period.from, period.to).map((date) => ({
      date,
      food: foodDays.has(date),
      trained: trained.has(date),
      checkin: checked.has(date),
      weighed: weighed.has(date),
    }));
    const since = profile?.since ?? period.from;
    const elapsed = days.filter((d) => d.date <= today && d.date >= since);
    const weeks = Math.max(1, elapsed.length / 7);
    return {
      days,
      foodDays: elapsed.filter((d) => d.food).length,
      trainedDays: elapsed.filter((d) => d.trained).length,
      checkinDays: elapsed.filter((d) => d.checkin).length,
      weighDays: elapsed.filter((d) => d.weighed).length,
      totalDays: elapsed.length,
      foodStreak: streaks(elapsed.map((d) => ({ date: d.date, ok: d.food })), today),
      workoutsPerWeek: Math.round((elapsed.filter((d) => d.trained).length / weeks) * 10) / 10,
      planPerWeek: profile?.trainingDaysPerWeek ?? null,
      since,
    };
  }

  async periodStats(userId: string, period: Period): Promise<PeriodStats> {
    const [food, workouts, checkins, weight] = await Promise.all([
      this.deps.nutritionRange(userId, period.from, period.to),
      this.deps.workouts(userId, period.from, period.to),
      this.deps.checkins(userId, period.from, period.to),
      this.weight.entries(userId),
    ]);
    const inPeriod = weight.filter((w) => w.localDate >= period.from && w.localDate <= period.to);
    const measurements: Partial<Record<MeasurementType, number>> = {};
    for (const m of MEASUREMENTS) {
      const s = (await this.measurements.series(userId, m.type)).filter((r) => r.localDate >= period.from && r.localDate <= period.to);
      if (s.length) measurements[m.type] = s.at(-1)!.value;
    }
    return {
      period,
      days: diffDays(period.from, period.to) + 1,
      weightAvg: avg(inPeriod.map((w) => w.value)),
      weightLast: inPeriod.at(-1)?.value ?? null,
      measurements,
      nutrition: summarizeRange(food),
      workouts: workouts.length,
      volumeKg: Math.round(workouts.reduce((a, w) => a + w.volumeKg, 0)),
      workingSets: workouts.reduce((a, w) => a + w.workingSets, 0),
      sleepAvg: avg(checkins.map((c) => c.sleepHours)),
      energyAvg: avg(checkins.map((c) => c.energy)),
      stressAvg: avg(checkins.map((c) => c.stress)),
      sorenessAvg: avg(checkins.map((c) => c.soreness)),
      checkinDays: checkins.length,
    };
  }

  /** Сравнение двух периодов, включая лучший расчётный 1ПМ по основным упражнениям. */
  async compare(userId: string, a: Period, b: Period) {
    const [sa, sb] = await Promise.all([this.periodStats(userId, a), this.periodStats(userId, b)]);
    const from = a.from < b.from ? a.from : b.from;
    const to = a.to > b.to ? a.to : b.to;
    const exercises = await this.deps.frequentExercises(userId, from, to, 5);
    const strength = await Promise.all(
      exercises.map(async (exercise) => {
        const pts = (await this.deps.exerciseBest(userId, exercise.id)).filter((p) => p.bestE1rm !== null);
        const best = (p: Period) => {
          const v = pts.filter((x) => x.date >= p.from && x.date <= p.to).map((x) => x.bestE1rm!);
          return v.length ? Math.max(...v) : null;
        };
        return { exercise, a: best(a), b: best(b) };
      }),
    );
    return { a: sa, b: sb, strength };
  }

  /** Сглаженный тренд и скорость — для подписи под графиком веса. */
  weightTrend(summary: WeightSummary) {
    return { trend: smoothedTrend(summary.entries.map((e) => ({ localDate: e.localDate, value: e.value }))), weeklyRate: summary.weeklyRateKg ?? weeklyRate(summary.trend) };
  }
}
