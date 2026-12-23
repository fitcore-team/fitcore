import { expect, type Page } from '@playwright/test';

export interface OnboardOptions {
  name?: string;
  sex?: 'Мужской' | 'Женский';
  birthDate?: string;
  height?: string;
  weight?: string;
  goal?: string;
  pace?: string;
  targetWeight?: string;
  experience?: string;
  activity?: string;
}

/** Нажать на карточку выбора (радиокнопку) по тексту. */
export async function choose(page: Page, text: string) {
  await page.locator('label.choice').filter({ hasText: text }).first().click();
}

export const next = (page: Page) => page.getByRole('button', { name: 'Далее' }).click();

/** Полный онбординг через интерфейс. По умолчанию: мужчина 30 лет, 180 см, 82,4 кг, похудение. */
export async function onboard(page: Page, o: OnboardOptions = {}) {
  await page.goto('/');
  await expect(page).toHaveURL(/\/onboarding$/);
  await page.getByRole('button', { name: 'Начать' }).click();

  await page.getByLabel('Имя или никнейм').fill(o.name ?? 'Олег');
  await choose(page, o.sex ?? 'Мужской');
  await page.getByLabel('Дата рождения').fill(o.birthDate ?? '1996-05-10');
  await page.getByLabel('Рост').fill(o.height ?? '180');
  await page.getByLabel('Вес', { exact: true }).fill(o.weight ?? '82,4');
  await next(page);

  await choose(page, o.goal ?? 'Снизить вес');
  if (o.pace) await choose(page, o.pace);
  if (o.targetWeight) await page.getByLabel('Целевой вес (необязательно)').fill(o.targetWeight);
  await next(page);

  await choose(page, o.experience ?? '6 месяцев – 2 года');
  await next(page);

  if (o.activity) await choose(page, o.activity);
  await next(page);

  await expect(page.getByTestId('onboarding-result')).toBeVisible();
  await page.getByRole('button', { name: 'Сохранить и начать' }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { level: 1, name: `Привет, ${o.name ?? 'Олег'}` })).toBeVisible();
}

export const nav = (page: Page) => page.getByRole('navigation', { name: 'Основные разделы' });

export async function goTo(page: Page, label: string) {
  await nav(page).getByRole('link', { name: label }).click();
}

/** Число из текста с учётом неразрывных пробелов: «1 892» → 1892. */
export function num(text: string | null): number {
  return Number((text ?? '').replace(/[^\d,.-]/g, '').replace(',', '.'));
}

type FoodRecognitionReply = { items: unknown[]; note: string | null } | { status: number };

export async function unlockFoodRecognition(page: Page) {
  await page.getByRole('button', { name: 'Ввести код для распознавания еды' }).click();
  await page.getByLabel('Код доступа к распознаванию').fill('test-code');
  await page.getByRole('button', { name: 'Сохранить код' }).click();
}

export async function stubFoodRecognition(page: Page, replies: FoodRecognitionReply[]) {
  const calls: { prompt: string; imageType: string | null }[] = [];
  await page.route('**/__test/recognize-food', async (route) => {
    const req = route.request();
    expect(req.headers().authorization).toBe('Bearer test-code');
    const form = await new Response(new Uint8Array(req.postDataBuffer() ?? []), {
      headers: { 'Content-Type': req.headers()['content-type']! },
    }).formData();
    const image = form.get('image');
    calls.push({ prompt: String(form.get('prompt')), imageType: image instanceof Blob ? image.type : null });
    const reply = replies.shift();
    if (!reply) throw new Error('Нет подготовленного ответа сервиса');
    await route.fulfill('status' in reply ? { status: reply.status, json: { error: true } } : { json: reply });
  });
  return calls;
}
