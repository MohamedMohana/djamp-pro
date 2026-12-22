import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { useI18n } from '../../i18n';
import { cn, copyText } from '../../utils';
import Button from './Button';
import IconButton from './IconButton';

interface CopyButtonProps {
  text: string;
  label?: string;
  /** Shows the label next to the icon. */
  labelled?: boolean;
  /** For use on the console, which is dark in both themes. */
  onDark?: boolean;
}

export default function CopyButton({ text, label, labelled, onDark }: CopyButtonProps) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => () => clearTimeout(timer.current), []);

  const icon = copied ? Check : Copy;
  const name = label ?? t.common.copy;

  const copy = async () => {
    if (await copyText(text)) {
      setCopied(true);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1_600);
    }
  };

  return (
    // Positioned, so that the hidden message stays here instead of making the page longer.
    <span className="relative inline-flex shrink-0">
      {labelled ? (
        <Button size="sm" icon={icon} onClick={() => void copy()}>
          {name}
        </Button>
      ) : (
        <IconButton
          icon={icon}
          label={copied ? t.common.copied : name}
          onClick={() => void copy()}
          size={14}
          className={cn(onDark && 'bg-white/10 text-white/80 hover:bg-white/20 hover:text-white')}
        />
      )}
      <span role="status" className="sr-only">
        {copied ? t.common.copied : ''}
      </span>
    </span>
  );
}
