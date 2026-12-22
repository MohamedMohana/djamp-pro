import type { MouseEvent } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '../../utils';

interface IconButtonProps {
  icon: LucideIcon;
  label: string;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  disabled?: boolean;
  size?: number;
  className?: string;
}

export default function IconButton({
  icon: Icon,
  label,
  onClick,
  disabled = false,
  size = 15,
  className,
}: IconButtonProps) {
  return (
    <button
      type="button"
      tabIndex={0}
      aria-label={label}
      title={label}
      aria-disabled={disabled || undefined}
      onClick={(event) => {
        if (!disabled) {
          onClick(event);
        }
      }}
      className={cn('icon-btn', className)}
    >
      <Icon size={size} aria-hidden />
    </button>
  );
}
