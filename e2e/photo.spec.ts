import { expect, test, type Page } from '@playwright/test';
import { goTo, onboard, stubFoodRecognition, unlockFoodRecognition } from './helpers';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

async function shoot(page: Page) {
  await page.getByRole('button', { name: 'Добавить: Обед' }).click();
  await unlockFoodRecognition(page);
  await expect(page.getByRole('button', { name: 'Еда по фото' })).toBeVisible();
  await page.getByLabel('Снимок еды').setInputFiles({ name: 'meal.png', mimeType: 'image/png', buffer: PNG });
  return page.getByRole('dialog', { name: 'Еда по фото' });
}

const buckwheat = { name: 'Гречка варёная', grams: 180, kcal100: 110, protein100: 4.2, fat100: 1.1, carbs100: 21.3 };
const chicken = { name: 'Куриная грудка', grams: 120, kcal100: 165, protein100: 31, fat100: 3.6, carbs100: 0 };
const nf = (s: string) => new RegExp(s.replace(/ /g, '\\s'));

test.describe('Еда по фото', () => {
  test('фото → блюда с КБЖУ → правка веса → запись в дневник', async ({ page }) => {
    const calls = await stubFoodRecognition(page, [{ items: [buckwheat, chicken], note: 'Масло на снимке не видно' }]);
    await onboard(page);
    await goTo(page, 'Питание');
    const sheet = await shoot(page);

    await expect(sheet.getByTestId('photo-total')).toContainText('396 ккал');
    await expect(sheet.getByTestId('photo-note')).toHaveText('Масло на снимке не видно');
    await expect(page.getByTestId('meal-lunch')).not.toContainText('Гречка варёная'); // без подтверждения ничего не записано

    await sheet.getByLabel('Вес: Куриная грудка').fill('200');
    await expect(sheet.getByTestId('photo-total')).toContainText('528 ккал');
    await expect(sheet.getByTestId('photo-total')).toContainText('Б 69,6');

    await sheet.getByRole('button', { name: 'Добавить в дневник' }).click();
    await expect(page.getByRole('dialog', { name: 'Добавить еду' }).getByRole('status')).toContainText('Добавлено: позиций: 2, 528 ккал → обед');
    await page.getByRole('button', { name: 'Готово' }).click();

    const lunch = page.getByTestId('meal-lunch');
    await expect(lunch).toContainText('Гречка варёная');
    await expect(lunch).toContainText('Куриная грудка');
    await expect(lunch).toContainText('528 ккал');

    expect(calls).toHaveLength(1);
    expect(calls[0]!.imageType).toBe('image/jpeg'); // снимок ужат и отправлен как JPEG
  });

  test('лишнее можно убрать; без строк добавить нечего', async ({ page }) => {
    await stubFoodRecognition(page, [{ items: [buckwheat, chicken], note: null }]);
    await onboard(page);
    await goTo(page, 'Питание');
    const sheet = await shoot(page);

    await sheet.getByRole('button', { name: 'Убрать: Куриная грудка' }).click();
    await expect(sheet.getByTestId('photo-total')).toContainText('198 ккал');
    await sheet.getByLabel('Вес: Гречка варёная').fill('0');
    await expect(sheet.getByRole('button', { name: 'Добавить в дневник' })).toBeDisabled();
    await sheet.getByRole('button', { name: 'Убрать: Гречка варёная' }).click();
    await expect(sheet.getByRole('button', { name: 'Добавить в дневник' })).toHaveCount(0);
  });

  test('уточнение уходит в повторное распознавание и заменяет результат', async ({ page }) => {
    const calls = await stubFoodRecognition(page, [{ items: [buckwheat], note: null }, { items: [{ ...chicken, name: 'Индейка', grams: 400 }], note: null }]);
    await onboard(page);
    await goTo(page, 'Питание');
    const sheet = await shoot(page);

    await expect(sheet.getByLabel('Вес: Гречка варёная')).toHaveValue('180');
    await sheet.getByLabel('Уточнение для распознавания').fill('индейка, порция 400 г');
    await sheet.getByRole('button', { name: 'Распознать заново' }).click();

    await expect(sheet.getByLabel('Вес: Индейка')).toHaveValue('400');
    await expect(sheet.getByLabel('Вес: Гречка варёная')).toHaveCount(0);
    expect(calls[1]!.prompt).toContain('индейка, порция 400 г');
  });

  test('на снимке нет еды — сообщение, в дневник ничего', async ({ page }) => {
    await stubFoodRecognition(page, [{ items: [], note: 'На снимке кошка' }]);
    await onboard(page);
    await goTo(page, 'Питание');
    const sheet = await shoot(page);
    await expect(sheet.getByRole('alert')).toHaveText('Еду на снимке найти не удалось.');
    await expect(sheet.getByRole('button', { name: 'Добавить в дневник' })).toHaveCount(0);
  });

  test('лимит распознавания объясняется, ручной поиск остаётся доступен', async ({ page }) => {
    await stubFoodRecognition(page, [{ status: 429 }]);
    await onboard(page);
    await goTo(page, 'Питание');
    const sheet = await shoot(page);
    await expect(sheet.getByRole('alert')).toContainText(nf('Лимит распознаваний исчерпан'));
    await sheet.getByRole('button', { name: 'Назад к поиску' }).click();
    await expect(page.getByLabel('Поиск продукта')).toBeVisible();
  });

  test('повреждённый файл — понятная ошибка, запрос не отправляется', async ({ page }) => {
    const calls = await stubFoodRecognition(page, []);
    await onboard(page);
    await goTo(page, 'Питание');
    await page.getByRole('button', { name: 'Добавить: Обед' }).click();
    await unlockFoodRecognition(page);
    await page.getByLabel('Снимок еды').setInputFiles({ name: 'bad.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('не картинка') });
    await expect(page.getByRole('alert')).toContainText('Не удалось открыть изображение');
    expect(calls).toHaveLength(0);
  });

  test('до ввода кода кнопки распознавания нет, поиск работает как раньше', async ({ page }) => {
    await onboard(page);
    await goTo(page, 'Питание');
    await page.getByRole('button', { name: 'Добавить: Обед' }).click();
    await expect(page.getByLabel('Поиск продукта')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Еда по фото' })).toHaveCount(0);
  });
});
