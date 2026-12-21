import type { LucideIcon } from 'lucide-react';
import { moveWithArrows } from './roving';

interface Segment<T extends string> {
  value: T;
  label: string;
  icon?: LucideIcon;
  /** Language of the label, when it differs from the window's. */
  lang?: string;
}

interface SegmentedProps<T extends string> {
  label: string;
  options: readonly Segment<T>[];
  value: T;
  onChange: (value: T) => void;
}

/** One choice out of a few, shown side by side. */
export default function Segmented<T extends string>({ label, options, value, onChange }: SegmentedProps<T>) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="tabs"
      onKeyDown={(event) =>
        moveWithArrows(
          event,
          options.map((option) => option.value),
          value,
          onChange,
        )
      }
    >
      {options.map(({ value: option, label: text, icon: Icon, lang }) => (
        <button
          key={option}
          type="button"
          role="radio"
          lang={lang}
          aria-checked={option === value}
          tabIndex={option === value ? 0 : -1}
          data-roving
          onClick={() => onChange(option)}
          className="tab"
        >
          {Icon && <Icon size={14} aria-hidden className="shrink-0" />}
          {text}
        </button>
      ))}
    </div>
  );
}
