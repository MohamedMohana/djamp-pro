import Switch from './Switch';

interface SwitchRowProps {
  id: string;
  title: string;
  hint: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}

/** A setting that is on or off, with a line that says what it does. */
export default function SwitchRow({ id, title, hint, checked, onChange }: SwitchRowProps) {
  return (
    <div className="flex items-center gap-4 px-5 py-3.5">
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="font-medium">
          {title}
        </label>
        <p id={`${id}-hint`} className="mt-0.5 text-[12px] text-[var(--text-2)]">
          {hint}
        </p>
      </div>
      <Switch id={id} checked={checked} onChange={onChange} describedBy={`${id}-hint`} />
    </div>
  );
}
