import type { LucideIcon } from 'lucide-react';
import { moveWithArrows } from './roving';

interface Tab<T extends string> {
  id: T;
  label: string;
  icon?: LucideIcon;
}

interface TabsProps<T extends string> {
  label: string;
  tabs: readonly Tab<T>[];
  active: T;
  onSelect: (id: T) => void;
  /** Prefix that links each tab to its panel; see `TabPanel`. */
  idPrefix: string;
}

export default function Tabs<T extends string>({ label, tabs, active, onSelect, idPrefix }: TabsProps<T>) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className="tabs"
      onKeyDown={(event) =>
        moveWithArrows(
          event,
          tabs.map((tab) => tab.id),
          active,
          onSelect,
        )
      }
    >
      {tabs.map(({ id, label: text, icon: Icon }) => {
        const selected = id === active;
        return (
          <button
            key={id}
            type="button"
            role="tab"
            id={`${idPrefix}-tab-${id}`}
            aria-selected={selected}
            aria-controls={`${idPrefix}-panel`}
            tabIndex={selected ? 0 : -1}
            data-roving
            onClick={() => onSelect(id)}
            className="tab"
          >
            {Icon && <Icon size={14} aria-hidden className="shrink-0" />}
            {text}
          </button>
        );
      })}
    </div>
  );
}
