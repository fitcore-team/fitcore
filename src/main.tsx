import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, HashRouter, MemoryRouter, Navigate, Route, Routes } from 'react-router-dom';
import { IS_ARTIFACT } from './app/env';
import { AppShell } from './app/AppShell';
import { RequireUser } from './app/RequireUser';
import { NutritionPage } from './pages/NutritionPage';
import { TodayPage } from './pages/TodayPage';
import { TrainingPage } from './pages/TrainingPage';
import { initTheme } from './ui/theme';
import { db, ready } from './app/services';

const ProgressPage = lazy(() => import('./pages/ProgressPage').then((m) => ({ default: m.ProgressPage })));
const WorkoutPage = lazy(() => import('./pages/WorkoutPage').then((m) => ({ default: m.WorkoutPage })));
const ExercisePage = lazy(() => import('./pages/ExercisePage').then((m) => ({ default: m.ExercisePage })));
const ProgramPage = lazy(() => import('./pages/ProgramPage').then((m) => ({ default: m.ProgramPage })));
const ProgramBuilderPage = lazy(() => import('./pages/ProgramBuilderPage').then((m) => ({ default: m.ProgramBuilderPage })));
const ProfilePage = lazy(() => import('./pages/ProfilePage').then((m) => ({ default: m.ProfilePage })));
const OnboardingPage = lazy(() => import('./pages/OnboardingPage').then((m) => ({ default: m.OnboardingPage })));

// В артефакте адрес страницы менять нельзя — переходы между разделами живут в памяти.
// GitHub Pages обслуживает вложенные маршруты через фрагмент URL.
const Router = IS_ARTIFACT ? MemoryRouter : import.meta.env.MODE === 'pages' ? HashRouter : BrowserRouter;
import './ui/styles.css';
import './ui/nutrition.css';
import './ui/training.css';
import './ui/programs.css';
import './ui/progress.css';
import './ui/analytics.css';

initTheme();

// Справочники (продукты, упражнения) загружаются при первом запуске до показа интерфейса:
// иначе первая запись пользователя ждала бы окончания загрузки.
const root = document.getElementById('root')!;

// Хранилище браузера может быть недоступно (приватный режим, запрет сайта) — сообщаем, а не висим на «Загрузке».
void db
  .open()
  .catch(() => {
    root.innerHTML =
      '<div style="max-width:420px;margin:15vh auto;padding:0 16px;font-family:system-ui,sans-serif;line-height:1.5"><h1 style="font-size:22px">Хранилище недоступно</h1><p>FitCore хранит данные в браузере, а он сейчас это запрещает. Откройте страницу в обычном (не приватном) окне или разрешите сайту хранить данные.</p></div>';
    throw new Error('storage unavailable');
  })
  .then(() => ready)
  .then(() => createRoot(root).render(
  <StrictMode>
    <Router>
      <Suspense fallback={null}>
      <Routes>
        <Route path="onboarding" element={<OnboardingPage />} />
        <Route
          element={
            <RequireUser>
              <AppShell />
            </RequireUser>
          }
        >
          <Route index element={<TodayPage />} />
          <Route path="nutrition" element={<NutritionPage />} />
          <Route path="training" element={<TrainingPage />} />
          <Route path="training/workout/:id" element={<WorkoutPage />} />
          <Route path="training/exercise/:id" element={<ExercisePage />} />
          <Route path="training/program/new" element={<ProgramBuilderPage />} />
          <Route path="training/program/:id" element={<ProgramPage />} />
          <Route path="training/program/:id/edit" element={<ProgramBuilderPage />} />
          <Route path="progress" element={<ProgressPage />} />
          <Route path="profile" element={<ProfilePage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
      </Suspense>
    </Router>
  </StrictMode>,
))
  .catch(() => undefined);
