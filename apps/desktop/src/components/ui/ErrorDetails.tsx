import { ChevronRight } from 'lucide-react';
import { useI18n } from '../../i18n';
import CopyButton from './CopyButton';

/** The raw message behind a friendly one, closed until someone needs it. */
export default function ErrorDetails({ text, open = false }: { text: string; open?: boolean }) {
  const { t } = useI18n();
  if (!text) {
    return null;
  }

  return (
    <details open={open} className="group mt-2">
      <summary
        tabIndex={0}
        className="inline-flex cursor-pointer list-none items-center gap-1 rounded text-[12px] font-medium text-[var(--text-2)] hover:text-[var(--text-1)] [&::-webkit-details-marker]:hidden"
      >
        <ChevronRight
          size={13}
          aria-hidden
          className="transition-transform group-open:rotate-90 rtl:rotate-180 rtl:group-open:rotate-90"
        />
        {t.common.technicalDetails}
      </summary>
      <div className="relative mt-1.5">
        <pre dir="ltr" tabIndex={0} className="console max-h-44 pr-10">
          {text}
        </pre>
        {/* On the right in every language, like the end of the lines above. */}
        <div className="absolute right-2 top-2">
          <CopyButton text={text} onDark />
        </div>
      </div>
    </details>
  );
}
