import { AUTO_FOCUS } from './forms';
import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Icon, type IconName } from './icons';

// ───────── Кнопка ─────────
type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export function Button({
  variant = 'primary',
  icon,
  children,
  className = '',
  ...rest
}: { variant?: ButtonVariant; icon?: IconName } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={`btn btn-${variant} ${className}`} {...rest}>
      {icon && <Icon name={icon} size={18} />}
      {children}
    </button>
  );
}

// ───────── Карточка ─────────
export function Card({
  title,
  action,
  children,
  className = '',
  testId,
}: {
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  testId?: string;
}) {
  return (
    <section className={`card ${className}`} data-testid={testId}>
      {(title || action) && (
        <header className="card-head">
          {title && <h2 className="card-title">{title}</h2>}
          {action}
        </header>
      )}
      {children}
    </section>
  );
}

// ───────── Заголовок страницы ─────────
export function PageHeader({ title, subtitle, right }: { title: string; subtitle?: ReactNode; right?: ReactNode }) {
  return (
    <header className="page-head">
      <div>
        {subtitle && <p className="page-sub">{subtitle}</p>}
        <h1 className="page-title">{title}</h1>
      </div>
      {right}
    </header>
  );
}

// ───────── Кольцо прогресса ─────────
export function ProgressRing({
  value,
  max,
  size = 140,
  stroke = 12,
  label,
  sublabel,
  color = 'var(--plate-progress)',
}: {
  value: number;
  max: number | null;
  size?: number;
  stroke?: number;
  label: ReactNode;
  sublabel?: ReactNode;
  color?: string;
}) {
  // Диск штанги: резиновый блин, по ободу — прогресс, в центре — значение.
  const rim = 5;
  const r = (size - stroke) / 2 - rim;
  const hub = r - stroke / 2 - 4;
  const c = 2 * Math.PI * r;
  const ratio = max && max > 0 ? Math.min(value / max, 1) : 0;
  const over = max !== null && max > 0 && value > max;
  return (
    <div
      className="ring"
      style={{ width: size, height: size }}
      role="progressbar"
      aria-valuenow={Math.round(value)}
      aria-valuemin={0}
      aria-valuemax={max ?? undefined}
    >
      <svg width={size} height={size}>
        <circle cx={size / 2} cy={size / 2} r={size / 2} fill="var(--plate)" />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--plate-track)" strokeWidth={stroke} />
        {/* при нуле дугу не рисуем: скруглённый край даёт лишнюю точку */}
        {ratio > 0 && <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={over ? 'var(--plate-over)' : color}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={`${c * ratio} ${c}`}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
          style={{ transition: 'stroke-dasharray .4s ease' }}
        />}
        <circle cx={size / 2} cy={size / 2} r={hub} fill="var(--surface)" />
      </svg>
      <div className="ring-center">
        <span className="ring-label">{label}</span>
        {sublabel && <span className="ring-sub">{sublabel}</span>}
      </div>
    </div>
  );
}

// ───────── Полоса макронутриента ─────────
export function MacroBar({ label, value, max, color }: { label: string; value: number; max: number | null; color: string }) {
  const ratio = max && max > 0 ? Math.min(value / max, 1) : 0;
  const extra = max && value > max ? Math.round(value - max) : 0;
  return (
    <div className="macro">
      <div className="macro-row">
        <span className="macro-label">{label}</span>
        <span className="macro-val">
          {Math.round(value)}
          <span className="muted"> / {max ? Math.round(max) : '—'} г</span>
          {extra > 0 && <span className="macro-over"> +{extra}</span>}
        </span>
      </div>
      <div className="bar">
        <div className="bar-fill" style={{ width: `${ratio * 100}%`, background: color }} />
      </div>
    </div>
  );
}

// ───────── Пустое состояние ─────────
export function EmptyState({ icon, title, text, children }: { icon: IconName; title: string; text: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon">
        <Icon name={icon} size={28} />
      </div>
      <h3>{title}</h3>
      <p className="muted">{text}</p>
      {children}
    </div>
  );
}

// ───────── Нижняя шторка (модальное окно) ─────────
export function Sheet({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  // onClose обычно создаётся заново при каждой отрисовке родителя. Раньше он был в зависимостях эффекта
  // с focus(): окно забирало фокус у поля при каждой перерисовке (на тренировке — раз в секунду).
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && closeRef.current();
    document.addEventListener('keydown', onKey);
    if (AUTO_FOCUS && !ref.current?.contains(document.activeElement)) ref.current?.focus();
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);
  if (!open) return null;
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        ref={ref}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="sheet-head">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Закрыть">
            <Icon name="close" />
          </button>
        </header>
        {children}
      </div>
    </div>
  );
}

// ───────── Переключатель вариантов ─────────
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          className={value === o.value ? 'active' : ''}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
