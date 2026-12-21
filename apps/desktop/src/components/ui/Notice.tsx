import type { ReactNode } from 'react';
import { AlertTriangle, Info, X, XCircle } from 'lucide-react';
import { useI18n } from '../../i18n';
import { cn } from '../../utils';
import IconButton from './IconButton';

interface NoticeProps {
  tone: 'info' | 'warn' | 'bad';
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
  onDismiss?: () => void;
  className?: string;
}

const ICONS = { info: Info, warn: AlertTriangle, bad: XCircle };
const ICON_COLORS = {
  info: 'text-[var(--accent-text)]',
  warn: 'text-[var(--warn-text)]',
  bad: 'text-[var(--bad-text)]',
};

/** Says what is wrong, and offers the next step right there. */
export default function Notice({ tone, title, children, actions, onDismiss, className }: NoticeProps) {
  const { t } = useI18n();
  const Icon = ICONS[tone];

  return (
    <div role={tone === 'bad' ? 'alert' : 'status'} className={cn('notice', `notice-${tone}`, className)}>
      <Icon size={18} aria-hidden className={cn('mt-px shrink-0', ICON_COLORS[tone])} />
      <div className="min-w-0 flex-1">
        <p className="font-semibold text-[var(--text-1)]">{title}</p>
        {children && <div className="mt-0.5 text-[var(--text-2)]">{children}</div>}
        {actions && <div className="mt-2.5 flex flex-wrap gap-2">{actions}</div>}
      </div>
      {onDismiss && <IconButton icon={X} label={t.common.dismiss} onClick={onDismiss} className="-m-1" />}
    </div>
  );
}
