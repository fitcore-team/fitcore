/**
 * Точка сборки приложения: единая БД, шина событий, репозитории и сервисы модулей.
 * Модули получают доступ к данным только отсюда.
 */
import { bus } from '@/core/events/bus';
import { createDatabase } from '@/core/db/database';
import { createRepositories } from '@/core/db/repository';
import { ProfileService, registerProfileSubscriptions } from '@/modules/profile/service';
import { NutritionService } from '@/modules/nutrition/service';
import { seedFoods } from '@/modules/nutrition/seed/seed';
import { TrainingService } from '@/modules/training/service';
import { seedExercises } from '@/modules/training/seed/seed';
import { ProgramService, registerProgramSubscriptions } from '@/modules/training/programs/service';
import { seedPrograms } from '@/modules/training/programs/seed';
import { ageOn } from '@/core/time/dates';
import { CheckinService } from '@/modules/recovery/service';
import { ProgressService } from '@/modules/progress/service';
import { AnalyticsService, registerAnalyticsSubscriptions } from '@/modules/analytics/service';
import { analyticsDeps } from '@/modules/analytics/deps';

export const db = createDatabase();
export const repos = createRepositories(db, bus);
export { bus };

export const profileService = new ProfileService(db, repos, bus);

export const trainingService = new TrainingService(db, repos, bus, {
  today: (userId) => profileService.todayFor(userId),
});

export const programService = new ProgramService(db, repos, bus, trainingService, {
  today: (userId) => profileService.todayFor(userId),
  profile: async (userId) => {
    const s = await profileService.getState(userId);
    if (!s) return null;
    return {
      age: ageOn(s.profile.birthDate, s.today),
      experienceLevel: s.profile.experienceLevel,
      trainingDaysPerWeek: s.profile.trainingDaysPerWeek,
      trainingLocation: s.profile.trainingLocation,
      goalType: s.activeGoal?.type ?? 'maintain',
    };
  },
});

export const nutritionService = new NutritionService(db, repos, bus, {
  getTargetOn: (userId, date) => profileService.getTargetOn(userId, date),
  // Тренировка в этот день → норма калорий и углеводов выше
  isTrainingDay: (userId, date) => trainingService.isTrainingDay(userId, date),
  today: (userId) => profileService.todayFor(userId),
});

export const checkinService = new CheckinService(db, repos, bus);

export const progressService = new ProgressService(db, repos, bus, {
  today: (userId) => profileService.todayFor(userId),
  profile: async (userId) => {
    const s = await profileService.getState(userId);
    if (!s) return null;
    return { sex: s.profile.sex, heightCm: s.profile.heightCm, trainingDaysPerWeek: s.profile.trainingDaysPerWeek, targetWeightKg: s.activeGoal?.targetWeightKg ?? null, since: s.profileHistory.at(-1)!.effectiveFrom };
  },
  nutritionRange: (userId, from, to) => nutritionService.getRange(userId, from, to),
  loggedDates: (userId, from, to) => nutritionService.loggedDates(userId, from, to),
  workouts: (userId, from, to) => trainingService.completedSummaries(userId, from, to),
  completedDates: (userId, from, to) => trainingService.completedDates(userId, from, to),
  frequentExercises: (userId, from, to, limit) => trainingService.frequentExercises(userId, from, to, limit),
  exerciseBest: (userId, exerciseId, from) => trainingService.exerciseBest(userId, exerciseId, from),
  checkins: (userId, from, to) => checkinService.range(userId, from, to),
});

export const analyticsService = new AnalyticsService(db, repos, bus, analyticsDeps({ profile: profileService, nutrition: nutritionService, training: trainingService, checkins: checkinService }));

// Подписки модулей на события друг друга
registerProfileSubscriptions(bus, profileService);
registerProgramSubscriptions(bus, db, programService);
// аналитика пересчитывается в фоне, чтобы не задерживать запись данных
registerAnalyticsSubscriptions(bus, db, analyticsService, { debounceMs: 600, today: (u) => profileService.todayFor(u) });

/** Справочники: продукты и упражнения (загружаются/обновляются, только если версия устарела). */
export function seedReference(): Promise<void> {
  return Promise.all([seedFoods(db), seedExercises(db).then(() => seedPrograms(db))])
    .then(() => undefined)
    .catch((e) => console.error('[seed] не удалось загрузить справочники', e));
}

/** Однократная инициализация при старте. */
export const ready: Promise<void> = seedReference();

export const APP_VERSION = '0.9.0';
