/** Режим автономной сборки в один HTML-файл. */
export const IS_ARTIFACT = import.meta.env.MODE === 'artifact';

/** Логотип встроен в код, чтобы не зависеть от пути к файлу на хостинге. */
export const LOGO_URL =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" rx="112" fill="#0f1115"/><circle cx="256" cy="256" r="150" fill="none" stroke="#2a2f3a" stroke-width="36"/><circle cx="256" cy="256" r="150" fill="none" stroke="#4ade80" stroke-width="36" stroke-linecap="round" stroke-dasharray="660 943" transform="rotate(-90 256 256)"/><g fill="#f5f7fa"><rect x="176" y="236" width="160" height="40" rx="10"/><rect x="150" y="206" width="36" height="100" rx="10"/><rect x="326" y="206" width="36" height="100" rx="10"/></g></svg>',
  );
