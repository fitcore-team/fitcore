import { stubFoodRecognition, unlockFoodRecognition } from './helpers';
import { expect, test, type Page } from '@playwright/test';
import { goTo, onboard } from './helpers';

async function startBench(page: Page) {
  await goTo(page, 'Тренировки');
  await page.getByTestId('start-card').getByRole('button', { name: /Свободная тренировка|Начать тренировку|Прод/ }).click();
  await page.getByRole('button', { name: 'Добавить упражнение' }).click();
  const picker = page.getByRole('dialog', { name: 'Добавить упражнение' });
  await picker.getByLabel('Поиск упражнения').fill('жим штанги лёжа');
  await picker.locator('button.food-option').filter({ has: page.locator('.food-name', { hasText: /^Жим штанги лёжа$/ }) }).first().click();
  return page.getByTestId('exercise-block').filter({ hasText: 'Жим штанги лёжа' });
}

test.describe('Новые функции', () => {
  test('калькулятор блинов и разминка', async ({ page }) => {
    await onboard(page);
    const block = await startBench(page);
    await block.getByLabel('Подход 1: кг').fill('100');
    await block.getByLabel('Подход 1: повт.').press('Tab'); // значение сохраняется при уходе с поля
    await block.getByRole('button', { name: 'Блины и разминка: Жим штанги лёжа' }).click();
    const sheet = page.getByTestId('plate-calculator');
    await expect(sheet.getByLabel('Вес на штанге')).toHaveValue('100');
    await expect(sheet.getByTestId('plates-per-side')).toContainText('25 + 15');
    await expect(sheet.locator('.disc')).toHaveCount(2);
    await expect(sheet.getByTestId('warmup')).toContainText('60 кг × 5');
    await sheet.getByRole('radio', { name: '15 кг' }).click();
    await expect(sheet.getByTestId('plates-per-side')).toContainText('25 + 15 + 2,5');
    await sheet.getByLabel('Вес на штанге').fill('101');
    await expect(sheet.getByTestId('plates-short')).toBeVisible();
  });

  test('чем добрать белок: одним нажатием в дневник, совет обновляется', async ({ page }) => {
    await onboard(page);
    await goTo(page, 'Питание');
    const card = page.getByTestId('protein-ideas');
    await expect(card).toBeVisible();
    const first = card.getByRole('button', { name: /^В дневник:/ }).first();
    const label = (await first.getAttribute('aria-label'))!.replace('В дневник: ', '');
    await first.click();
    await expect(page.locator('body')).toContainText(label);
    await expect(page.getByTestId('kcal-left')).toBeVisible();
  });

  test('прогноз цели виден на главном экране, когда есть темп', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-10-01T10:00:00') });
    await onboard(page, { targetWeight: '76' });
    await goTo(page, 'Сегодня');
    for (const [day, kg] of [['2026-10-08', '81,8'], ['2026-10-15', '81,2'], ['2026-10-22', '80,6']] as const) {
      await page.clock.setSystemTime(new Date(`${day}T10:00:00`));
      await page.reload();
      await page.getByTestId('today-weight').getByRole('button', { name: 'Внести' }).click();
      const sheet = page.getByRole('dialog', { name: 'Вес' });
      await sheet.getByLabel('Вес', { exact: true }).fill(kg);
      await sheet.getByRole('button', { name: 'Сохранить' }).click();
      await expect(sheet).toBeHidden();
    }
    await expect(page.getByTestId('goal-forecast')).toContainText(/Цель 76 кг при таком темпе: к \d+ \S+/);
  });

  test('напоминание о копии исчезает после экспорта', async ({ page }) => {
    await page.clock.install({ time: new Date('2026-10-01T10:00:00') });
    await onboard(page);
    await page.clock.setSystemTime(new Date('2026-10-10T10:00:00'));
    await page.reload();
    await goTo(page, 'Прогресс');
    await expect(page.getByTestId('insight').filter({ hasText: 'Сделайте резервную копию' })).toBeVisible();
    await goTo(page, 'Профиль');
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Экспорт в JSON' }).click()]);
    expect(download.suggestedFilename()).toMatch(/fitcore-backup/);
    await page.clock.setSystemTime(new Date('2026-10-10T10:05:00')); // анализ запускается не чаще раза в минуту
    await page.reload();
    await goTo(page, 'Прогресс');
    await expect(page.getByTestId('all-insights')).not.toContainText('Сделайте резервную копию');
  });

  test('подходы по мышцам в разделе «Сила»', async ({ page }) => {
    await onboard(page);
    const block = await startBench(page);
    await block.getByLabel('Подход 1: кг').fill('60');
    await block.getByLabel('Подход 1: повт.').fill('8');
    await block.getByRole('button', { name: 'Подход 1: выполнен' }).click();
    await expect(block.getByRole('button', { name: 'Подход 1: выполнен' })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Завершить тренировку' }).click();
    await page.getByRole('dialog', { name: 'Завершить тренировку' }).getByRole('button', { name: 'Завершить', exact: true }).click();
    await expect(page.getByTestId('workout-summary')).toBeVisible();
    await goTo(page, 'Прогресс');
    await page.getByRole('radio', { name: 'Сила' }).click();
    await expect(page.getByTestId('muscle-volume').locator('li').filter({ hasText: 'Грудь' })).toContainText('1');
  });

  test('еда словами отправляется в сервис без изображения', async ({ page }) => {
    const calls = await stubFoodRecognition(page, [{
      items: [{ name: 'Яйцо варёное', grams: 110, kcal100: 155, protein100: 12.6, fat100: 10.6, carbs100: 1.1 }],
      note: null,
    }]);
    await onboard(page);
    await goTo(page, 'Питание');
    await page.getByRole('button', { name: 'Добавить: Завтрак' }).click();
    await unlockFoodRecognition(page);
    await page.getByRole('button', { name: 'Описать словами' }).click();
    await page.getByLabel('Что вы съели').fill('два яйца');
    await page.getByRole('button', { name: 'Посчитать' }).click();
    const sheet = page.getByRole('dialog', { name: 'Еда словами' });
    await expect(sheet.getByLabel('Вес: Яйцо варёное')).toHaveValue('110');
    await sheet.getByRole('button', { name: 'Добавить в дневник' }).click();
    await page.getByRole('button', { name: 'Готово' }).click();
    await expect(page.getByTestId('meal-breakfast')).toContainText('Яйцо варёное');
    expect(calls[0]!.imageType).toBeNull();
    expect(calls[0]!.prompt).toContain('два яйца');
  });

  test('история тренировок показывается порциями', async ({ page }) => {
    await onboard(page);
    await goTo(page, 'Тренировки');
    await expect(page.getByTestId('history')).toContainText('Завершённые тренировки появятся здесь');
    await expect(page.getByRole('button', { name: 'Показать ещё' })).toHaveCount(0);
  });
});
