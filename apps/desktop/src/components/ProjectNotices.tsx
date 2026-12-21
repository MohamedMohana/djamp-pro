import type { ReactNode } from 'react';
import { useI18n, type Messages } from '../i18n';
import { INSTALL_UV_URL, type ProjectTab, type SettingsTab } from '../navigation';
import { useOpeners } from '../openers';
import { api } from '../services/api';
import { projectStore, serviceStore, useProjects, useServices, type ProjectCondition } from '../state';
import { proxyState, rootCaState } from '../state/status';
import { useToast } from '../toast';
import type { CommandResult, Project } from '../types';
import { commandDetails, extractErrorMessage } from '../utils';
import { expectedUrl } from '../utils/addresses';
import { useLasting } from '../hooks';
import AsyncButton from './ui/AsyncButton';
import Button from './ui/Button';
import ErrorDetails from './ui/ErrorDetails';
import Notice from './ui/Notice';

interface StartCause {
  text: string;
  fix?: 'module' | 'domain' | 'uv' | 'python';
}

/** Puts a failed start into words. The controller's own message stays available below. */
function explainStart(message: string, usesUv: boolean, t: Messages['notices']): StartCause {
  const missing = /ModuleNotFoundError: No module named '([^'.]+)|^'([^']+)' is not installed/.exec(message);
  const causes = t.startCauses;

  if (/`uv` is not installed/.test(message)) return { text: causes.uv, fix: 'uv' };
  if (/conda/i.test(message) && !/Recent logs/.test(message)) return { text: causes.conda, fix: 'python' };
  if (/^(Custom (interpreter|runtime)|No Python interpreter)/.test(message)) {
    return { text: causes.interpreter, fix: 'python' };
  }
  if (/manage\.py not found/.test(message)) return { text: causes.managePy };
  if (/postgres binary not found|Postgres tools/i.test(message)) return { text: causes.postgres };
  if (/appModule/.test(message)) return { text: causes.appModule, fix: 'module' };
  if (missing) {
    const name = missing[1] ?? missing[2];
    return usesUv ? { text: causes.package(name) } : { text: causes.packageElsewhere(name), fix: 'python' };
  }
  if (/Address already in use|port is already in use/i.test(message)) return { text: causes.port };
  if (/domain/i.test(message) && !/Recent logs/.test(message)) return { text: causes.domain, fix: 'domain' };
  if (/^request failed/.test(message)) return { text: causes.noAnswer };
  return { text: causes.other };
}

interface ProjectNoticesProps {
  project: Project;
  condition: ProjectCondition;
  onOpenSettings: (tab: SettingsTab) => void;
  /** Opens a tab and puts the focus into one of its fields. */
  onEditField: (tab: ProjectTab, fieldId: string) => void;
}

/** What needs attention about a project, most urgent first, each with its next step. */
export default function ProjectNotices({
  project,
  condition,
  onOpenSettings,
  onEditField,
}: ProjectNoticesProps) {
  const { t } = useI18n();
  const toast = useToast();
  const open = useOpeners();
  const { projects } = useProjects();
  const { proxy, helper, rootCa } = useServices();
  const { status, busy, problem, warnings, pending } = condition;
  const running = status === 'running';
  // The only environments that DJAMP PRO builds itself.
  const usesUv = (project.runtimeMode ?? 'uv') === 'uv';
  const longStart = useLasting(status === 'starting' && usesUv, 6_000);
  const words = t.notices;

  const viewLogs = () => onEditField('logs', 'project-tab-logs');
  const start = () => projectStore.start(project.id);

  const repair = async (request: () => Promise<CommandResult>, done: string, failed: string) => {
    try {
      const result = await request();
      if (result.success) {
        toast.success(done);
        projectStore.dismissWarnings(project.id);
      } else {
        toast.error(failed, commandDetails(result));
      }
    } catch (error) {
      toast.error(failed, extractErrorMessage(error, t.common.unknownError));
    }
    await serviceStore.refresh();
  };

  const notices: ReactNode[] = [];

  if (longStart && pending) {
    notices.push(<Notice key="first-start" tone="info" title={t.project.firstStart} />);
  }

  if (problem && !busy) {
    const dismiss = () => projectStore.dismissProblem(project.id);
    if (problem.kind === 'port') {
      notices.push(
        <Notice
          key="problem"
          tone="bad"
          title={words.portTitle(project.port)}
          onDismiss={dismiss}
          actions={
            <>
              <Button size="sm" variant="primary" onClick={() => void start()}>
                {t.common.tryAgain}
              </Button>
              <Button size="sm" onClick={() => onEditField('python', 'project-port')}>
                {words.changePort}
              </Button>
            </>
          }
        >
          {words.portText(project.name, project.port)}
        </Notice>,
      );
    } else if (problem.kind === 'stop') {
      notices.push(
        <Notice
          key="problem"
          tone="bad"
          title={words.stopTitle(project.name)}
          onDismiss={dismiss}
          actions={
            <Button size="sm" variant="primary" onClick={() => void projectStore.stop(project.id)}>
              {t.common.tryAgain}
            </Button>
          }
        >
          {words.stopText}
          <ErrorDetails text={problem.message} />
        </Notice>,
      );
    } else {
      const cause: StartCause =
        problem.kind === 'unanswered' ? { text: words.unansweredText } : explainStart(problem.message, usesUv, words);
      const showsLog = /Recent logs|Traceback/.test(problem.message) || problem.kind === 'unanswered';
      notices.push(
        <Notice
          key="problem"
          tone="bad"
          title={problem.kind === 'unanswered' ? words.unansweredTitle(project.name) : words.startTitle(project.name)}
          onDismiss={dismiss}
          actions={
            <>
              <Button size="sm" variant="primary" onClick={() => void start()}>
                {t.common.tryAgain}
              </Button>
              {cause.fix === 'uv' && (
                <Button size="sm" onClick={() => void open.page(INSTALL_UV_URL)}>
                  {words.installUv}
                </Button>
              )}
              {cause.fix === 'module' && (
                <Button size="sm" onClick={() => onEditField('python', 'project-module')}>
                  {words.changeModule}
                </Button>
              )}
              {cause.fix === 'python' && (
                <Button size="sm" onClick={() => onEditField('python', 'project-runtime')}>
                  {words.changePython}
                </Button>
              )}
              {cause.fix === 'domain' && (
                <Button size="sm" onClick={() => onEditField('domain', 'project-domain')}>
                  {words.changeDomain}
                </Button>
              )}
              <Button size="sm" onClick={viewLogs}>
                {words.viewLogs}
              </Button>
            </>
          }
        >
          {cause.text}
          <ErrorDetails text={problem.message} open={showsLog} />
        </Notice>,
      );
    }
  } else if (!busy && project.status === 'error') {
    notices.push(
      <Notice
        key="crashed"
        tone="bad"
        title={words.crashedTitle(project.name)}
        actions={
          <>
            <Button size="sm" variant="primary" onClick={() => void projectStore.restart(project.id)}>
              {t.toolbar.restart}
            </Button>
            <Button size="sm" onClick={viewLogs}>
              {words.viewLogs}
            </Button>
          </>
        }
      >
        {words.crashedText(project.port)}
      </Notice>,
    );
  }

  if (running && (proxyState(proxy, true) === 'down' || warnings?.proxy !== undefined)) {
    notices.push(
      <Notice
        key="proxy"
        tone="bad"
        title={words.proxyTitle}
        actions={
          <AsyncButton
            size="sm"
            variant="primary"
            action={() => repair(api.reloadProxy, t.settings.proxyReloaded, t.settings.proxyReloadFailed)}
          >
            {words.startProxy}
          </AsyncButton>
        }
      >
        {words.proxyText(expectedUrl(project, proxy, helper))}
        <ErrorDetails text={warnings?.proxy ?? ''} />
      </Notice>,
    );
  }

  if (running && warnings?.hosts !== undefined) {
    notices.push(
      <Notice
        key="hosts"
        tone="warn"
        title={words.hostsTitle(project.domain)}
        onDismiss={() => projectStore.dismissWarnings(project.id)}
        actions={
          <AsyncButton
            size="sm"
            variant="primary"
            action={() => repair(api.syncHosts, t.settings.hostsSynced, t.settings.hostsSyncFailed)}
          >
            {t.settings.syncHosts}
          </AsyncButton>
        }
      >
        {words.hostsText}
        <ErrorDetails text={warnings.hosts} />
      </Notice>,
    );
  }

  if (running && project.httpsEnabled && rootCaState(rootCa) === 'untrusted') {
    notices.push(
      <Notice
        key="certificate"
        tone="warn"
        title={words.certificateTitle}
        actions={
          <Button size="sm" variant="primary" onClick={() => onOpenSettings('rootCa')}>
            {words.setUp}
          </Button>
        }
      >
        {words.certificateText}
      </Notice>,
    );
  }

  const twin = projects.find((other) => other.id !== project.id && other.port === project.port);
  if (twin && problem?.kind !== 'port') {
    notices.push(
      <Notice
        key="shared-port"
        tone="info"
        title={words.sharedPortTitle(twin.name)}
        actions={
          <Button size="sm" onClick={() => onEditField('python', 'project-port')}>
            {words.changePort}
          </Button>
        }
      >
        {words.sharedPortText(project.port)}
      </Notice>,
    );
  }

  if (notices.length === 0) {
    return null;
  }
  return <div className="mb-4 shrink-0 space-y-2.5">{notices}</div>;
}
