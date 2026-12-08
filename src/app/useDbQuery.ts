import { useEffect, useState, useSyncExternalStore } from 'react';
import Dexie from 'dexie';

let version = 0;
const listeners = new Set<() => void>();
let subscribed = false;
let pending: ReturnType<typeof setTimeout> | null = null;
/** Изменения, пришедшие подряд в пределах этого окна, дают одно обновление экрана. */
const COALESCE_MS = 40;

function ensureSubscribed() {
  if (subscribed) return;
  subscribed = true;
  Dexie.on('storagemutated', () => {
    if (pending) return;
    pending = setTimeout(() => {
      pending = null;
      version++;
      for (const l of listeners) l();
    }, COALESCE_MS);
  });
}

function subscribe(cb: () => void) {
  ensureSubscribed();
  listeners.add(cb);
  return () => listeners.delete(cb);
}

const getVersion = () => version;

/** Счётчик обновлений после одной или нескольких записей, в том числе из другой вкладки. */
export function useDbVersion(): number {
  return useSyncExternalStore(subscribe, getVersion, getVersion);
}

/**
 * Выполняет запрос и перезапускает его при изменении данных или зависимостей.
 * ВАЖНО: запрос должен только читать. Запись внутри него вызывает перезапуск, тот — новую запись,
 * и экран зацикливается в «Загрузке». Подготовку данных делайте в useEffect.
 * undefined — пока первый результат не получен. Пока идёт перезапрос, показывается прошлый результат.
 */
export function useDbQuery<T>(querier: () => Promise<T>, deps: unknown[]): T | undefined {
  const v = useDbVersion();
  const [state, setState] = useState<{ value: T | undefined; key: string | null }>({ value: undefined, key: null });
  const depsKey = JSON.stringify(deps);

  useEffect(() => {
    let cancelled = false;
    querier().then(
      (value) => {
        if (!cancelled) setState({ value, key: depsKey });
      },
      (err) => console.error('[useDbQuery]', err),
    );
    return () => {
      cancelled = true;
    };
    // querier меняется на каждом рендере — зависимости передаёт вызывающий
  }, [depsKey, v]);

  // при смене зависимостей (другой день, другая тренировка) не показываем чужие данные
  return state.key === depsKey ? state.value : undefined;
}
