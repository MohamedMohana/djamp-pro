import { useState } from 'react';
import { useI18n } from '../../i18n';
import SaveBar from '../ui/SaveBar';

interface ProjectSaveBarProps {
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

export default function ProjectSaveBar({ projectName, restarts, note, onSave, ...bar }: ProjectSaveBarProps) {
  const { t } = useI18n();
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const save = async () => {
    setSaving(true);
    setFailure(await onSave(restarts));
    setSaving(false);
  };

  return (
    <SaveBar
      {...bar}
      saveLabel={restarts ? t.form.saveAndRestart : t.form.save}
      note={note ?? (restarts ? t.form.restartNote(projectName) : undefined)}
      saving={saving}
      failure={failure}
      onSave={() => void save()}
    />
  );
}
