import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { analyticsService } from '@/app/services';
import { useDbQuery } from '@/app/useDbQuery';
import { Button, Card, EmptyState } from '@/ui/components';
import type { InsightView } from './service';

const SEVERITY: Record<string, { label: string; icon: string }> = {
  warning: { label: 'Важно', icon: '!' },
  suggestion: { label: 'Совет', icon: '→' },
  info: { label: 'Наблюдение', icon: 'i' },
};
const CONFIDENCE: Record<string, string> = { high: 'высокая', medium: 'средняя', low: 'низкая' };
const REASONS = ['Неактуально', 'Не согласен', 'Уже знаю'];

/** Одна рекомендация: что заметили, почему (факты), насколько уверены, что сделать. */
export function InsightCard({ insight, userId }: { insight: InsightView; userId: string }) {
  const [why, setWhy] = useState(false);
  const [hiding, setHiding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const s = SEVERITY[insight.severity] ?? SEVERITY.info!;
  const action = insight.action as { type?: string; kcal?: number } | null;

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка');
      setBusy(false);
    }
  }

  return (
    <article className={`insight sev-${insight.severity}`} data-testid="insight" aria-label={insight.title}>
      <header className="insight-head">
        <span className="sev-pill">
          <span className="sev-icon" aria-hidden="true">
            {s.icon}
          </span>
          {s.label}
        </span>
        <h3 className="insight-title">{insight.title}</h3>
      </header>
      <p className="insight-text">{insight.message}</p>
      {why && (
        <div className="insight-why" data-testid="insight-why">
          <ul>
            {insight.facts.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
          <p className="muted small">Уверенность вывода: {CONFIDENCE[insight.confidence]}.</p>
        </div>
      )}
      {hiding ? (
        <div className="btn-row" role="group" aria-label="Почему скрыть">
          {REASONS.map((r) => (
            <Button key={r} variant="secondary" disabled={busy} onClick={() => run(() => analyticsService.dismiss(userId, insight.id, r))}>
              {r}
            </Button>
          ))}
          <Button variant="ghost" onClick={() => setHiding(false)}>
            Отмена
          </Button>
        </div>
      ) : (
        <div className="btn-row insight-actions">
          {action?.type === 'apply_adaptive_targets' && (
            <Button disabled={busy} onClick={() => run(() => analyticsService.accept(userId, insight.id))}>
              Применить норму {action.kcal?.toLocaleString('ru-RU')} ккал
            </Button>
          )}
          <Button variant="ghost" onClick={() => setWhy((v) => !v)} aria-expanded={why}>
            {why ? 'Свернуть' : 'Почему?'}
          </Button>
          {insight.link && (
            <Link to={insight.link} className="btn btn-ghost">
              Подробнее
            </Link>
          )}
          <Button variant="ghost" onClick={() => setHiding(true)}>
            Скрыть
          </Button>
        </div>
      )}
      {error && (
        <p className="msg msg-error" role="alert">
          {error}
        </p>
      )}
    </article>
  );
}

/** Список рекомендаций. При открытии запускает пересчёт и отмечает показанные как просмотренные. */
export function InsightsList({ userId, limit, emptyText }: { userId: string; limit?: number; emptyText?: string }) {
  const list = useDbQuery(() => analyticsService.active(userId), [userId]);
  const [ran, setRan] = useState(false);

  useEffect(() => {
    void analyticsService
      .runIfStale(userId)
      .catch((e) => console.error('[analytics]', e))
      .finally(() => setRan(true));
  }, [userId]);

  const shown = list ? (limit ? list.slice(0, limit) : list) : [];
  useEffect(() => {
    const fresh = shown.filter((i) => i.status === 'new').map((i) => i.id);
    if (fresh.length) void analyticsService.markSeen(userId, fresh);
  }, [shown.map((i) => i.id).join(','), userId]);

  if (!list) return <p className="muted small">Анализируем…</p>;
  if (!shown.length) {
    return (
      <EmptyState
        icon="spark"
        title={ran ? 'Всё в порядке' : 'Анализируем…'}
        text={emptyText ?? 'Новых рекомендаций нет. Они появятся, когда в данных питания, тренировок, веса или самочувствия будет что-то важное.'}
      />
    );
  }
  return (
    <div className="insights" data-testid="insights">
      {shown.map((i) => (
        <InsightCard key={i.id} insight={i} userId={userId} />
      ))}
      {limit && list.length > limit && <p className="muted small">Ещё рекомендаций: {list.length - limit}.</p>}
    </div>
  );
}

export function InsightsCard({ userId }: { userId: string }) {
  return (
    <Card title="Рекомендации" className="span-2" testId="today-insights">
      <InsightsList userId={userId} limit={3} />
    </Card>
  );
}
