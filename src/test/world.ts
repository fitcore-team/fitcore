/**
 * Тестовый «мир»: все сервисы приложения на отдельной базе в памяти, с управляемыми часами.
 * Собирается так же, как src/app/services.ts — проверяет модули вместе, через их публичные сервисы.
 */
import { EventBus } from '@/core/events/bus';
import { createDatabase } from '@/core/db/database';
import { createRepositories } from '@/core/db/repository';
import { addDays, ageOn, type LocalDate } from '@/core/time/dates';
import { ProfileService, registerProfileSubscriptions } from '@/modules/profile/service';
import { NutritionService } from '@/modules/nutrition/service';
import { seedFoods } from '@/modules/nutrition/seed/seed';
import { TrainingService } from '@/modules/training/service';
import { seedExercises } from '@/modules/training/seed/seed';
import { ProgramService, registerProgramSubscriptions } from '@/modules/training/programs/service';
import { seedPrograms } from '@/modules/training/programs/seed';
import { CheckinService } from '@/modules/recovery/service';
import { ProgressService } from '@/modules/progress/service';
import type { OnboardingInput } from '@/modules/profile/validation';
import { AnalyticsService, registerAnalyticsSubscriptions } from '@/modules/analytics/service';
import { analyticsDeps } from '@/modules/analytics/deps';

export async function createWorld(startDate: LocalDate = '2026-10-01') {
  const db = createDatabase(`world-${crypto.randomUUID()}`);
  await db.open();
  const bus = new EventBus();
  const repos = createRepositories(db, bus);
  const clock = { now: new Date(`${startDate}T09:00:00Z`) };
  const today = () => clock.now.toISOString().slice(0, 10);

  const profile = new ProfileService(db, repos, bus, () => clock.now);
  const training = new TrainingService(db, repos, bus, { today: async () => today(), now: () => clock.now });
  const nutrition = new NutritionService(db, repos, bus, {
    getTargetOn: (u, d) => profile.getTargetOn(u, d),
    isTrainingDay: (u, d) => training.isTrainingDay(u, d),
    today: async () => today(),
  });
  const programs = new ProgramService(db, repos, bus, training, {
    today: async () => today(),
    profile: async (u) => {
      const s = await profile.getState(u);
      return s ? { age: ageOn(s.profile.birthDate, s.today), experienceLevel: s.profile.experienceLevel, trainingDaysPerWeek: s.profile.trainingDaysPerWeek, trainingLocation: s.profile.trainingLocation, goalType: s.activeGoal?.type ?? 'maintain' } : null;
    },
  });
  const checkins = new CheckinService(db, repos, bus);
  const progress = new ProgressService(db, repos, bus, {
    today: async () => today(),
    profile: async (u) => {
      const s = await profile.getState(u);
      return s ? { sex: s.profile.sex, heightCm: s.profile.heightCm, trainingDaysPerWeek: s.profile.trainingDaysPerWeek, targetWeightKg: s.activeGoal?.targetWeightKg ?? null, since: s.profileHistory.at(-1)!.effectiveFrom } : null;
    },
    nutritionRange: (u, f, t) => nutrition.getRange(u, f, t),
    loggedDates: (u, f, t) => nutrition.loggedDates(u, f, t),
    workouts: (u, f, t) => training.completedSummaries(u, f, t),
    completedDates: (u, f, t) => training.completedDates(u, f, t),
    frequentExercises: (u, f, t, l) => training.frequentExercises(u, f, t, l),
    exerciseBest: (u, id, from) => training.exerciseBest(u, id, from),
    checkins: (u, f, t) => checkins.range(u, f, t),
  });
  const analytics = new AnalyticsService(db, repos, bus, analyticsDeps({ profile, nutrition, training, checkins }), () => clock.now);
  registerProfileSubscriptions(bus, profile);
  registerProgramSubscriptions(bus, db, programs);
  await Promise.all([seedFoods(db), seedExercises(db).then(() => seedPrograms(db))]);

  const world = {
    db,
    bus,
    repos,
    profile,
    training,
    nutrition,
    programs,
    checkins,
    progress,
    analytics,
    today,
    /** Включить пересчёт аналитики по событиям (синхронно). По умолчанию выключен — для скорости. */
    withAnalyticsSubscriptions() {
      return registerAnalyticsSubscriptions(bus, db, analytics, { debounceMs: 0, today: async () => today() });
    },
    /** Перевести часы на n дней вперёд. */
    advance(days = 1) {
      clock.now = new Date(clock.now.getTime() + days * 86_400_000);
    },
    setDate(date: LocalDate) {
      clock.now = new Date(`${date}T09:00:00Z`);
    },
    async onboard(over: Partial<OnboardingInput> = {}) {
      return profile.completeOnboarding({
        displayName: 'Тест',
        sex: 'male',
        birthDate: '1996-05-10',
        heightCm: 180,
        weightKg: 82,
        activityLevel: 'light',
        experienceLevel: 'intermediate',
        trainingDaysPerWeek: 3,
        trainingLocation: 'gym',
        equipment: ['barbell', 'dumbbell', 'machine', 'cable'],
        limitations: null,
        goalType: 'lose_fat',
        weeklyRatePct: null,
        targetWeightKg: 76,
        timezone: 'UTC',
        ...over,
      });
    },
    /** Свободная тренировка: упражнение × подходы [вес, повторы]. */
    async workout(userId: string, exercises: { id: string; sets: [number, number][] }[]) {
      const s = await training.start(userId);
      for (const ex of exercises) {
        const we = await training.addExercise(userId, s.id, ex.id);
        let view = await training.getWorkout(userId, s.id);
        let block = view.blocks.find((b) => b.we.id === we.id)!;
        while (block.sets.length < ex.sets.length) {
          await training.addSet(userId, we.id);
          view = await training.getWorkout(userId, s.id);
          block = view.blocks.find((b) => b.we.id === we.id)!;
        }
        for (let i = 0; i < ex.sets.length; i++) {
          await training.updateSet(userId, block.sets[i]!.id, { weightKg: ex.sets[i]![0], reps: ex.sets[i]![1], completed: true });
        }
      }
      return training.finish(userId, s.id);
    },
    dates(from: LocalDate, n: number): LocalDate[] {
      return Array.from({ length: n }, (_, i) => addDays(from, i));
    },
  };
  return world;
}

export type World = Awaited<ReturnType<typeof createWorld>>;
