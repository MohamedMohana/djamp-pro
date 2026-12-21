import { useState, type ComponentProps } from 'react';
import Button from './Button';

interface AsyncButtonProps extends Omit<ComponentProps<typeof Button>, 'onClick' | 'busy'> {
  action: () => Promise<void>;
}

/** A button that shows a spinner until its work is done. */
export default function AsyncButton({ action, ...rest }: AsyncButtonProps) {
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  };

  return <Button {...rest} busy={busy} onClick={() => void run()} />;
}
