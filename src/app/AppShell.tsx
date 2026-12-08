import { Suspense, useEffect, useState } from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { Icon, type IconName } from '@/ui/icons';
import { Sheet } from '@/ui/components';
import { WeightSheet } from '@/modules/profile/sheets';
import { AddFoodSheet } from '@/modules/nutrition/AddFoodSheet';
import { RestTimerBar, RestTimerProvider } from '@/modules/training/RestTimer';
import { CheckinSheet, MeasurementsSheet } from '@/modules/progress/sheets';
import { profileService, trainingService } from './services';
import { LOGO_URL } from './env';
import { useCurrentDay, useProfileState } from './hooks';
import { useUserId } from './RequireUser';

const NAV: { to: string; label: string; icon: IconName }[] = [
  { to: '/', label: 'Сегодня', icon: 'today' },
  { to: '/nutrition', label: 'Питание', icon: 'food' },
  { to: '/training', label: 'Тренировки', icon: 'training' },
  { to: '/progress', label: 'Прогресс', icon: 'progress' },
  { to: '/profile', label: 'Профиль', icon: 'profile' },
];

type QuickAction = 'weight' | 'food' | 'workout' | 'checkin' | 'measure';

const QUICK_ADD: { label: string; icon: IconName; action: QuickAction }[] = [
  { label: 'Еда', icon: 'food', action: 'food' },
  { label: 'Тренировка', icon: 'training', action: 'workout' },
  { label: 'Вес', icon: 'scale', action: 'weight' },
  { label: 'Самочувствие', icon: 'heart', action: 'checkin' },
  { label: 'Замеры', icon: 'ruler', action: 'measure' },
];

export function AppShell() {
  const userId = useUserId();
  // Приложение могли оставить открытым на ночь: экраны и быстрые действия должны перейти на новый день.
  const day = useCurrentDay();
  const state = useProfileState(userId, day);
  useEffect(() => {
    void profileService.syncTimezone(userId);
  }, [userId, day]);
  const [quickOpen, setQuickOpen] = useState(false);
  const [action, setAction] = useState<QuickAction | null>(null);
  const navigate = useNavigate();

  return (
    <RestTimerProvider>
    <div className="shell">
      <nav className="nav" aria-label="Основные разделы">
        <div className="nav-brand">
          <img src={LOGO_URL} alt="" width={32} height={32} />
          <span>FitCore</span>
        </div>
        {NAV.map((item) => (
          <NavLink key={item.to} to={item.to} end={item.to === '/'} className="nav-item">
            <Icon name={item.icon} />
            <span>{item.label}</span>
          </NavLink>
        ))}
      </nav>

      <main className="content">
        <Suspense fallback={<p className="muted">Загрузка…</p>}>
          <Outlet key={day} />
        </Suspense>
      </main>
      <RestTimerBar />

      <button type="button" className="fab" aria-label="Быстрое добавление" onClick={() => setQuickOpen(true)}>
        <Icon name="plus" size={26} />
      </button>

      <Sheet open={quickOpen} onClose={() => setQuickOpen(false)} title="Добавить">
        <div className="quick-grid">
          {QUICK_ADD.map((a) => (
            <button
              key={a.action}
              type="button"
              className="quick-item"
              onClick={() => {
                setQuickOpen(false);
                if (a.action === 'workout') {
                  void trainingService.start(userId).then((s) => navigate(`/training/workout/${s.id}`));
                } else {
                  setAction(a.action);
                }
              }}
            >
              <Icon name={a.icon} size={26} />
              <span>{a.label}</span>
            </button>
          ))}
        </div>
      </Sheet>

      {state && <CheckinSheet open={action === 'checkin'} onClose={() => setAction(null)} userId={userId} date={state.today} />}
      {state && <MeasurementsSheet open={action === 'measure'} onClose={() => setAction(null)} userId={userId} today={state.today} />}
      {state && <AddFoodSheet open={action === 'food'} onClose={() => setAction(null)} userId={userId} date={state.today} />}
      {state && (
        <WeightSheet
          open={action === 'weight'}
          onClose={() => setAction(null)}
          userId={userId}
          lastKg={state.weight.latest?.value ?? null}
          today={state.today}
        />
      )}
    </div>
    </RestTimerProvider>
  );
}
