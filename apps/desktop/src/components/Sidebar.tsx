import { useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import {
  Database,
  Languages,
  Minus,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Square,
  Waypoints,
  Wrench,
  type LucideIcon,
} from 'lucide-react';
import { useI18n } from '../i18n';
import type { SettingsTab } from '../navigation';
import {
  conditionOf,
  projectStore,
  useLocalServices,
  useProjects,
  useServices,
  type ProjectCondition,
} from '../state';
import { summaryOf } from '../state/localServices';
import { helperState, proxyState, rootCaState } from '../state/status';
import type { Project, ProjectStatus } from '../types';
import { cn } from '../utils';
import ProjectAvatar from './ProjectAvatar';
import Spinner from './Spinner';
import IconButton from './ui/IconButton';
import type { Tone } from './ui/Pill';

const DOTS: Record<ProjectStatus, string> = {
  running: 'dot-running',
  stopped: 'dot-stopped',
  starting: 'dot-busy',
  stopping: 'dot-busy',
  error: 'dot-error',
};

interface ProjectRowProps {
  project: Project;
  condition: ProjectCondition;
  selected: boolean;
  /** The row that Tab reaches; the arrow keys reach the others. */
  focusable: boolean;
  edited: boolean;
  onSelect: () => void;
}

function ProjectRow({ project, condition, selected, focusable, edited, onSelect }: ProjectRowProps) {
  const { t } = useI18n();
  const { status, busy } = condition;
  const stops = condition.mainAction === 'stop';
  const PowerIcon = stops ? Square : Play;
  const powerLabel = stops ? t.toolbar.stopName(project.name) : t.toolbar.startName(project.name);

  return (
    <li className={cn('source-row flex items-center pe-1.5', selected && 'source-row-selected')}>
      <button
        type="button"
        data-project={project.id}
        tabIndex={focusable ? 0 : -1}
        aria-current={selected || undefined}
        title={`${project.name}\n${project.domain}`}
        onClick={onSelect}
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-[7px] text-start"
      >
        <span className="relative">
          <ProjectAvatar name={project.name} />
          <span
            className={cn(
              'dot absolute -bottom-1 -end-1 h-[13px] w-[13px] border-2 border-[var(--sidebar)]',
              DOTS[status],
            )}
          />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <bdi className="truncate font-medium">{project.name}</bdi>
            {edited && (
              <span
                role="img"
                aria-label={t.sidebar.unsaved}
                title={t.sidebar.unsaved}
                className="dot h-[7px] w-[7px] bg-[var(--accent-text)]"
              />
            )}
          </span>
          <span
            className={cn(
              // Positioned, so that it also clips the hidden status word.
              'relative block truncate text-[12px]',
              status === 'error' ? 'text-[var(--bad-text)]' : 'text-[var(--text-2)]',
            )}
          >
            {status === 'running' || status === 'stopped' ? (
              <>
                <bdi dir="ltr">{project.domain}</bdi>
                <span className="sr-only">{t.common.status[status]}</span>
              </>
            ) : (
              t.common.status[status]
            )}
          </span>
        </span>
      </button>
      {busy ? (
        <span className="flex h-[26px] w-[26px] items-center justify-center text-[var(--text-2)]">
          <Spinner size={14} />
        </span>
      ) : (
        <button
          type="button"
          tabIndex={focusable ? 0 : -1}
          aria-label={powerLabel}
          title={powerLabel}
          onClick={() => void (stops ? projectStore.stop(project.id) : projectStore.start(project.id))}
          className={cn('icon-btn', stops ? 'hover:text-[var(--bad-text)]' : 'hover:text-[var(--ok-text)]')}
        >
          <PowerIcon size={stops ? 11 : 13} fill="currentColor" aria-hidden />
        </button>
      )}
    </li>
  );
}

interface ServiceRowProps {
  icon: LucideIcon;
  label: string;
  state: string;
  tone: Tone;
  selected: boolean;
  onClick: () => void;
}

const TONES: Record<Tone, string> = {
  neutral: 'text-[var(--text-2)]',
  ok: 'text-[var(--ok-text)]',
  warn: 'text-[var(--warn-text)]',
  bad: 'text-[var(--bad-text)]',
};

function ServiceRow({ icon: Icon, label, state, tone, selected, onClick }: ServiceRowProps) {
  return (
    <button
      type="button"
      tabIndex={0}
      aria-current={selected || undefined}
      onClick={onClick}
      className={cn(
        'source-row flex w-full items-center gap-2.5 px-2.5 py-1.5 text-start',
        selected && 'source-row-selected',
      )}
    >
      <Icon size={16} strokeWidth={1.75} aria-hidden className="shrink-0 text-[var(--text-2)]" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span className={cn('shrink-0 text-[12px] font-medium', TONES[tone])}>{state}</span>
    </button>
  );
}

interface SidebarProps {
  searchRef: RefObject<HTMLInputElement>;
  selectedId: string | null;
  editedIds: ReadonlySet<string>;
  settingsTab: SettingsTab | null;
  /** Whether the page with the databases is on screen. */
  databasesOpen: boolean;
  onSelect: (id: string) => void;
  onOpenSettings: (tab: SettingsTab) => void;
  onOpenDatabases: () => void;
  canAdd: boolean;
  onAdd: () => void;
  onDelete: () => void;
}

export default function Sidebar({
  searchRef,
  selectedId,
  editedIds,
  settingsTab,
  databasesOpen,
  onSelect,
  onOpenSettings,
  onOpenDatabases,
  canAdd,
  onAdd,
  onDelete,
}: SidebarProps) {
  const { locale, setLocale, t } = useI18n();
  const state = useProjects();
  const { phase } = state.connection;
  const services = useServices();
  const local = useLocalServices();
  const [query, setQuery] = useState('');
  const listRef = useRef<HTMLUListElement>(null);

  const wanted = query.trim().toLowerCase();
  const projects = state.projects.filter(
    (project) =>
      project.name.toLowerCase().includes(wanted) || [project.domain, ...project.aliases].join(' ').includes(wanted),
  );
  const selected = settingsTab || databasesOpen ? null : selectedId;
  const focusableId = projects.some((project) => project.id === selected) ? selected : projects[0]?.id;

  const moveSelection = (event: KeyboardEvent) => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (step === 0 || projects.length === 0) {
      return;
    }
    event.preventDefault();
    const index = projects.findIndex((project) => project.id === selected);
    const next = projects[Math.min(Math.max(index + step, 0), projects.length - 1)];
    onSelect(next.id);
    listRef.current?.querySelector<HTMLElement>(`[data-project="${next.id}"]`)?.focus();
  };

  // What was true before the controller stopped answering says nothing about now.
  const { proxy, helper, rootCa } = phase === 'ready' ? services : { proxy: null, helper: null, rootCa: null };
  const unanswered = phase === 'failed' || phase === 'lost' ? t.services.unavailable : null;
  const anyRunning = state.projects.some((project) => project.status === 'running');
  const proxyNow = proxyState(proxy, anyRunning);
  const helperNow = helperState(helper);
  const rootCaNow = rootCaState(rootCa);
  const databases = summaryOf(phase === 'ready' ? local : { ...local, overview: null });

  return (
    <nav
      aria-label={t.sidebar.label}
      className="flex w-[264px] shrink-0 flex-col border-e border-[var(--line)] bg-[var(--sidebar)]"
    >
      <div className="relative px-3 pb-3 pt-3">
        <Search
          size={14}
          aria-hidden
          className="pointer-events-none absolute start-[1.35rem] top-[1.25rem] text-[var(--text-3)]"
        />
        <input
          ref={searchRef}
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && query) {
              event.preventDefault();
              setQuery('');
            } else if (event.key === 'ArrowDown') {
              moveSelection(event);
            }
          }}
          placeholder={t.sidebar.search}
          aria-label={t.sidebar.search}
          className="field min-h-[30px] ps-8 [&::-webkit-search-cancel-button]:hidden"
        />
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        <h2 className="source-title pb-1.5 pt-1">
          {t.sidebar.projects}
          {state.projects.length > 0 && (
            <span aria-label={t.sidebar.projectCount(state.projects.length)}>{state.projects.length}</span>
          )}
        </h2>

        {phase === 'starting' ? (
          <div role="status" aria-label={t.sidebar.loading} className="space-y-3 px-2 py-1.5">
            {[0, 1, 2].map((item) => (
              <div key={item} className="flex items-center gap-2.5">
                <div className="skeleton h-8 w-8 rounded-lg" />
                <div className="flex-1 space-y-1.5">
                  <div className="skeleton h-3 w-28" />
                  <div className="skeleton h-2.5 w-20" />
                </div>
              </div>
            ))}
          </div>
        ) : projects.length > 0 ? (
          <ul ref={listRef} role="list" onKeyDown={moveSelection} className="space-y-0.5">
            {projects.map((project) => (
              <ProjectRow
                key={project.id}
                project={project}
                condition={conditionOf(state, project)}
                selected={project.id === selected}
                focusable={project.id === focusableId}
                edited={editedIds.has(project.id)}
                onSelect={() => onSelect(project.id)}
              />
            ))}
          </ul>
        ) : (
          <p className="px-2.5 py-1 text-[12px] text-[var(--text-2)]">
            {phase === 'failed' ? t.sidebar.unavailable : wanted ? t.sidebar.noMatches : t.sidebar.empty}
          </p>
        )}
      </div>

      {/* It scrolls when it holds more services than fit into half of the window. */}
      <div className="max-h-[50%] shrink-0 overflow-y-auto border-t border-[var(--line)] px-2 py-2.5">
        <h2 className="source-title pb-1">{t.sidebar.services}</h2>
        <ServiceRow
          icon={Database}
          label={t.databases.title}
          state={
            unanswered ??
            (databases.kind === 'on' ? t.databases.summary.on(databases.count) : t.databases.summary[databases.kind])
          }
          tone={databases.kind === 'on' ? 'ok' : databases.kind === 'attention' ? 'bad' : 'neutral'}
          selected={databasesOpen}
          onClick={onOpenDatabases}
        />
        <ServiceRow
          icon={Waypoints}
          label={t.services.proxy}
          state={unanswered ?? t.services.proxyStates[proxyNow]}
          tone={({ unknown: 'neutral', running: 'ok', idle: 'neutral', down: 'bad' } as const)[proxyNow]}
          selected={settingsTab === 'proxy'}
          onClick={() => onOpenSettings('proxy')}
        />
        <ServiceRow
          icon={Wrench}
          label={t.services.helper}
          state={unanswered ?? t.services.helperStates[helperNow]}
          tone={({ unknown: 'neutral', running: 'ok', stopped: 'warn', missing: 'warn' } as const)[helperNow]}
          selected={settingsTab === 'helper'}
          onClick={() => onOpenSettings('helper')}
        />
        <ServiceRow
          icon={ShieldCheck}
          label={t.services.rootCa}
          state={unanswered ?? t.services.rootCaStates[rootCaNow]}
          tone={({ unknown: 'neutral', trusted: 'ok', untrusted: 'warn' } as const)[rootCaNow]}
          selected={settingsTab === 'rootCa'}
          onClick={() => onOpenSettings('rootCa')}
        />
      </div>

      <div className="flex items-center gap-0.5 border-t border-[var(--line)] px-2 py-1.5">
        <IconButton icon={Plus} label={t.toolbar.addProject} onClick={onAdd} disabled={!canAdd} />
        <IconButton icon={Minus} label={t.sidebar.deleteProject} onClick={onDelete} disabled={!selected} />
        <IconButton
          icon={RefreshCw}
          label={t.sidebar.refresh}
          onClick={() => void projectStore.refresh()}
          size={13}
        />
        <div className="flex-1" />
        <button
          type="button"
          tabIndex={0}
          lang={locale === 'en' ? 'ar' : 'en'}
          title={t.sidebar.switchLanguageHint}
          onClick={() => setLocale(locale === 'en' ? 'ar' : 'en')}
          className="btn btn-sm text-[var(--text-2)] hover:bg-[var(--fill-strong)] hover:text-[var(--text-1)]"
        >
          <Languages size={14} aria-hidden />
          {t.sidebar.switchLanguage}
        </button>
      </div>
    </nav>
  );
}
