import { useCallback, useState, type ReactNode } from 'react';
import { AlertTriangle, ShieldQuestion } from 'lucide-react';
import { useI18n } from '../i18n';
import { ConfirmContext, type ConfirmFn, type ConfirmOptions } from '../confirm';
import { cn } from '../utils';
import Button from './ui/Button';
import Dialog from './ui/Dialog';

interface PendingConfirm {
  options: ConfirmOptions;
  resolve: (confirmed: boolean) => void;
}

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const [pending, setPending] = useState<PendingConfirm | null>(null);

  const confirm = useCallback<ConfirmFn>(
    (options) => new Promise<boolean>((resolve) => setPending({ options, resolve })),
    [],
  );

  const settle = (confirmed: boolean) => {
    pending?.resolve(confirmed);
    setPending(null);
  };

  const danger = pending?.options.tone === 'danger';
  const Icon = danger ? AlertTriangle : ShieldQuestion;

  return (
    <ConfirmContext.Provider value={confirm}>
      {children}
      {pending && (
        <Dialog
          question
          title={pending.options.title}
          icon={
            <span
              className={cn(
                'flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px]',
                danger
                  ? 'bg-[var(--bad-tint)] text-[var(--bad-text)]'
                  : 'bg-[var(--accent-tint)] text-[var(--accent-text)]',
              )}
            >
              <Icon size={19} aria-hidden />
            </span>
          }
          onClose={() => settle(false)}
          onSubmit={() => settle(true)}
          className="max-w-[27rem]"
          footer={
            <>
              <Button onClick={() => settle(false)}>{t.common.cancel}</Button>
              <Button type="submit" variant={danger ? 'danger' : 'primary'} data-autofocus>
                {pending.options.confirmLabel ?? pending.options.title}
              </Button>
            </>
          }
        >
          <p className="pt-1 leading-relaxed">{pending.options.message}</p>
        </Dialog>
      )}
    </ConfirmContext.Provider>
  );
}
