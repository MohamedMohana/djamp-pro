import { useState } from 'react';
import { Trash2 } from 'lucide-react';
import { useI18n } from '../i18n';
import { projectStore } from '../state';
import { useToast } from '../toast';
import type { Project } from '../types';
import { extractErrorMessage } from '../utils';
import Button from './ui/Button';
import Dialog from './ui/Dialog';
import ErrorDetails from './ui/ErrorDetails';
import Notice from './ui/Notice';
import TextField from './ui/TextField';

interface DeleteProjectDialogProps {
  project: Project;
  onClose: () => void;
}

/** Typing the name is the confirmation, so nobody deletes the wrong project. */
export default function DeleteProjectDialog({ project, onClose }: DeleteProjectDialogProps) {
  const { t } = useI18n();
  const toast = useToast();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const confirmed = typed.trim() === project.name.trim();

  const remove = async () => {
    if (!confirmed || busy) {
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      await projectStore.remove(project.id);
      toast.success(t.toasts.deleted(project.name));
      onClose();
    } catch (error) {
      setFailure(extractErrorMessage(error, t.common.unknownError));
      setBusy(false);
    }
  };

  return (
    <Dialog
      title={t.remove.title(project.name)}
      icon={
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-[var(--bad-tint)] text-[var(--bad-text)]">
          <Trash2 size={18} aria-hidden />
        </span>
      }
      busy={busy}
      onClose={onClose}
      onSubmit={() => void remove()}
      className="max-w-[29rem]"
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            {t.common.cancel}
          </Button>
          <Button type="submit" variant="danger" disabled={!confirmed} busy={busy}>
            {busy ? t.remove.submitting : t.remove.submit}
          </Button>
        </>
      }
    >
      <p className="pt-1">
        {t.remove.text} {project.status !== 'stopped' && t.remove.running}
      </p>
      <label htmlFor="delete-name" className="mb-1.5 mt-4 block text-[var(--text-1)]">
        {t.remove.typeName(project.name)}
      </label>
      <TextField id="delete-name" value={typed} onChange={setTyped} dir="auto" data-autofocus />
      {failure !== null && (
        <Notice tone="bad" title={t.remove.failed} className="mt-4">
          <ErrorDetails text={failure} open />
        </Notice>
      )}
    </Dialog>
  );
}
