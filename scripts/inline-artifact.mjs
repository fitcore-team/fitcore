/**
 * Собирает приложение в один HTML-файл для запуска без сервера.
 * Площадка сама оборачивает файл в <html>/<head>/<body>, поэтому здесь только содержимое:
 * заголовок, стили, корневой элемент и скрипт.
 *
 * Запуск: npm run build:artifact  →  dist-artifact/fitcore.html
 */
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const dir = 'dist-artifact';
const assets = readdirSync(join(dir, 'assets'));
const js = assets.filter((f) => f.endsWith('.js'));
const css = assets.filter((f) => f.endsWith('.css'));
if (js.length !== 1) throw new Error(`Ожидался один JS-файл, найдено: ${js.join(', ')}`);

const script = readFileSync(join(dir, 'assets', js[0]), 'utf8')
  // строка «</script» внутри кода закрыла бы тег раньше времени
  .replace(/<\/script/gi, '<\\/script');
const styles = css.map((f) => readFileSync(join(dir, 'assets', f), 'utf8')).join('\n');

const html = `<title>FitCore</title>
<meta name="description" content="Питание, тренировки, прогресс и аналитика в одном приложении">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Golos+Text:wght@400;500;600;700&family=Unbounded:wght@500;600&display=swap">
<style>
${styles}
</style>
<div id="root"><div style="min-height:60vh;display:grid;place-items:center;font-family:system-ui,sans-serif;color:#8b93a3">Загрузка…</div></div>
<script type="module">
${script}
</script>
`;

writeFileSync(join(dir, 'fitcore.html'), html);
console.log(`dist-artifact/fitcore.html — ${(html.length / 1024).toFixed(0)} КБ`);
