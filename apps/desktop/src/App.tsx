import { useEffect, useRef, useState } from 'react';
import AddProjectDialog from './components/AddProjectDialog';
import DeleteProjectDialog from './components/DeleteProjectDialog';
import ProjectView from './components/ProjectView';
import SettingsView from './components/SettingsView';
import Sidebar from './components/Sidebar';
import StartupScreen from './components/StartupScreen';
import Toolbar from './components/Toolbar';
import WelcomeScreen from './components/WelcomeScreen';
import DatabasesView from './components/databases/DatabasesView';
import { useDatabaseToasts } from './components/databases/useDatabaseToasts';
import Button from './components/ui/Button';
import Notice from './components/ui/Notice';
import { useI18n } from './i18n';
import type { ProjectTab, SettingsTab } from './navigation';
import {
  conditionOf,
  localServiceStore,
  projectStore,
  serviceStore,
  useLocalServices,
  useProjects,
} from './state';
import { shownService } from './state/localServices';
import { useAppSettings } from './state/useAppSettings';
import { useToast } from './toast';
import type { Project } from './types';
import { changesOf, draftOf, type ProjectDraft } from './utils/projectForm';

const isMac = navigator.platform.startsWith('Mac');

const isChanged = (project: Project, edits: Partial<ProjectDraft> = {}) =>
  Object.keys(edits).length > 0 && Object.keys(changesOf(project, { ...draftOf(project), ...edits })).length > 0;

function App() {
  const { t } = useI18n();
  const toast = useToast();
  const state = useProjects();
  const { connection, projects } = state;
  const ready = connection.phase === 'ready';
  const known = ready || connection.phase === 'lost';

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [projectTab, setProjectTab] = useState<ProjectTab>('general');
  const [settingsTab, setSettingsTab] = useState<SettingsTab | null>(null);
  const settings = useAppSettings(ready, settingsTab);
  const [databasesOpen, setDatabasesOpen] = useState(false);
  const [databaseId, setDatabaseId] = useState<string | null>(null);
  /** Unsaved changes of each project, kept while another one is on screen. */
  const [edits, setEdits] = useState<Record<string, Partial<ProjectDraft> | undefined>>({});
  const [adding, setAdding] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const selected = projects.find((project) => project.id === selectedId) ?? projects[0] ?? null;
  /** The settings cover the databases, which cover the project. */
  const showsDatabases = databasesOpen && !settingsTab;
  const project = known && !settingsTab && !databasesOpen ? selected : null;
  const database = shownService(useLocalServices(), databaseId);
  const deleting = projects.find((item) => item.id === deletingId);
  const visibleId = project?.id;
  const editedIds = new Set(
    projects.filter((item) => isChanged(item, edits[item.id])).map((item) => item.id),
  );

  useEffect(() => projectStore.connect(), []);
  useEffect(() => (ready ? serviceStore.connect() : undefined), [ready]);
  useEffect(() => (ready ? localServiceStore.connect() : undefined), [ready]);
  useDatabaseToasts(showsDatabases ? (database?.id ?? null) : null);

  // Actions can end long after the user moved on to another project.
  useEffect(
    () =>
      projectStore.onEvent(({ type, project: { id, name }, environment }) => {
        const installed = environment?.created ? t.toasts.environment(environment) : undefined;
        switch (type) {
          case 'started':
            toast.success(t.toasts.started(name), installed);
            break;
          case 'stopped':
            toast.success(t.toasts.stopped(name));
            break;
          case 'restarted':
            toast.success(t.toasts.restarted(name), installed);
            break;
          default:
            // The project's own page explains what went wrong.
            if (id !== visibleId) {
              toast.error(
                type === 'stop-failed' ? t.toasts.stopFailed(name) : t.toasts.startFailed(name),
                t.toasts.startFailedNext,
              );
            }
        }
      }),
    [t, toast, visibleId],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const command = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!command || event.altKey || event.shiftKey || document.querySelector('dialog[open]')) {
        return;
      }
      if (event.key === 'n' && ready) {
        event.preventDefault();
        setAdding(true);
      } else if (event.key === 'f') {
        event.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
      } else if (event.key === ',') {
        event.preventDefault();
        setSettingsTab((current) => current ?? 'general');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [ready]);

  const selectProject = (id: string) => {
    setSelectedId(id);
    setSettingsTab(null);
    setDatabasesOpen(false);
  };

  const openDatabases = (id?: string) => {
    setSettingsTab(null);
    setDatabasesOpen(true);
    setDatabaseId((current) => id ?? current);
  };

  const mainArea = () => {
    if (settingsTab) {
      return <SettingsView tab={settingsTab} onSelectTab={setSettingsTab} ready={ready} settings={settings} />;
    }
    if (!known) {
      return <StartupScreen error={connection.phase === 'failed' ? connection.error : null} />;
    }
    if (showsDatabases) {
      return <DatabasesView selectedId={databaseId} onSelect={setDatabaseId} />;
    }
    if (!project) {
      return <WelcomeScreen onAdd={() => setAdding(true)} onOpenSettings={setSettingsTab} />;
    }
    return (
      <ProjectView
        project={project}
        condition={conditionOf(state, project)}
        tab={projectTab}
        onSelectTab={setProjectTab}
        edits={edits[project.id]}
        onEdit={(update) =>
          setEdits((current) => ({ ...current, [project.id]: update(current[project.id] ?? {}) }))
        }
        onOpenSettings={setSettingsTab}
        onOpenDatabases={openDatabases}
        onDelete={() => setDeletingId(project.id)}
      />
    );
  };

  return (
    <div className="flex h-screen flex-col">
      <Toolbar
        project={project}
        condition={project && conditionOf(state, project)}
        canAdd={ready}
        onAdd={() => setAdding(true)}
        settingsOpen={settingsTab !== null}
        onToggleSettings={() => setSettingsTab(settingsTab ? null : 'general')}
      />
      <div className="flex min-h-0 flex-1">
        <Sidebar
          searchRef={searchRef}
          selectedId={selected?.id ?? null}
          editedIds={editedIds}
          settingsTab={settingsTab}
          databasesOpen={showsDatabases}
          onSelect={selectProject}
          onOpenSettings={setSettingsTab}
          onOpenDatabases={() => openDatabases()}
          canAdd={ready}
          onAdd={() => setAdding(true)}
          onDelete={() => project && setDeletingId(project.id)}
        />
        <main className="flex min-w-0 flex-1 flex-col bg-[var(--content)]">
          {connection.phase === 'lost' && (
            <Notice
              tone="warn"
              title={t.startup.lostTitle}
              className="m-4 mb-0 shrink-0"
              actions={
                <Button size="sm" onClick={() => projectStore.retry()}>
                  {t.startup.tryNow}
                </Button>
              }
            >
              {t.startup.lostNext}
            </Notice>
          )}
          {mainArea()}
        </main>
      </div>

      {adding && (
        <AddProjectDialog
          onClose={() => setAdding(false)}
          onAdded={(id) => {
            setAdding(false);
            if (id) {
              selectProject(id);
              setProjectTab('general');
            }
          }}
        />
      )}
      {deleting && <DeleteProjectDialog project={deleting} onClose={() => setDeletingId(null)} />}
    </div>
  );
}

export default App;
