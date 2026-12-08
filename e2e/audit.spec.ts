import { expect, test, type Page } from '@playwright/test';
import { goTo, onboard } from './helpers';

const noOverflow = async (page: Page, where: string) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, `горизонтальная прокрутка: ${where}`).toBeLessThanOrEqual(1);
};

async function logBuckwheat(page: Page, meal = 'Обед') {
  await page.getByRole('button', { name: `Добавить: ${meal}` }).click();
  await page.getByLabel('Поиск продукта').fill('гречка варёная');
  await page.locator('button.food-option').first().click();
  await page.getByRole('button', { name: 'Добавить', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Добавить еду' }).getByRole('status')).toContainText('Добавлено');
  await page.getByRole('button', { name: 'Готово' }).click();
}

test.describe('Аудит', () => {
  test('приложение открыто через полночь: новая запись попадает в новый день', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-11-04T23:50:00+03:00') });
    await onboard(page);
    await goTo(page, 'Питание');
    await expect(page.getByTestId('diary-date')).toHaveText('Сегодня');
    await logBuckwheat(page);
    await expect(page.getByTestId('meal-lunch')).toContainText('Гречка');

    await page.clock.fastForward('15:00'); // 00:05 следующего дня, страницу никто не трогал
    await expect(page.getByTestId('diary-date')).toHaveText('Сегодня');
    await expect(page.getByTestId('meal-lunch')).not.toContainText('Гречка');
    await logBuckwheat(page);
    await expect(page.getByTestId('meal-lunch')).toContainText('Гречка');

    await page.getByRole('button', { name: 'Предыдущий день' }).click();
    await expect(page.getByTestId('diary-date')).toHaveText('Вчера');
    await expect(page.getByTestId('meal-lunch').getByText('Гречка')).toHaveCount(1);
  });

  test('очень длинное название без пробелов не ломает вёрстку', async ({ page }) => {
    const name = 'Оченьдлинноеназваниепродуктабезединогопробелачтобыпроверитьпереносстрок12345678';
    await onboard(page);
    await goTo(page, 'Питание');
    await page.getByRole('button', { name: 'Добавить: Обед' }).click();
    await page.getByLabel('Поиск продукта').fill(name);
    await page.getByRole('button', { name: `Создать «${name}»` }).click();
    const form = page.getByRole('dialog', { name: 'Новый продукт' });
    await form.getByLabel('Белки').fill('10');
    await form.getByLabel('Жиры').fill('5');
    await form.getByLabel('Углеводы').fill('20');
    await form.getByLabel('Ккал').fill('165');
    await form.getByRole('button', { name: 'Создать продукт' }).click();
    await noOverflow(page, 'шаг количества');
    await page.getByRole('button', { name: 'Добавить', exact: true }).click();
    await noOverflow(page, 'окно добавления');
    await page.getByRole('button', { name: 'Готово' }).click();
    await expect(page.getByTestId('meal-lunch')).toContainText(name);
    await noOverflow(page, 'дневник');
    await goTo(page, 'Сегодня');
    await noOverflow(page, 'главный экран');
  });

  test('двойное нажатие «Добавить» создаёт одну запись', async ({ page }) => {
    await onboard(page);
    await goTo(page, 'Питание');
    await page.getByRole('button', { name: 'Добавить: Обед' }).click();
    await page.getByLabel('Поиск продукта').fill('гречка варёная');
    await page.locator('button.food-option').first().click();
    await page.getByRole('button', { name: 'Добавить', exact: true }).dblclick();
    await expect(page.getByRole('dialog', { name: 'Добавить еду' }).getByRole('status')).toContainText('Добавлено');
    await page.getByRole('button', { name: 'Готово' }).click();
    await expect(page.getByTestId('meal-lunch').getByText('Гречка')).toHaveCount(1);
  });

  test('две вкладки: запись в одной сразу видна в другой', async ({ page, context }) => {
    await onboard(page);
    await goTo(page, 'Питание');
    const second = await context.newPage();
    await second.goto('/nutrition');
    await expect(second.getByTestId('diary-date')).toHaveText('Сегодня');
    await logBuckwheat(page);
    await expect(second.getByTestId('meal-lunch')).toContainText('Гречка');
  });

  test('без интернета: запись сохраняется и переживает перезагрузку', async ({ page, context }) => {
    await onboard(page);
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
    await context.setOffline(true);
    await page.goto('/nutrition');
    await logBuckwheat(page);
    await page.reload();
    await expect(page.getByTestId('meal-lunch')).toContainText('Гречка');
    await context.setOffline(false);
  });
});

test.describe('Другой часовой пояс', () => {
  test.use({ timezoneId: 'Asia/Vladivostok' });

  test('день определяется по часам пользователя, а не по UTC', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-11-04T15:30:00Z') }); // во Владивостоке уже 01:30 пятого ноября
    await onboard(page);
    await goTo(page, 'Сегодня');
    await expect(page.locator('body')).toContainText('5 ноября');
  });
});
