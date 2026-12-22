import { Code2, Database, Globe, KeyRound, ScrollText, SlidersHorizontal } from 'lucide-react';
import { useI18n } from '../i18n';
import { PROJECT_TABS, type ProjectTab, type SettingsTab } from '../navigation';
import { useOpeners } from '../openers';
import { allowPublicDomains } from '../services/publicDomains';
import { projectStore, useProjects, useServices, type ProjectCondition } from '../state';
import { useToast } from '../toast';
import type { Project, ProjectStatus } from '../types';
import { cn, extractErrorMessage, withoutSaved } from '../utils';
import { expectedUrl } from '../utils/addresses';
import {
  changesOf,
  checkDraft,
  draftOf,
  hasPublicDomain,
  needsRestart,
  reservedPorts,
  sharesPortWith,
  type ProjectDraft,
} from '../utils/projectForm';
import ProjectAvatar from './ProjectAvatar';
import ProjectNotices from './ProjectNotices';
import DatabaseTab from './project/DatabaseTab';
import DomainTab from './project/DomainTab';
import EnvironmentTab from './project/EnvironmentTab';
import GeneralTab from './project/GeneralTab';
import LogsTab from './project/LogsTab';
import ProjectSaveBar from './project/ProjectSaveBar';
import PythonTab from './project/PythonTab';
import CopyButton from './ui/CopyButton';
import Pill, { type Tone } from './ui/Pill';
import TabPanel from './ui/TabPanel';
import Tabs from './ui/Tabs';

const TAB_ICONS = {
  general: SlidersHorizontal,
  domain: Globe,
  python: Code2,
  database: Database,
  environment: KeyRound,
  logs: ScrollText,
};

const STATUS_STYLES: Record<ProjectStatus, { tone: Tone; dot: string }> = {
  running: { tone: 'ok', dot: 'dot-running' },
  stopped: { tone: 'neutral', dot: 'dot-stopped' },
  starting: { tone: 'warn', dot: 'dot-busy' },
  stopping: { tone: 'warn', dot: 'dot-busy' },
  error: { tone: 'bad', dot: 'dot-error' },
};

interface ProjectViewProps {
  project: Project;
  condition: ProjectCondition;
  tab: ProjectTab;
  onSelectTab: (tab: ProjectTab) => void;
  /** Settings that were changed but not saved. */
  edits: Partial<ProjectDraft> | undefined;
  onEdit: (update: (edits: Partial<ProjectDraft>) => Partial<ProjectDraft>) => void;
  onOpenSettings: (tab: SettingsTab) => void;
  onOpenDatabases: (id: string) => void;
  onDelete: () => void;
}

export default function ProjectView({
  project,
  condition,
  tab,
  onSelectTab,
  edits,
  onEdit,
  onOpenSettings,
  onOpenDatabases,
  onDelete,
}: ProjectViewProps) {
  const { t } = useI18n();
  const toast = useToast();
  const open = useOpeners();
  const { projects } = useProjects();
  const { proxy, helper } = useServices();

  const url = expectedUrl(project, proxy, helper);
  const running = condition.status === 'running';
  const { tone, dot } = STATUS_STYLES[condition.status];

  const draft = { ...draftOf(project), ...edits };
  const changes = changesOf(project, draft);
  const context = { projects, projectId: project.id, reservedPorts: reservedPorts(proxy) };
  const errors = checkDraft(draft, (project.framework ?? 'django') === 'django', context, t.form);
  const edit = (next: Partial<ProjectDraft>) => onEdit((current) => ({ ...current, ...next }));
  const twin = changes.port !== undefined ? sharesPortWith(changes.port, context) : undefined;

  const editField = (nextTab: ProjectTab, fieldId: string) => {
    onSelectTab(nextTab);
    // The field exists once React has drawn the tab.
    setTimeout(() => document.getElementById(fieldId)?.focus(), 0);
  };

  const save = async (restart: boolean) => {
    // Only for a change that asks for it: the user may have turned the setting off on purpose.
    if (
      changes.domainMode === 'public_override' ||
      ((changes.domain !== undefined || changes.aliases !== undefined) && hasPublicDomain(draft))
    ) {
      try {
        await allowPublicDomains();
      } catch (error) {
        return extractErrorMessage(error, t.common.unknownError);
      }
    }
    const outcome = await projectStore.save(project.id, changes, restart);
    if (outcome === 'busy') {
      toast.warning(t.form.notSavedYet);
      return null;
    }
    if (outcome === 'port-taken') {
      toast.error(t.form.saveFailed, t.form.portTaken(project.name, draft.port));
      return null;
    }
    if (outcome !== 'saved') {
      return outcome.error || t.common.unknownError;
    }
    // Anything typed since the click, which can be minutes ago, is still unsaved.
    onEdit((current) => withoutSaved(current, draft));
    if (!restart) {
      toast.success(t.form.saved);
    }
    return null;
  };

  /**
   * Makes a Conda project use uv. Its Conda environment stays noted, because the
   * controller looks up there which versions the project ran with.
   */
  const switchToUv = async (start: boolean) => {
    const next: Partial<Project> = { runtimeMode: 'uv' };
    if (changes.condaEnv) {
      next.condaEnv = changes.condaEnv;
    }
    const restarts = condition.mainAction === 'stop';
    // Not only at the end: a restart can take minutes, and it saves the new runtime right away.
    onEdit((current) => withoutSaved(current, { runtimeMode: draft.runtimeMode, condaEnv: draft.condaEnv }));
    const outcome = await projectStore.save(project.id, next, restarts);
    if (outcome !== 'saved') {
      onEdit((current) => ({ ...edits, ...current }));
      if (outcome === 'busy') {
        toast.warning(t.form.notSavedYet);
      } else {
        toast.error(t.form.saveFailed, typeof outcome === 'object' ? outcome.error : undefined);
      }
      return;
    }
    if (start) {
      await projectStore.start(project.id);
    } else if (!restarts) {
      toast.success(t.python.switched(project.name), t.python.switchedNext);
    }
  };

  const tabProps = { project, condition, draft, errors, edit };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 px-6 pt-5">
        <div className="flex items-center gap-3.5">
          <ProjectAvatar name={project.name} size="md" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-3">
              <h1 className="truncate text-[19px] font-semibold leading-tight">
                <bdi>{project.name}</bdi>
              </h1>
              <Pill tone={tone}>
                <span className={cn('dot', dot)} />
                {t.common.status[condition.status]}
              </Pill>
            </div>
            <div className="mt-0.5 flex items-center gap-1">
              {running ? (
                <button
                  type="button"
                  tabIndex={0}
                  title={t.project.openAddress}
                  onClick={() => void open.site(project)}
                  className="truncate rounded text-[var(--accent-text)] hover:underline"
                >
                  <bdi dir="ltr">{url}</bdi>
                </button>
              ) : (
                <bdi dir="ltr" title={t.project.startToOpen} className="truncate text-[var(--text-2)]">
                  {url}
                </bdi>
              )}
              <CopyButton text={url} label={t.project.copyAddress} />
            </div>
          </div>
        </div>
        <div className="mt-4 pb-4">
          <Tabs
            idPrefix="project"
            label={t.project.tabsLabel}
            tabs={PROJECT_TABS.map((id) => ({ id, label: t.project.tabs[id], icon: TAB_ICONS[id] }))}
            active={tab}
            onSelect={onSelectTab}
          />
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto border-t border-[var(--line)] px-6 py-5">
        <ProjectNotices
          project={project}
          condition={condition}
          onOpenSettings={onOpenSettings}
          onOpenDatabases={onOpenDatabases}
          onEditField={editField}
          onSwitchToUv={project.runtimeMode === 'conda' ? () => switchToUv(true) : undefined}
        />
        <TabPanel
          idPrefix="project"
          active={tab}
          focusable={tab === 'environment'}
          className={cn(tab === 'logs' && 'flex min-h-[18rem] flex-1 flex-col')}
        >
          {tab === 'general' && <GeneralTab key={project.id} {...tabProps} onDelete={onDelete} />}
          {tab === 'domain' && <DomainTab {...tabProps} onOpenSettings={onOpenSettings} />}
          {tab === 'python' && <PythonTab {...tabProps} onSwitchToUv={() => switchToUv(false)} />}
          {tab === 'database' && (
            <DatabaseTab key={project.id} {...tabProps} onOpenDatabases={onOpenDatabases} />
          )}
          {tab === 'environment' && <EnvironmentTab project={project} />}
          {tab === 'logs' && <LogsTab project={project} />}
        </TabPanel>
      </div>

      {Object.keys(changes).length > 0 && (
        <ProjectSaveBar
          key={project.id}
          projectName={project.name}
          restarts={condition.mainAction === 'stop' && needsRestart(changes)}
          invalid={Object.keys(errors).length > 0}
          locked={condition.busy}
          note={twin && t.form.portShared(twin.name)}
          onSave={save}
          onRevert={() => onEdit(() => ({}))}
        />
      )}
    </div>
  );
}
