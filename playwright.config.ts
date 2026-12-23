import { defineConfig, devices } from '@playwright/test';

const PORT = 4174;

/**
 * Сценарные тесты в настоящем браузере.
 * Используется установленный в Windows Microsoft Edge — отдельные браузеры скачивать не нужно.
 * Тесты идут на production-сборке, чтобы проверять и service worker (офлайн).
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  // 8 браузеров одновременно на ноутбуке + фоновая аналитика: 5 секунд ожидания иногда мало
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    channel: 'msedge',
    locale: 'ru-RU',
    timezoneId: 'Europe/Moscow',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Edge'], channel: 'msedge' } },
    { name: 'mobile', use: { ...devices['Pixel 7'], channel: 'msedge' } },
  ],
  webServer: {
    command: `npm run build && npx vite preview --port ${PORT} --strictPort`,
    url: `http://127.0.0.1:${PORT}`,
    env: { VITE_FOOD_RECOGNITION_URL: '/__test/recognize-food' },
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
