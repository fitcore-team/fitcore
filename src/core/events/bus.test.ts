import { describe, expect, it, vi } from 'vitest';
import { EventBus } from './bus';

describe('EventBus', () => {
  it('доставляет событие подписчику с датой и временем', async () => {
    const bus = new EventBus();
    const handler = vi.fn();
    bus.on('MealLogged', handler);
    await bus.publish('MealLogged', { mealId: 'm1' }, { userId: 'u1', occurredAt: '2026-11-07T10:00:00Z' });
    expect(handler).toHaveBeenCalledOnce();
    const event = handler.mock.calls[0]![0];
    expect(event.type).toBe('MealLogged');
    expect(event.payload).toEqual({ mealId: 'm1' });
    expect(event.userId).toBe('u1');
    expect(event.localDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('ошибка одного подписчика не мешает остальным', async () => {
    const onError = vi.fn();
    const bus = new EventBus(onError);
    const ok = vi.fn();
    bus.on('WorkoutCompleted', () => {
      throw new Error('сломался');
    });
    bus.on('WorkoutCompleted', async () => {
      throw new Error('и этот');
    });
    bus.on('WorkoutCompleted', ok);
    const res = await bus.publish('WorkoutCompleted', { sessionId: 's', totalVolumeKg: 1000, setsCount: 10 });
    expect(ok).toHaveBeenCalledOnce();
    expect(res).toEqual({ delivered: 1, failed: 2 });
    expect(onError).toHaveBeenCalledTimes(2);
  });

  it('отписка и подписка на все события', async () => {
    const bus = new EventBus();
    const specific = vi.fn();
    const any = vi.fn();
    const off = bus.on('MealLogged', specific);
    bus.onAny(any);
    off();
    await bus.publish('MealLogged', { mealId: 'm' });
    await bus.publish('CheckinLogged', { checkinId: 'c' });
    expect(specific).not.toHaveBeenCalled();
    expect(any).toHaveBeenCalledTimes(2);
  });

  it('событие без подписчиков не падает', async () => {
    const bus = new EventBus();
    await expect(bus.publish('PRAchieved', { recordId: 'r', exerciseId: 'e' })).resolves.toEqual({
      delivered: 0,
      failed: 0,
    });
  });
});
