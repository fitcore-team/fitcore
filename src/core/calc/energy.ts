import { SAFETY, isMinor, minKcal, type Sex } from './safety';

export type ActivityLevel = 'sedentary' | 'light' | 'moderate' | 'active' | 'very_active';
export type GoalType = 'lose_fat' | 'gain_muscle' | 'strength' | 'maintain' | 'health' | 'endurance';

/**
 * Коэффициенты БЫТОВОЙ активности (без тренировок).
 * Стандартные коэффициенты (1,375 / 1,55 / 1,725) уже включают спорт, а у нас тренировка
 * учитывается отдельно — надбавкой в тренировочный день. Поэтому здесь только образ жизни:
 * работа, ходьба, быт. Так нагрузка не считается дважды.
 */
export const ACTIVITY_FACTORS: Record<ActivityLevel, number> = {
  sedentary: 1.2, // сидячая работа, мало ходьбы
  light: 1.3, // сидячая работа + прогулки, 5–8 тыс. шагов
  moderate: 1.4, // много на ногах, 8–12 тыс. шагов
  active: 1.5, // физическая работа или 12+ тыс. шагов
  very_active: 1.7, // тяжёлый физический труд
};

/**
 * Расход на силовую тренировку ≈ 3,5 ккал на кг массы тела
 * (~1 час, MET ≈ 4,5 за вычетом покоя).
 */
export const TRAINING_KCAL_PER_KG = 3.5;

export function trainingDayBonus(weightKg: number): number {
  return Math.round((weightKg * TRAINING_KCAL_PER_KG) / 10) * 10;
}

/** Калорий в 1 кг изменения массы тела (усреднённо). */
export const KCAL_PER_KG = 7700;

export interface BodyInput {
  sex: Sex;
  weightKg: number;
  heightCm: number;
  age: number;
}

/** Базовый обмен по формуле Миффлина — Сан Жеора. */
export function bmrMifflin({ sex, weightKg, heightCm, age }: BodyInput): number {
  const base = 10 * weightKg + 6.25 * heightCm - 5 * age;
  return base + (sex === 'male' ? 5 : -161);
}

/** Суточный расход калорий по коэффициенту активности. */
export function tdeeFromActivity(bmr: number, level: ActivityLevel): number {
  return bmr * ACTIVITY_FACTORS[level];
}

/** Темп изменения веса по умолчанию для цели, % массы в неделю (− снижение, + набор). */
export function defaultWeeklyRatePct(goal: GoalType): number {
  switch (goal) {
    case 'lose_fat':
      return -0.5;
    case 'gain_muscle':
      return 0.25;
    default:
      return 0;
  }
}

export interface CalorieTarget {
  kcal: number;
  /** Фактически применённый темп после ограничителей, % массы в неделю. */
  weeklyRatePct: number;
  /** Пояснения, какие ограничители сработали — для экрана «почему такая норма». */
  adjustments: string[];
}

/**
 * Целевая калорийность с учётом цели и ограничителей безопасности.
 * @param weeklyRatePct желаемый темп (− снижение, + набор); по умолчанию — из цели.
 */
export function calorieTarget(params: {
  tdee: number;
  bmr: number;
  sex: Sex;
  age: number;
  weightKg: number;
  goal: GoalType;
  weeklyRatePct?: number;
}): CalorieTarget {
  const { tdee, bmr, sex, age, weightKg, goal } = params;
  const adjustments: string[] = [];
  let rate = params.weeklyRatePct ?? defaultWeeklyRatePct(goal);

  if (isMinor(age) && rate < 0) {
    rate = 0;
    adjustments.push('До 18 лет дефицит калорий не назначается — норма равна расходу.');
  }
  if (rate < -SAFETY.MAX_LOSS_RATE_PCT) {
    rate = -SAFETY.MAX_LOSS_RATE_PCT;
    adjustments.push(`Темп снижения ограничен ${SAFETY.MAX_LOSS_RATE_PCT}% массы тела в неделю.`);
  }
  if (rate > SAFETY.MAX_GAIN_RATE_PCT) {
    rate = SAFETY.MAX_GAIN_RATE_PCT;
    adjustments.push(`Темп набора ограничен ${SAFETY.MAX_GAIN_RATE_PCT}% массы тела в неделю.`);
  }

  const dailyDelta = (weightKg * (rate / 100) * KCAL_PER_KG) / 7;
  let kcal = tdee + dailyDelta;

  const maxDeficit = tdee * (1 - SAFETY.MAX_DEFICIT_FRACTION);
  if (kcal < maxDeficit) {
    kcal = maxDeficit;
    adjustments.push(`Дефицит ограничен ${SAFETY.MAX_DEFICIT_FRACTION * 100}% от расхода.`);
  }
  const maxSurplus = tdee * (1 + SAFETY.MAX_SURPLUS_FRACTION);
  if (kcal > maxSurplus) {
    kcal = maxSurplus;
    adjustments.push(`Профицит ограничен ${SAFETY.MAX_SURPLUS_FRACTION * 100}% от расхода.`);
  }
  const floor = minKcal(sex, bmr);
  if (kcal < floor) {
    kcal = floor;
    adjustments.push(`Норма поднята до безопасного минимума ${floor} ккал.`);
  }

  // фактический темп после всех ограничений
  const appliedRate = weightKg > 0 ? (((kcal - tdee) * 7) / KCAL_PER_KG / weightKg) * 100 : 0;
  return { kcal: Math.round(kcal), weeklyRatePct: Math.round(appliedRate * 100) / 100, adjustments };
}

export interface MacroTargets {
  proteinG: number;
  fatG: number;
  carbsG: number;
}

/** Белок, г на кг массы тела, по цели. */
export const PROTEIN_PER_KG: Record<GoalType, number> = {
  lose_fat: 2.0,
  gain_muscle: 1.8,
  strength: 1.8,
  maintain: 1.6,
  health: 1.4,
  endurance: 1.6,
};
export const FAT_MIN_PER_KG = 0.8;
export const FAT_SHARE = 0.25;

/**
 * БЖУ из калорийности: белок по цели, жиры — не меньше 0,8 г/кг (или 25% ккал),
 * углеводы — остаток. Ни одно значение не уходит в минус.
 */
export function macroTargets(kcal: number, weightKg: number, goal: GoalType): MacroTargets {
  let proteinG = weightKg * PROTEIN_PER_KG[goal];
  let fatG = Math.max(weightKg * FAT_MIN_PER_KG, (kcal * FAT_SHARE) / 9);

  // Если белок + жиры не помещаются в калорийность — ужимаем пропорционально.
  const pfKcal = proteinG * 4 + fatG * 9;
  if (pfKcal > kcal) {
    const k = kcal / pfKcal;
    proteinG *= k;
    fatG *= k;
  }
  const carbsG = Math.max(0, (kcal - proteinG * 4 - fatG * 9) / 4);
  return { proteinG: Math.round(proteinG), fatG: Math.round(fatG), carbsG: Math.round(carbsG) };
}

export function kcalFromMacros(m: MacroTargets): number {
  return m.proteinG * 4 + m.fatG * 9 + m.carbsG * 4;
}
