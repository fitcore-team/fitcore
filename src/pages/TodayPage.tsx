import { forecastGoal } from '@/modules/progress/forecast';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useDbQuery } from '@/app/useDbQuery';
import { Button, Card, PageHeader } from '@/ui/components';
import { checkinService, nutritionService, trainingService } from '@/app/services';
import { DaySummary } from './NutritionPage';
import { AddFoodSheet } from '@/modules/nutrition/AddFoodSheet';
import { StartWorkoutButton } from './TrainingPage';
import { ProgramTodayCard } from '@/modules/training/programs/ui';
import { InsightsCard } from '@/modules/analytics/InsightCard';
import { CheckinSheet } from '@/modules/progress/sheets';
import { formatNumber as fmt } from '@/core/calc/units';
import { Icon } from '@/ui/icons';
import { formatRuDate } from '@/core/time/dates';
import { useProfileState } from '@/app/hooks';
import { useUserId } from '@/app/RequireUser';
import { WeightSheet } from '@/modules/profile/sheets';

function GoalLine(p: { currentKg: number; targetKg: number | null; weeklyRateKg: number | null; today: string }) {
  const f = forecastGoal(p);
  if (!f || p.targetKg === null) return null;
  const target = `${fmt(p.targetKg, 1)} кг`;
  if (f.state === 'reached') return <p className="small" data-testid="goal-forecast">Цель {target} достигнута.</p>;
  const sameYear = f.date.slice(0, 4) === p.today.slice(0, 4);
  const when = new Date(`${f.date}T00:00:00Z`).toLocaleDateString('ru-RU', { timeZone: 'UTC', day: 'numeric', month: 'long', ...(sameYear ? {} : { year: 'numeric' }) });
  return (
    <p className="small" data-testid="goal-forecast">
      Цель {target} при таком темпе: к {when}
    </p>
  );
}

export function TodayPage() {
  const userId = useUserId();
  const state = useProfileState(userId);
  const [weightOpen, setWeightOpen] = useState(false);
  const [foodOpen, setFoodOpen] = useState(false);
  const day = useDbQuery(async () => (state ? nutritionService.getDay(userId, state.today) : undefined), [userId, state?.today]);
  if (!state) return <PageHeader title="Сегодня" />;

  const { today, weight, user } = state;
  const dateLabel = formatRuDate(today);
  const rate = weight.weeklyRateKg;

  return (
    <>
      <PageHeader title={`Привет, ${user.displayName}`} subtitle={dateLabel[0]!.toUpperCase() + dateLabel.slice(1)} />

      <div className="grid">
        {day && <DaySummary day={day} compact />}
        <div className="span-2 btn-row tight">
          <Button icon="plus" onClick={() => setFoodOpen(true)}>
            Добавить еду
          </Button>
          <Link to="/nutrition" className="btn btn-ghost">
            Дневник питания
          </Link>
        </div>

        <ProgramTodayCard compact />
        <CheckinCard userId={userId} date={today} />
        <TodayWorkoutCard userId={userId} date={today} />

        <Card
          title="Вес"
          testId="today-weight"
          action={
            <Button variant="secondary" onClick={() => setWeightOpen(true)}>
              Внести
            </Button>
          }
        >
          {weight.latest ? (
            <>
              <p className="big-line" data-testid="today-weight-value">
                {fmt(weight.latest.value, 1)} кг
              </p>
              <GoalLine currentKg={weight.trendKg ?? weight.latest.value} targetKg={state.activeGoal?.targetWeightKg ?? null} weeklyRateKg={rate} today={today} />
              <p className="muted small">
                {weight.entries.length > 1 && weight.trendKg !== null ? (
                  <>
                    Тренд {fmt(weight.trendKg, 1)} кг
                    {rate !== null && Math.abs(rate) >= 0.05 && (
                      <> · {rate < 0 ? '↓' : '↑'} {fmt(Math.abs(rate), 1)} кг/нед</>
                    )}
                  </>
                ) : (
                  'Взвешивайтесь регулярно — появится тренд'
                )}
              </p>
            </>
          ) : (
            <div className="row-muted">
              <Icon name="scale" />
              <span>Нет взвешиваний</span>
            </div>
          )}
        </Card>

        <InsightsCard userId={userId} />
      </div>

      <AddFoodSheet open={foodOpen} onClose={() => setFoodOpen(false)} userId={userId} date={today} />
      <WeightSheet open={weightOpen} onClose={() => setWeightOpen(false)} userId={userId} lastKg={weight.latest?.value ?? null} today={today} />
    </>
  );
}

function TodayWorkoutCard({ userId, date }: { userId: string; date: string }) {
  const info = useDbQuery(async () => {
    const sessions = await trainingService.sessionsOn(userId, date);
    const done = sessions.filter((s) => s.status === 'completed');
    let sets = 0;
    let volume = 0;
    for (const s of done) {
      const v = await trainingService.getWorkout(userId, s.id);
      sets += v.workingSets;
      volume += v.volumeKg;
    }
    return { active: sessions.some((s) => s.status === 'in_progress'), done: done.length, sets, volume, lastId: done.at(-1)?.id ?? null };
  }, [userId, date]);
  return (
    <Card title="Тренировка дня" testId="today-workout">
      {info?.done ? (
        <p className="big-line small-line" data-testid="today-workout-done">
          Выполнено: {info.sets} подх. · {fmt(info.volume)} кг
        </p>
      ) : (
        <p className="muted">{info?.active ? 'Тренировка идёт.' : 'Сегодня тренировки ещё не было.'}</p>
      )}
      <div className="btn-row">
        <StartWorkoutButton label={info?.done ? 'Ещё одна тренировка' : 'Начать тренировку'} />
        {info?.lastId && (
          <Link to={`/training/workout/${info.lastId}`} className="btn btn-ghost">
            Итоги
          </Link>
        )}
      </div>
    </Card>
  );
}

function CheckinCard({ userId, date }: { userId: string; date: string }) {
  const c = useDbQuery(() => checkinService.get(userId, date), [userId, date]);
  const [open, setOpen] = useState(false);
  if (c === undefined) return null;
  return (
    <Card title="Самочувствие" testId="today-checkin" action={<Button variant="secondary" onClick={() => setOpen(true)}>{c ? 'Изменить' : 'Отметить'}</Button>}>
      {c ? (
        <p className="checkin-line" data-testid="checkin-summary">
          {c.sleepHours !== null && <span>Сон {fmt(c.sleepHours, 1)} ч</span>}
          {c.energy !== null && <span>Энергия {c.energy}/5</span>}
          {c.stress !== null && <span>Стресс {c.stress}/5</span>}
          {c.soreness !== null && <span>Мышцы {c.soreness}/5</span>}
        </p>
      ) : (
        <p className="muted">Как спали и как себя чувствуете? Это займёт 10 секунд.</p>
      )}
      <CheckinSheet open={open} onClose={() => setOpen(false)} userId={userId} date={date} />
    </Card>
  );
}
