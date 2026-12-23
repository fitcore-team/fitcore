import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { goTo, nav, onboard } from './helpers';

const NAV = [
  { label: 'Питание', path: '/nutrition', heading: 'Питание' },
  { label: 'Тренировки', path: '/training', heading: 'Тренировки' },
  { label: 'Прогресс', path: '/progress', heading: 'Прогресс' },
  { label: 'Профиль', path: '/profile', heading: 'Профиль' },
  { label: 'Сегодня', path: '/', heading: 'Привет, Олег' },
];

test.describe('Каркас приложения', () => {
  test('онбординг и главный экран без ошибок в консоли', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await onboard(page);
    await expect(page.getByTestId('day-summary')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('все 5 вкладок переключаются', async ({ page }) => {
    await onboard(page);
    for (const item of NAV) {
      await goTo(page, item.label);
      await expect(page).toHaveURL(new RegExp(`${item.path === '/' ? '/$' : item.path}`));
      await expect(page.getByRole('heading', { level: 1, name: item.heading })).toBeVisible();
    }
  });

  test('неизвестный адрес ведёт на главный экран', async ({ page }) => {
    await onboard(page);
    await page.goto('/no-such-page');
    await expect(page).toHaveURL(/\/$/);
  });

  test('кнопка «+» открывает меню и закрывается по Escape', async ({ page }) => {
    await onboard(page);
    await page.getByRole('button', { name: 'Быстрое добавление' }).click();
    const dialog = page.getByRole('dialog', { name: 'Добавить' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button')).toHaveCount(6); // 5 действий + «Закрыть»
    await expect(dialog.getByRole('button', { name: /Вес/ })).toBeEnabled();
    await expect(dialog.getByRole('button', { name: /Еда/ })).toBeEnabled();
    await expect(dialog.getByRole('button', { name: /Тренировка/ })).toBeEnabled();
    for (const name of [/Самочувствие/, /Замеры/]) await expect(dialog.getByRole('button', { name })).toBeEnabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });

  test('нет горизонтальной прокрутки', async ({ page }) => {
    await page.goto('/onboarding');
    let overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, 'onboarding').toBeLessThanOrEqual(0);
    await onboard(page);
    for (const path of ['/', '/profile', '/training']) {
      await page.goto(path);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, path).toBeLessThanOrEqual(0);
    }
  });

  test('тема сохраняется после перезагрузки', async ({ page }) => {
    await onboard(page);
    await page.goto('/profile');
    await page.getByRole('radio', { name: 'Тёмная' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.getByRole('radio', { name: 'Тёмная' })).toHaveAttribute('aria-checked', 'true');
    await page.getByRole('radio', { name: 'Как в системе' }).click();
    await expect(page.locator('html')).not.toHaveAttribute('data-theme', /.*/);
  });
});

test.describe('База данных: экспорт, очистка, восстановление', () => {
  test('экспорт → удалить всё → восстановить из копии на экране приветствия', async ({ page }) => {
    await onboard(page, { name: 'Копия' });
    await page.goto('/profile');
    await expect.poll(async () => Number(await page.getByTestId('total-records').textContent())).toBeGreaterThan(5);

    const total = await page.getByTestId('total-records').textContent();

    // экспорт
    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Экспорт в JSON' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^fitcore-backup-\d{4}-\d{2}-\d{2}\.json$/);
    const file = await readFile((await download.path())!, 'utf-8');
    const backup = JSON.parse(file);
    expect(backup.format).toBe('fitcore-backup');
    expect(backup.tables.users[0].displayName).toBe('Копия');
    expect(backup.tables.nutritionTargets).toHaveLength(1);

    // Неполная копия не должна заменять текущий профиль.
    await page.getByTestId('import-input').setInputFiles({
      name: 'incomplete.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ ...backup, tables: { users: backup.tables.users } })),
    });
    await page.getByRole('button', { name: 'Заменить все данные' }).click();
    const error = page.getByTestId('data-card').getByRole('status').filter({ hasText: 'Текущие данные не изменены' });
    await expect(error).toBeVisible();
    await page.getByText('Таблицы базы данных').click();
    const count = (label: string) => page.getByTestId('data-card').locator('tr')
      .filter({ has: page.locator('td', { hasText: new RegExp('^' + label + '$') }) }).locator('td.num');
    await expect(count('Пользователи')).toHaveText('1');
    await expect(count('Версии профиля')).toHaveText('1');
    await expect(count('Нормы КБЖУ')).toHaveText('1');

    // удалить всё (двухшаговое подтверждение)
    await page.getByText('Опасная зона').click();
    await page.getByRole('button', { name: 'Удалить все данные' }).click();
    await page.getByRole('button', { name: 'Да, удалить всё' }).click();
    await expect(page).toHaveURL(/\/onboarding$/);

    // восстановить
    await page.getByTestId('import-input').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(file) });
    await page.getByRole('button', { name: 'Заменить все данные' }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Привет, Копия' })).toBeVisible();

    // данные переживают перезагрузку
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Привет, Копия' })).toBeVisible();
    await page.goto('/profile');
    // основные таблицы восстановлены один в один; производные (сводки, рекомендации)
    // аналитика пересчитывает в фоне, поэтому общее число записей может быть чуть больше
    await expect.poll(async () => Number(await page.getByTestId('total-records').textContent())).toBeGreaterThanOrEqual(Number(total));
    await page.getByText('Таблицы базы данных').click();
    await expect(count('Пользователи')).toHaveText('1');
    await expect(count('Нормы КБЖУ')).toHaveText('1');
    await expect(count('Версии профиля')).toHaveText('1');
    await expect(count('Упражнения')).toHaveText('151');
  });

  test('битый файл — понятная ошибка, приложение остаётся на приветствии', async ({ page }) => {
    await page.goto('/onboarding');
    await page.getByTestId('import-input').setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('это не json') });
    await expect(page.getByRole('status')).toContainText('не JSON');

    await page.getByTestId('import-input').setInputFiles({
      name: 'other.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ hello: 'world' })),
    });
    await page.getByRole('button', { name: 'Заменить все данные' }).click();
    await expect(page.getByRole('status')).toContainText('Неизвестный формат');
    await expect(page).toHaveURL(/\/onboarding$/);
  });

  test('отмена импорта ничего не меняет', async ({ page }) => {
    await page.goto('/onboarding');
    await page.getByTestId('import-input').setInputFiles({
      name: 'x.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ format: 'fitcore-backup', schemaVersion: 1, tables: {} })),
    });
    await page.getByRole('button', { name: 'Отмена' }).click();
    await expect(page.getByRole('button', { name: 'Заменить все данные' })).toBeHidden();
    await expect(page).toHaveURL(/\/onboarding$/);
  });
});

test.describe('PWA', () => {
  test('манифест доступен', async ({ request }) => {
    const res = await request.get('/manifest.webmanifest');
    expect(res.ok()).toBe(true);
    const manifest = await res.json();
    expect(manifest.short_name).toBe('FitCore');
    expect(manifest.display).toBe('standalone');
  });

  test('приложение открывается без интернета', async ({ page, context }) => {
    await onboard(page);
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) {
        await new Promise((r) => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
      }
    });
    await context.setOffline(true);
    await page.reload();
    await expect(page.getByRole('heading', { level: 1, name: 'Привет, Олег' })).toBeVisible();
    await nav(page).getByRole('link', { name: 'Профиль' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Профиль' })).toBeVisible();
    await context.setOffline(false);
  });
});
