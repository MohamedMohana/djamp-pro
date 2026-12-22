import { useEffect, useRef, useState } from 'react';
import {
  Database,
  FileStack,
  FolderOpen,
  ListChecks,
  Table2,
  Trash2,
  type LucideIcon,
} from 'lucide-react';
import { useI18n } from '../../i18n';
import { useOpeners } from '../../openers';
import { api } from '../../services/api';
import { useToast } from '../../toast';
import type { CommandResult } from '../../types';
import { cn, commandDetails, extractErrorMessage } from '../../utils';
import Spinner from '../Spinner';
import Button from '../ui/Button';
import Card from '../ui/Card';
import { LongCode } from '../ui/Code';
import CopyButton from '../ui/CopyButton';
import ErrorDetails from '../ui/ErrorDetails';
import FormRow from '../ui/FormRow';
import IconButton from '../ui/IconButton';
import Notice from '../ui/Notice';
import TextField from '../ui/TextField';
import type { ProjectTabProps } from './tabProps';

type TaskId = 'migrate' | 'collectstatic' | 'dbShell' | 'dbAdmin';

interface Task {
  id: TaskId;
  icon: LucideIcon;
  title: string;
  text: string;
}

interface GeneralTabProps extends ProjectTabProps {
  onDelete: () => void;
}

export default function GeneralTab({ project, condition, draft, errors, edit, onDelete }: GeneralTabProps) {
  const { t } = useI18n();
  const toast = useToast();
  const open = useOpeners();
  const [busyTask, setBusyTask] = useState<TaskId | null>(null);
  const [failure, setFailure] = useState<{ title: string; details: string } | null>(null);
  const onScreen = useRef(false);
  const framework = project.framework ?? 'django';
  const running = condition.status === 'running';

  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
    };
  }, []);

  /** Runs a command and keeps what it said when it fails, also after a tab change. */
  const command = async (request: () => Promise<CommandResult>, success: string, failed: string) => {
    setFailure(null);
    let details: string;
    try {
      const result = await request();
      if (result.success) {
        toast.success(success);
        return;
      }
      details = commandDetails(result);
    } catch (error) {
      details = extractErrorMessage(error, t.common.unknownError);
    }
    if (onScreen.current) {
      setFailure({ title: failed, details });
    } else {
      toast.error(failed, details);
    }
  };

  const tasks: Task[] = [
    {
      id: 'migrate',
      icon: ListChecks,
      title: t.general.migrate,
      text: framework === 'django' ? t.general.migrateDjango : t.general.migrateOther,
    },
    ...(framework === 'django'
      ? [
          {
            id: 'collectstatic',
            icon: FileStack,
            title: t.general.collectstatic,
            text: t.general.collectstaticText,
          } as const,
        ]
      : []),
    ...(project.database.type !== 'none'
      ? [{ id: 'dbShell', icon: Database, title: t.general.dbShell, text: t.general.dbShellText } as const]
      : []),
    ...(project.database.type === 'postgres'
      ? [{ id: 'dbAdmin', icon: Table2, title: t.general.dbAdmin, text: t.general.dbAdminText } as const]
      : []),
  ];

  const runTask = async (id: TaskId) => {
    setBusyTask(id);
    switch (id) {
      case 'migrate':
        await command(() => api.runMigrate(project.id), t.general.migrateDone, t.general.migrateFailed);
        break;
      case 'collectstatic':
        await command(
          () => api.runCollectstatic(project.id),
          t.general.collectstaticDone,
          t.general.collectstaticFailed,
        );
        break;
      case 'dbShell':
        await open.databaseShell(project);
        break;
      case 'dbAdmin':
        await open.databaseAdmin(project);
        break;
    }
    setBusyTask(null);
  };

  return (
    <div className="space-y-4">
      <Card className="space-y-4">
        <FormRow label={t.general.name} id="project-name" error={errors.name}>
          <TextField
            id="project-name"
            value={draft.name}
            onChange={(name) => edit({ name })}
            invalid={Boolean(errors.name)}
            dir="auto"
            className="max-w-[26rem]"
          />
        </FormRow>
        <FormRow label={t.general.folder} plain>
          <div className="-my-1 flex items-center gap-2">
            <LongCode text={project.path} className="min-w-0" />
            <span className="flex shrink-0">
              <CopyButton text={project.path} label={t.general.copyPath} />
              <IconButton icon={FolderOpen} label={t.general.openFolder} onClick={() => void open.folder(project)} />
            </span>
          </div>
        </FormRow>
        <FormRow label={t.general.framework} plain>
          <bdi>{t.common.frameworks[framework]}</bdi>
        </FormRow>
      </Card>

      <Card title={t.general.tasksTitle}>
        {!running && (
          <p className="-mt-2 mb-3 text-[12px] text-[var(--text-2)]">
            {condition.silent ? t.common.waitForAnswer : t.common.startFirst}
          </p>
        )}
        <div className="grid grid-cols-2 gap-2.5 xl:grid-cols-4">
          {tasks.map((task) => {
            const busy = busyTask === task.id;
            const inactive = !running || busyTask !== null;
            return (
              <button
                key={task.id}
                type="button"
                tabIndex={0}
                aria-disabled={inactive || undefined}
                aria-busy={busy || undefined}
                title={running ? undefined : t.toolbar.hints.startFirst}
                onClick={() => {
                  if (!inactive) {
                    void runTask(task.id);
                  }
                }}
                className={cn(
                  'task flex items-start gap-3 rounded-[10px] border border-[var(--line-strong)] p-3 text-start',
                  !inactive && 'hover:bg-[var(--fill)]',
                )}
              >
                <span className="mt-px text-[var(--accent-text)]">
                  {busy ? <Spinner size={18} /> : <task.icon size={18} strokeWidth={1.75} aria-hidden />}
                </span>
                <span className="min-w-0">
                  <span className="block font-medium">{task.title}</span>
                  <span className="mt-0.5 block text-[12px] text-[var(--text-2)]">{task.text}</span>
                </span>
              </button>
            );
          })}
        </div>
        {failure && (
          <Notice tone="bad" title={failure.title} onDismiss={() => setFailure(null)} className="mt-3">
            <ErrorDetails text={failure.details} open />
          </Notice>
        )}
      </Card>

      <section className="card flex items-center gap-4 p-5">
        <div className="min-w-0 flex-1">
          <h3 className="text-[13px] font-semibold">{t.general.deleteTitle}</h3>
          <p className="mt-0.5 text-[12px] text-[var(--text-2)]">{t.general.deleteText}</p>
        </div>
        <Button icon={Trash2} onClick={onDelete} className="text-[var(--bad-text)]">
          {t.general.deleteButton}
        </Button>
      </section>
    </div>
  );
}
