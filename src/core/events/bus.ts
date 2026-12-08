import Dexie, { type Transaction } from 'dexie';
import { nowIso, toLocalDate } from '../time/dates';
import type { DomainEvent, DomainEventMap, DomainEventType } from './types';

type Handler<T extends DomainEventType> = (event: DomainEvent<T>) => void | Promise<void>;
type AnyHandler = (event: DomainEvent) => void | Promise<void>;

export interface PublishResult {
  delivered: number;
  failed: number;
}

/**
 * Шина событий. Подписчики изолированы: ошибка одного не мешает остальным.
 */
export class EventBus {
  private handlers = new Map<DomainEventType, Set<AnyHandler>>();
  private wildcard = new Set<AnyHandler>();
  private onError: (err: unknown, event: DomainEvent) => void;
  private pending = new WeakMap<Transaction, DomainEvent[]>();

  constructor(onError?: (err: unknown, event: DomainEvent) => void) {
    this.onError = onError ?? ((err, event) => console.error(`[EventBus] ошибка подписчика ${event.type}`, err));
  }

  /** Подписка на событие. Возвращает функцию отписки. */
  on<T extends DomainEventType>(type: T, handler: Handler<T>): () => void {
    let set = this.handlers.get(type);
    if (!set) {
      set = new Set();
      this.handlers.set(type, set);
    }
    set.add(handler as AnyHandler);
    return () => set!.delete(handler as AnyHandler);
  }

  /** Подписка на все события (журнал, отладка). */
  onAny(handler: AnyHandler): () => void {
    this.wildcard.add(handler);
    return () => this.wildcard.delete(handler);
  }

  async publish<T extends DomainEventType>(
    type: T,
    payload: DomainEventMap[T],
    opts: { userId?: string | null; occurredAt?: string; localDate?: string } = {},
  ): Promise<PublishResult> {
    const occurredAt = opts.occurredAt ?? nowIso();
    const event: DomainEvent<T> = {
      type,
      payload,
      userId: opts.userId ?? null,
      occurredAt,
      localDate: opts.localDate ?? toLocalDate(occurredAt),
    };
    const queue = this.findQueue(Dexie.currentTransaction);
    if (queue) {
      queue.push(event as DomainEvent);
      return { delivered: 0, failed: 0 };
    }
    return this.deliver(event as DomainEvent);
  }

  private findQueue(transaction: Transaction | undefined): DomainEvent[] | undefined {
    for (let scope = transaction; scope; scope = scope.parent) {
      const queue = this.pending.get(scope);
      if (queue) return queue;
    }
    return undefined;
  }

  /** Вложенные операции используют очередь внешней транзакции. */
  defer(transaction: Transaction): (() => Promise<void>) | undefined {
    if (this.findQueue(transaction)) return undefined;
    const queue: DomainEvent[] = [];
    this.pending.set(transaction, queue);
    return async () => {
      if (!this.pending.delete(transaction)) return;
      for (const event of queue) await this.deliver(event);
    };
  }

  private async deliver(event: DomainEvent): Promise<PublishResult> {
    const targets = [...(this.handlers.get(event.type) ?? []), ...this.wildcard];
    const results = await Promise.allSettled(targets.map(async (h) => h(event)));
    let failed = 0;
    for (const r of results) {
      if (r.status === 'rejected') {
        failed++;
        this.onError(r.reason, event);
      }
    }
    return { delivered: results.length - failed, failed };
  }

  clear(): void {
    this.handlers.clear();
    this.wildcard.clear();
    this.pending = new WeakMap();
  }
}

/** Единая шина приложения. */
export const bus = new EventBus();
