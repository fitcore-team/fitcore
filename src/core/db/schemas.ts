/**
 * Схемы Zod для проверки записей и вывода типов TypeScript.
 * Соответствуют документу docs/02-DATABASE.md.
 */
import { z } from 'zod';

// ───────────────────────── Общие типы ─────────────────────────

export const zId = z.uuid();
export const zIsoDateTime = z.iso.datetime({ offset: true });
export const zLocalDate = z.iso.date();
const zPositive = z.number().finite().positive();
const zNonNeg = z.number().finite().nonnegative();
const zScale5 = z.number().int().min(1).max(5);

/** Служебные поля любой сущности. */
export const baseEntity = z.object({
  id: zId,
  createdAt: zIsoDateTime,
  updatedAt: zIsoDateTime,
  deletedAt: zIsoDateTime.nullable(),
});
const userScoped = baseEntity.extend({ userId: zId });
/** Справочник: null — глобальная запись (поставляется с приложением), иначе — личная. */
const ownable = baseEntity.extend({ ownerUserId: zId.nullable() });

export type BaseEntity = z.infer<typeof baseEntity>;

// ───────────────────────── Справочники значений ─────────────────────────

export const Sex = z.enum(['male', 'female']);
export const ActivityLevel = z.enum(['sedentary', 'light', 'moderate', 'active', 'very_active']);
export const ExperienceLevel = z.enum(['none', 'beginner', 'intermediate', 'advanced', 'pro']);
export const TrainingLocation = z.enum(['gym', 'home', 'outdoor']);
export const GoalType = z.enum(['lose_fat', 'gain_muscle', 'strength', 'maintain', 'health', 'endurance']);
export const GoalStatus = z.enum(['active', 'completed', 'abandoned']);
export const TargetSource = z.enum(['formula', 'adaptive', 'manual']);
export const UnitSystem = z.enum(['metric', 'imperial']);

export const FoodSource = z.enum(['seed', 'user', 'import', 'ai']);
export const MealType = z.enum(['breakfast', 'lunch', 'dinner', 'snack']);

export const MuscleGroup = z.enum([
  'chest', 'lats', 'upper_back', 'lower_back', 'traps',
  'front_delts', 'side_delts', 'rear_delts',
  'biceps', 'triceps', 'forearms',
  'abs', 'obliques',
  'quads', 'hamstrings', 'glutes', 'adductors', 'calves',
]);
export const Equipment = z.enum([
  'barbell', 'dumbbell', 'machine', 'cable', 'kettlebell', 'bodyweight', 'band',
  'ez_bar', 'smith', 'trap_bar', 'pullup_bar', 'bench', 'other',
]);
export const Mechanic = z.enum(['compound', 'isolation']);
export const MovementPattern = z.enum([
  'squat', 'hinge', 'horizontal_push', 'vertical_push', 'horizontal_pull', 'vertical_pull',
  'lunge', 'carry', 'core', 'isolation', 'cardio',
]);
export const TrackingType = z.enum(['weight_reps', 'reps', 'time', 'distance_time']);
export const ProgramLevel = z.enum(['beginner', 'intermediate', 'advanced', 'pro']);
export const ProgramGoal = z.enum(['strength', 'hypertrophy', 'fat_loss', 'general', 'powerlifting']);
export const SplitType = z.enum(['full_body', 'upper_lower', 'ppl', 'bro_split', 'custom']);
export const IntensityType = z.enum(['weight', 'percent_1rm', 'rpe', 'rir']);
export const ProgressionType = z.enum(['linear', 'double', 'percent_wave', 'rpe']);
export const UserProgramStatus = z.enum(['active', 'paused', 'completed', 'abandoned']);
export const SessionStatus = z.enum(['in_progress', 'completed', 'abandoned']);
export const SetType = z.enum(['warmup', 'working', 'drop', 'failure', 'amrap']);
export const RecordType = z.enum(['e1rm', 'max_weight', 'max_reps', 'max_volume_session']);

export const BodyMetricType = z.enum([
  'weight', 'body_fat_pct', 'waist', 'chest', 'hips', 'arm', 'thigh', 'neck', 'calf',
]);
export const MetricSource = z.enum(['manual', 'scale', 'import']);

export const InsightCategory = z.enum(['nutrition', 'training', 'progress', 'recovery', 'data_quality']);
export const InsightSeverity = z.enum(['info', 'suggestion', 'warning']);
export const Confidence = z.enum(['high', 'medium', 'low']);
export const InsightStatus = z.enum(['new', 'seen', 'accepted', 'dismissed', 'expired']);
export const AuditAction = z.enum(['create', 'update', 'delete', 'restore']);

// ───────────────────────── Профиль ─────────────────────────

export const UserSchema = baseEntity.extend({
  displayName: z.string().trim().min(1).max(60),
  email: z.email().nullable(),
  locale: z.string().default('ru'),
  unitSystem: UnitSystem.default('metric'),
  timezone: z.string().min(1),
});

export const UserProfileSchema = userScoped.extend({
  effectiveFrom: zLocalDate,
  sex: Sex,
  birthDate: zLocalDate,
  heightCm: z.number().min(100).max(250),
  activityLevel: ActivityLevel,
  experienceLevel: ExperienceLevel,
  trainingDaysPerWeek: z.number().int().min(0).max(7),
  trainingLocation: TrainingLocation,
  equipment: z.array(Equipment),
  limitations: z.string().max(1000).nullable(),
});

export const GoalSchema = userScoped.extend({
  type: GoalType,
  targetWeightKg: zPositive.nullable(),
  weeklyRatePct: z.number().min(-1).max(0.5).nullable(),
  startedAt: zLocalDate,
  endedAt: zLocalDate.nullable(),
  status: GoalStatus,
});

export const NutritionTargetSchema = userScoped.extend({
  effectiveFrom: zLocalDate,
  goalId: zId.nullable(),
  kcal: zPositive,
  proteinG: zNonNeg,
  fatG: zNonNeg,
  carbsG: zNonNeg,
  trainingDayKcalDelta: z.number().finite(),
  source: TargetSource,
  explanation: z.record(z.string(), z.unknown()),
});

// ───────────────────────── Питание ─────────────────────────

export const FoodSchema = ownable.extend({
  name: z.string().trim().min(1).max(120),
  brand: z.string().max(80).nullable(),
  barcode: z.string().max(32).nullable(),
  kcal100: zNonNeg.max(900),
  protein100: zNonNeg.max(100),
  fat100: zNonNeg.max(100),
  carbs100: zNonNeg.max(100),
  fiber100: zNonNeg.max(100).nullable(),
  source: FoodSource,
  verified: z.boolean(),
  /** Категория справочника (крупы, мясо…). null — свой продукт без категории. Добавлено в схеме v2. */
  category: z.string().max(40).nullable().default(null),
});

export const FoodPortionSchema = baseEntity.extend({
  foodId: zId,
  name: z.string().trim().min(1).max(40),
  grams: zPositive,
});

export const RecipeSchema = ownable.extend({
  name: z.string().trim().min(1).max(120),
  servings: z.number().int().positive(),
  totalWeightG: zPositive.nullable(),
});

export const RecipeIngredientSchema = baseEntity.extend({
  recipeId: zId,
  foodId: zId,
  grams: zPositive,
});

export const MealSchema = userScoped.extend({
  localDate: zLocalDate,
  mealType: MealType,
  occurredAt: zIsoDateTime,
  note: z.string().max(500).nullable(),
});

export const MealItemSchema = baseEntity
  .extend({
    mealId: zId,
    foodId: zId.nullable(),
    recipeId: zId.nullable(),
    grams: zPositive,
    nameSnapshot: z.string().min(1),
    kcal: zNonNeg,
    proteinG: zNonNeg,
    fatG: zNonNeg,
    carbsG: zNonNeg,
  })
  // оба null — разовая запись по фото: КБЖУ хранятся в самой записи, в справочник она не попадает
  .refine((v) => v.foodId === null || v.recipeId === null, {
    message: 'Запись не может ссылаться и на продукт, и на рецепт',
  });

/** Шаблон приёма пищи: сохранённый набор продуктов («мой обычный завтрак»). Схема v2. */
export const MealTemplateItemSchema = z.object({
  foodId: zId.nullable(),
  recipeId: zId.nullable(),
  grams: zPositive,
  nameSnapshot: z.string().min(1),
  kcal: zNonNeg,
  proteinG: zNonNeg,
  fatG: zNonNeg,
  carbsG: zNonNeg,
});

export const MealTemplateSchema = userScoped.extend({
  name: z.string().trim().min(1).max(80),
  mealType: MealType.nullable(),
  items: z.array(MealTemplateItemSchema).min(1).max(100),
});

// ───────────────────────── Тренировки ─────────────────────────

export const ExerciseSchema = ownable.extend({
  name: z.string().trim().min(1).max(120),
  primaryMuscle: MuscleGroup,
  secondaryMuscles: z.array(MuscleGroup),
  equipment: Equipment,
  mechanic: Mechanic,
  movementPattern: MovementPattern,
  trackingType: TrackingType,
  difficulty: ProgramLevel,
  instructions: z.string().max(4000),
  alternatives: z.array(zId),
});

export const ProgramSchema = ownable.extend({
  name: z.string().trim().min(1).max(120),
  description: z.string().max(4000),
  level: ProgramLevel,
  goal: ProgramGoal,
  splitType: SplitType,
  daysPerWeek: z.number().int().min(1).max(7),
  durationWeeks: z.number().int().positive().nullable(),
  location: TrainingLocation,
  basedOnProgramId: zId.nullable(),
});

export const ProgramDaySchema = baseEntity.extend({
  programId: zId,
  weekIndex: z.number().int().nonnegative().nullable(),
  dayIndex: z.number().int().nonnegative(),
  name: z.string().trim().min(1).max(80),
});

export const ProgramExerciseSchema = baseEntity
  .extend({
    programDayId: zId,
    exerciseId: zId,
    order: z.number().int().nonnegative(),
    supersetGroup: z.number().int().nullable(),
    sets: z.number().int().min(1).max(20),
    repsMin: z.number().int().min(1).max(100),
    repsMax: z.number().int().min(1).max(100),
    intensityType: IntensityType,
    intensityValue: z.number().finite().nullable(),
    restSec: z.number().int().min(0).max(1800),
    progressionRuleId: zId.nullable(),
    notes: z.string().max(500).nullable(),
  })
  .refine((v) => v.repsMin <= v.repsMax, { message: 'Минимум повторений больше максимума' });

export const ProgressionRuleSchema = baseEntity.extend({
  type: ProgressionType,
  params: z.record(z.string(), z.unknown()),
});

export const UserProgramSchema = userScoped.extend({
  programId: zId,
  startedAt: zLocalDate,
  endedAt: zLocalDate.nullable(),
  status: UserProgramStatus,
  currentWeek: z.number().int().nonnegative(),
  currentDayIndex: z.number().int().nonnegative(),
  trainingMaxes: z.record(z.string(), zPositive),
});

export const WorkoutSessionSchema = userScoped.extend({
  userProgramId: zId.nullable(),
  programDayId: zId.nullable(),
  localDate: zLocalDate,
  startedAt: zIsoDateTime,
  endedAt: zIsoDateTime.nullable(),
  status: SessionStatus,
  sessionRpe: z.number().int().min(1).max(10).nullable(),
  note: z.string().max(1000).nullable(),
});

export const WorkoutExerciseSchema = baseEntity.extend({
  sessionId: zId,
  exerciseId: zId,
  programExerciseId: zId.nullable(),
  order: z.number().int().nonnegative(),
  note: z.string().max(500).nullable(),
});

export const WorkoutSetSchema = baseEntity.extend({
  workoutExerciseId: zId,
  setIndex: z.number().int().nonnegative(),
  setType: SetType,
  weightKg: zNonNeg.max(1000).nullable(),
  reps: z.number().int().min(0).max(1000).nullable(),
  rpe: z.number().min(1).max(10).nullable(),
  rir: z.number().int().min(0).max(10).nullable(),
  durationSec: zNonNeg.nullable(),
  distanceM: zNonNeg.nullable(),
  completed: z.boolean(),
});

export const PersonalRecordSchema = userScoped.extend({
  exerciseId: zId,
  recordType: RecordType,
  value: zPositive,
  achievedAt: zIsoDateTime,
  workoutSetId: zId.nullable(),
});

// ───────────────────────── Прогресс и восстановление ─────────────────────────

export const BodyMetricSchema = userScoped.extend({
  type: BodyMetricType,
  value: zPositive,
  localDate: zLocalDate,
  occurredAt: zIsoDateTime,
  source: MetricSource,
});

export const ProgressPhotoSchema = userScoped.extend({
  localDate: zLocalDate,
  pose: z.enum(['front', 'side', 'back']),
  fileRef: z.string().min(1),
});

export const DailyCheckinSchema = userScoped.extend({
  localDate: zLocalDate,
  sleepHours: z.number().min(0).max(24).nullable(),
  sleepQuality: zScale5.nullable(),
  energy: zScale5.nullable(),
  stress: zScale5.nullable(),
  soreness: zScale5.nullable(),
  steps: z.number().int().nonnegative().nullable(),
  note: z.string().max(500).nullable(),
});

// ───────────────────────── Аналитика ─────────────────────────

/** Производная таблица — точка встречи всех модулей. Пересчитывается из первичных данных. */
export const DailySummarySchema = userScoped.extend({
  localDate: zLocalDate,
  kcal: zNonNeg,
  proteinG: zNonNeg,
  fatG: zNonNeg,
  carbsG: zNonNeg,
  mealsCount: z.number().int().nonnegative(),
  targetKcal: zNonNeg.nullable(),
  targetProteinG: zNonNeg.nullable(),
  trained: z.boolean(),
  workoutVolumeKg: zNonNeg,
  workingSets: z.number().int().nonnegative(),
  avgRpe: z.number().nullable(),
  weightKg: zPositive.nullable(),
  weightTrendKg: zPositive.nullable(),
  sleepHours: z.number().nullable(),
  energy: z.number().nullable(),
  soreness: z.number().nullable(),
  steps: z.number().int().nullable(),
  computedAt: zIsoDateTime,
});

export const InsightSchema = userScoped.extend({
  ruleId: z.string().min(1),
  category: InsightCategory,
  severity: InsightSeverity,
  title: z.string().min(1).max(200),
  message: z.string().min(1).max(2000),
  explanation: z.record(z.string(), z.unknown()),
  dataRefs: z.array(z.object({ entity: z.string(), id: zId })),
  confidence: Confidence,
  action: z.record(z.string(), z.unknown()).nullable(),
  status: InsightStatus,
  feedback: z.string().max(500).nullable(),
  expiresAt: zIsoDateTime.nullable(),
});

/** Журнал всех изменений: «все действия сохраняются». */
export const ActivityLogSchema = z.object({
  id: zId,
  userId: zId.nullable(),
  entity: z.string().min(1),
  entityId: zId,
  action: AuditAction,
  diff: z.record(z.string(), z.unknown()),
  occurredAt: zIsoDateTime,
});

/** Служебные настройки приложения (ключ — значение). */
export const AppMetaSchema = z.object({
  key: z.string().min(1),
  value: z.unknown(),
});

// ───────────────────────── Типы ─────────────────────────

export type User = z.infer<typeof UserSchema>;
export type UserProfile = z.infer<typeof UserProfileSchema>;
export type Goal = z.infer<typeof GoalSchema>;
export type NutritionTarget = z.infer<typeof NutritionTargetSchema>;
export type Food = z.infer<typeof FoodSchema>;
export type FoodPortion = z.infer<typeof FoodPortionSchema>;
export type Recipe = z.infer<typeof RecipeSchema>;
export type RecipeIngredient = z.infer<typeof RecipeIngredientSchema>;
export type Meal = z.infer<typeof MealSchema>;
export type MealItem = z.infer<typeof MealItemSchema>;
export type MealTemplate = z.infer<typeof MealTemplateSchema>;
export type Exercise = z.infer<typeof ExerciseSchema>;
export type Program = z.infer<typeof ProgramSchema>;
export type ProgramDay = z.infer<typeof ProgramDaySchema>;
export type ProgramExercise = z.infer<typeof ProgramExerciseSchema>;
export type UserProgram = z.infer<typeof UserProgramSchema>;
export type WorkoutSession = z.infer<typeof WorkoutSessionSchema>;
export type WorkoutExercise = z.infer<typeof WorkoutExerciseSchema>;
export type WorkoutSet = z.infer<typeof WorkoutSetSchema>;
export type PersonalRecord = z.infer<typeof PersonalRecordSchema>;
export type BodyMetric = z.infer<typeof BodyMetricSchema>;
export type DailyCheckin = z.infer<typeof DailyCheckinSchema>;
export type DailySummary = z.infer<typeof DailySummarySchema>;
export type Insight = z.infer<typeof InsightSchema>;
export type ActivityLogEntry = z.infer<typeof ActivityLogSchema>;
