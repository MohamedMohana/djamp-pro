import type { ButtonHTMLAttributes, MouseEvent } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '../../utils';
import Spinner from '../Spinner';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'neutral' | 'primary' | 'danger' | 'quiet';
  size?: 'sm' | 'md';
  icon?: LucideIcon;
  /** Shows a spinner and ignores clicks. */
  busy?: boolean;
}

/**
 * Disabled and busy buttons use `aria-disabled`, so they keep the keyboard focus
 * and their tooltip can still say why they are unavailable.
 */
export default function Button({
  variant = 'neutral',
  size = 'md',
  icon: Icon,
  busy = false,
  disabled = false,
  className,
  onClick,
  children,
  ...rest
}: ButtonProps) {
  const inactive = disabled || busy;
  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (inactive) {
      event.preventDefault();
      return;
    }
    onClick?.(event);
  };

  return (
    <button
      type="button"
      // WebKit leaves buttons out of the Tab order, and unfocused after a
      // click, unless they have a tabindex of their own.
      tabIndex={0}
      {...rest}
      onClick={handleClick}
      aria-disabled={inactive || undefined}
      aria-busy={busy || undefined}
      className={cn('btn', `btn-${variant}`, size === 'sm' && 'btn-sm', className)}
    >
      {busy ? <Spinner size={14} /> : Icon && <Icon size={14} aria-hidden className="shrink-0" />}
      {children}
    </button>
  );
}
