import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { useI18n } from '../../i18n';
import { cn, copyText } from '../../utils';
import IconButton from './IconButton';

interface CopyButtonProps {
  text: string;
  label?: string;
  /** For use on the console, which is dark in both themes. */
  onDark?: boolean;
}

export default function CopyButton({ text, label, onDark }: CopyButtonProps) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();

  useEffect(() => () => clearTimeout(timer.current), []);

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
      <IconButton
        icon={copied ? Check : Copy}
        label={copied ? t.common.copied : (label ?? t.common.copy)}
        onClick={() => void copy()}
        size={14}
        className={cn(onDark && 'bg-white/10 text-white/80 hover:bg-white/20 hover:text-white')}
      />
      <span role="status" className="sr-only">
        {copied ? t.common.copied : ''}
      </span>
    </span>
  );
}
