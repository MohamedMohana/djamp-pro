import type { InputHTMLAttributes } from 'react';
import { cn } from '../../utils';

interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value'> {
  id: string;
  value: string;
  onChange: (value: string) => void;
  /** Paths, domains, ports and module names: always left-to-right, never spell-checked. */
  code?: boolean;
  invalid?: boolean;
  /** Whether a hint with the ID `${id}-hint` describes the field. */
  hinted?: boolean;
}

export default function TextField({
  id,
  value,
  onChange,
  code = false,
  invalid = false,
  hinted = false,
  className,
  ...rest
}: TextFieldProps) {
  const describedBy = [invalid && `${id}-error`, hinted && `${id}-hint`].filter(Boolean).join(' ');

  return (
    <input
      type="text"
      autoComplete="off"
      {...(code ? { dir: 'ltr', autoCapitalize: 'off', autoCorrect: 'off', spellCheck: false } : {})}
      {...rest}
      id={id}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy || undefined}
      className={cn('field', className)}
    />
  );
}
