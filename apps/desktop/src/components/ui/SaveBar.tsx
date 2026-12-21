import { useI18n } from '../../i18n';
import Button from './Button';
import ErrorDetails from './ErrorDetails';

interface SaveBarProps {
  saveLabel: string;
  /** What saving does, or what is still missing. */
  note?: string;
  /** Some fields need to be corrected first. */
  invalid: boolean;
  /** Something else is under way. */
  locked?: boolean;
  saving: boolean;
  /** What went wrong the last time. */
  failure?: string | null;
  onSave: () => void;
  onRevert: () => void;
}

/** Appears below a page while it has unsaved changes. */
export default function SaveBar({
  saveLabel,
  note,
  invalid,
  locked = false,
  saving,
  failure = null,
  onSave,
  onRevert,
}: SaveBarProps) {
  const { t } = useI18n();
  const text = invalid ? t.form.fixFirst : note;

  return (
    <div className="save-bar shrink-0 border-t border-[var(--line)] bg-[var(--toolbar)] px-6 py-3">
      <div className="flex min-h-[2.25rem] items-center gap-3">
        <div role={failure !== null ? 'alert' : 'status'} className="min-w-0 flex-1">
          <p className="font-medium">{failure !== null ? t.form.saveFailed : t.form.unsaved}</p>
          {text && <p className="text-[12px] text-[var(--text-2)]">{text}</p>}
        </div>
        <Button onClick={onRevert} disabled={saving}>
          {t.common.revert}
        </Button>
        <Button variant="primary" onClick={onSave} disabled={invalid || (locked && !saving)} busy={saving}>
          {saveLabel}
        </Button>
      </div>
      {failure !== null && <ErrorDetails text={failure} open />}
    </div>
  );
}
