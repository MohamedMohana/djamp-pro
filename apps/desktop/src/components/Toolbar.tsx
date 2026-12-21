import {
  Code2,
  FolderOpen,
  Globe,
  Play,
  Plus,
  RotateCw,
  Settings,
  Square,
  TerminalSquare,
  type LucideIcon,
} from 'lucide-react';
import djampMark from '../assets/djamp-mark.svg';
import { useLasting } from '../hooks';
import { useI18n } from '../i18n';
import { useOpeners } from '../openers';
import { projectStore, type ProjectCondition } from '../state';
import type { Project } from '../types';
import { cn } from '../utils';
import Spinner from './Spinner';

interface ToolbarButtonProps {
  icon: LucideIcon;
  label: string;
  hint?: string;
  onClick: () => void;
  disabled?: boolean;
  pressed?: boolean;
}

function ToolbarButton({ icon: Icon, label, hint, onClick, disabled = false, pressed }: ToolbarButtonProps) {
  return (
    <button
      type="button"
      tabIndex={0}
      title={hint}
      aria-disabled={disabled || undefined}
      aria-pressed={pressed}
      onClick={() => {
        if (!disabled) {
          onClick();
        }
      }}
      className="toolbar-btn"
    >
      <Icon size={19} strokeWidth={1.75} aria-hidden />
      {label}
    </button>
  );
}

function PowerButton({ project, condition }: { project: Project | null; condition: ProjectCondition | null }) {
  const { t } = useI18n();
  // Offered only once a start takes a while: the second click of a double-click must not end it.
  const longStart = useLasting(condition?.canEndStart ?? false, 3_000);

  if (!project || !condition) {
    return (
      <button type="button" tabIndex={0} aria-disabled title={t.toolbar.hints.selectFirst} className="power power-off">
        <Play size={15} fill="currentColor" aria-hidden />
        {t.toolbar.start}
      </button>
    );
  }

  if (condition.busy && !longStart) {
    return (
      <button type="button" tabIndex={0} aria-disabled aria-busy className="power power-busy">
        <Spinner size={16} />
        {t.common.status[condition.status]}
      </button>
    );
  }

  const stops = condition.mainAction === 'stop';
  const Icon = stops ? Square : Play;
  return (
    <button
      type="button"
      tabIndex={0}
      aria-label={stops ? t.toolbar.stopName(project.name) : t.toolbar.startName(project.name)}
      title={stops ? t.toolbar.stopName(project.name) : t.toolbar.startName(project.name)}
      onClick={() => void (stops ? projectStore.stop(project.id) : projectStore.start(project.id))}
      className={cn('power', stops ? 'power-stop' : 'power-start')}
    >
      {longStart ? <Spinner size={15} /> : <Icon size={stops ? 13 : 15} fill="currentColor" aria-hidden />}
      {stops ? t.toolbar.stop : t.toolbar.start}
    </button>
  );
}

interface ToolbarProps {
  /** The project the buttons act on, or null while none is on screen. */
  project: Project | null;
  condition: ProjectCondition | null;
  canAdd: boolean;
  onAdd: () => void;
  settingsOpen: boolean;
  onToggleSettings: () => void;
}

export default function Toolbar({
  project,
  condition,
  canAdd,
  onAdd,
  settingsOpen,
  onToggleSettings,
}: ToolbarProps) {
  const { t } = useI18n();
  const open = useOpeners();
  const running = condition?.status === 'running';
  const stoppable = condition !== null && !condition.busy && condition.mainAction === 'stop';
  const { hints } = t.toolbar;
  const separator = <span aria-hidden className="mx-1.5 h-8 w-px shrink-0 bg-[var(--line-strong)]" />;

  return (
    <header className="flex h-[60px] shrink-0 items-center border-b border-[var(--line)] bg-[var(--toolbar)]">
      <div className="flex w-[264px] shrink-0 items-center gap-2.5 px-4">
        <img src={djampMark} alt="" className="h-8 w-8" />
        <span dir="ltr" className="text-[15px] font-semibold tracking-tight">
          DJAMP <span className="font-medium text-[var(--text-2)]">PRO</span>
        </span>
      </div>

      <div role="group" aria-label={t.toolbar.label} className="flex min-w-0 flex-1 items-center gap-0.5 pe-4 ps-2">
        <ToolbarButton icon={Plus} label={t.toolbar.addProject} onClick={onAdd} disabled={!canAdd} />
        {separator}
        <ToolbarButton
          icon={Globe}
          label={t.toolbar.openSite}
          hint={!project ? hints.selectFirst : running ? hints.openSite : hints.startFirst}
          onClick={() => project && void open.site(project)}
          disabled={!project || !running}
        />
        <ToolbarButton
          icon={FolderOpen}
          label={t.toolbar.folder}
          hint={project ? hints.folder : hints.selectFirst}
          onClick={() => project && void open.folder(project)}
          disabled={!project}
        />
        <ToolbarButton
          icon={Code2}
          label={t.toolbar.editor}
          hint={project ? hints.editor : hints.selectFirst}
          onClick={() => project && void open.editor(project)}
          disabled={!project}
        />
        <ToolbarButton
          icon={TerminalSquare}
          label={t.toolbar.terminal}
          hint={project ? hints.terminal : hints.selectFirst}
          onClick={() => project && void open.terminal(project)}
          disabled={!project}
        />

        <div className="min-w-2 flex-1" />

        <ToolbarButton
          icon={Settings}
          label={t.toolbar.settings}
          onClick={onToggleSettings}
          pressed={settingsOpen}
        />
        {separator}
        <ToolbarButton
          icon={RotateCw}
          label={t.toolbar.restart}
          hint={!project ? hints.selectFirst : stoppable ? undefined : hints.startFirst}
          onClick={() => project && void projectStore.restart(project.id)}
          disabled={!stoppable}
        />
        <div className="ps-2">
          <PowerButton key={project?.id} project={project} condition={condition} />
        </div>
      </div>
    </header>
  );
}
