export function newId(): string {
  return crypto.randomUUID();
}

/**
 * Детерминированный UUID из строки (SHA-256 → формат UUID v5-подобный).
 * Один и тот же продукт получает один и тот же id на всех устройствах,
 * поэтому обновление базы не создаёт дублей, а ссылки из дневника не ломаются.
 */
export async function stableId(key: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))).slice(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50; // версия 5
  bytes[8] = (bytes[8]! & 0x3f) | 0x80; // вариант RFC 4122
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
