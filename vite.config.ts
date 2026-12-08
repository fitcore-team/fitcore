/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { fileURLToPath } from 'node:url';

const pagesBase = process.env.PAGES_BASE_PATH ?? '/fitcore/';

export default defineConfig(({ mode }) => ({
  // Явно IPv4: иначе на Windows сервер может слушать только ::1 и браузер не подключится.
  server: { host: '127.0.0.1' },
  preview: { host: '127.0.0.1' },
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  // Сборка для публикации ссылкой: относительные пути, без service worker, один JS-файл
  base: mode === 'artifact' ? './' : mode === 'pages' ? pagesBase : '/',
  build: mode === 'artifact' ? {
    outDir: 'dist-artifact',
    assetsInlineLimit: 100_000_000,
    cssCodeSplit: false,
    modulePreload: false,
    rolldownOptions: { output: { codeSplitting: false } },
  } : undefined,
  plugins: [
    react(),
    mode === 'artifact' ? null : VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg'],
      manifest: {
        name: 'FitCore — фитнес-система',
        short_name: 'FitCore',
        description: 'Питание, тренировки, прогресс и аналитика в одном приложении',
        lang: 'ru',
        start_url: mode === 'pages' ? pagesBase : '/',
        display: 'standalone',
        background_color: '#0f1115',
        theme_color: '#0f1115',
        icons: [
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
          { src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,woff2}'],
        navigateFallback: mode === 'pages' ? `${pagesBase}index.html` : '/index.html',
        // шрифты: после первого открытия работают и без интернета
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/fonts\.(googleapis|gstatic)\.com\/.*/,
            handler: 'StaleWhileRevalidate',
            options: { cacheName: 'fonts', expiration: { maxEntries: 20, maxAgeSeconds: 31_536_000 } },
          },
        ],
      },
    }),
  ],
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    setupFiles: ['./src/test/setup.ts'],
  },
}));
