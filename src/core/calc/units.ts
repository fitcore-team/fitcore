/** Внутри системы всегда метрика. Перевод — только для отображения. */
export type UnitSystem = 'metric' | 'imperial';

const LB_PER_KG = 2.2046226218;

export const kgToLb = (kg: number) => kg * LB_PER_KG;
export const lbToKg = (lb: number) => lb / LB_PER_KG;

export function round(value: number, digits = 1): number {
  const k = 10 ** digits;
  return Math.round(value * k) / k;
}

/** «82,4 кг» / «181.7 lb» */
export function formatWeight(kg: number, system: UnitSystem = 'metric'): string {
  if (system === 'imperial') return `${round(kgToLb(kg))} lb`;
  return `${round(kg).toLocaleString('ru-RU')} кг`;
}

export function formatNumber(value: number, digits = 0): string {
  return round(value, digits).toLocaleString('ru-RU');
}
