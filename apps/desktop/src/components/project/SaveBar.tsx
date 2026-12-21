import { useState } from 'react';
import { useI18n } from '../../i18n';
import Button from '../ui/Button';
import ErrorDetails from '../ui/ErrorDetails';

interface SaveBarProps {
  projectName: string;
  /** The project runs and has to restart to use the changes. */
  restarts: boolean;
  invalid: boolean;
  /** Another action is under way for this project. */
  locked: boolean;
  note?: string;
  /** Resolves with what went wrong, or null. */
  onSave: (restart: boolean) => Promise<string | null>;
  onRevert: () => void;
}

export default function SaveBar({ projectName, restarts, invalid, locked, note, onSave, onRevert }: SaveBarProps) {
  const { t } = useI18n();
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const save = async () => {
    setSaving(true);
    setFailure(await onSave(restarts));
    setSaving(false);
  };

  return (
    <div className="shrink-0 border-t border-[var(--line)] bg-[var(--toolbar)] px-6 py-3">
      <div className="flex items-center gap-3">
        <div role={failure !== null ? 'alert' : 'status'} className="min-w-0 flex-1">
          <p className="font-medium">{failure !== null ? t.form.saveFailed : t.form.unsaved}</p>
          <p className="text-[12px] text-[var(--text-2)]">
            {invalid ? t.form.fixFirst : (note ?? (restarts ? t.form.restartNote(projectName) : ''))}
          </p>
        </div>
        <Button onClick={onRevert} disabled={saving}>
          {t.common.revert}
        </Button>
        <Button
          variant="primary"
          onClick={() => void save()}
          disabled={invalid || (locked && !saving)}
          busy={saving}
        >
          {restarts ? t.form.saveAndRestart : t.form.save}
        </Button>
      </div>
      {failure !== null && <ErrorDetails text={failure} open />}
    </div>
  );
}
