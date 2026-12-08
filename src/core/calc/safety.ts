/**
 * Ограничители для расчётов питания и тренировочной прогрессии.
 * Не отключаются пользователем.
 */
export const SAFETY = {
  /** Абсолютный минимум калорий в сутки. */
  MIN_KCAL: { male: 1500, female: 1200 },
  /** Максимальный дефицит — доля от суточного расхода. */
  MAX_DEFICIT_FRACTION: 0.25,
  /** Максимальный профицит — доля от суточного расхода. */
  MAX_SURPLUS_FRACTION: 0.2,
  /** Максимальный темп снижения веса, % массы тела в неделю. */
  MAX_LOSS_RATE_PCT: 1,
  /** Максимальный темп набора веса, % массы тела в неделю. */
  MAX_GAIN_RATE_PCT: 0.5,
  /** Максимальный прирост рабочего веса за один шаг прогрессии. */
  MAX_LOAD_INCREASE_FRACTION: 0.1,
  /** До этого возраста — без дефицита калорий и работы на максимум. */
  ADULT_AGE: 18,
  /** Допустимые диапазоны входных данных. */
  RANGES: {
    age: [14, 100],
    heightCm: [120, 230],
    weightKg: [30, 300],
  },
} as const;

export type Sex = 'male' | 'female';

export function isMinor(age: number): boolean {
  return age < SAFETY.ADULT_AGE;
}

export function minKcal(sex: Sex, bmr: number): number {
  return Math.max(SAFETY.MIN_KCAL[sex], Math.round(bmr));
}

/** Ограничивает прирост веса на снаряде: не более 10% за шаг. */
export function clampLoadIncrease(previousKg: number, proposedKg: number): number {
  if (previousKg <= 0) return proposedKg;
  const max = previousKg * (1 + SAFETY.MAX_LOAD_INCREASE_FRACTION);
  return Math.min(proposedKg, max);
}

export function inRange(value: number, [min, max]: readonly [number, number]): boolean {
  return Number.isFinite(value) && value >= min && value <= max;
}
