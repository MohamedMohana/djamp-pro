import type { ReactNode } from 'react';
import { AlertCircle } from 'lucide-react';
import { cn } from '../../utils';

interface FormRowProps {
  label: string;
  /** ID of the control. The hint gets `${id}-hint` and the error `${id}-error`. */
  id?: string;
  hint?: ReactNode;
  error?: string;
  /** For rows that hold text instead of a control. */
  plain?: boolean;
  className?: string;
  children: ReactNode;
}

/** A label next to its control, with the labels lined up in one column. */
export default function FormRow({ label, id, hint, error, plain, className, children }: FormRowProps) {
  const labelClass = cn(
    'text-end text-[13px] text-[var(--text-2)]',
    plain ? 'py-0' : 'pt-[0.4rem]',
  );

  return (
    <div className={cn('grid grid-cols-[9.5rem_minmax(0,1fr)] items-start gap-x-4', className)}>
      {id ? (
        <label htmlFor={id} className={labelClass}>
          {label}
        </label>
      ) : (
        <div className={labelClass}>{label}</div>
      )}
      <div className="min-w-0">
        {children}
        {error && (
          <p id={id && `${id}-error`} className="mt-1 flex items-start gap-1.5 text-[12px] text-[var(--bad-text)]">
            <AlertCircle size={13} aria-hidden className="mt-[3px] shrink-0" />
            {error}
          </p>
        )}
        {hint && (
          <div id={id && `${id}-hint`} className="mt-1 text-[12px] text-[var(--text-3)]">
            {hint}
          </div>
        )}
      </div>
    </div>
  );
}
