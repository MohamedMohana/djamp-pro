import type { ReactNode } from 'react';
import { useI18n, type Messages } from '../i18n';
import { INSTALL_UV_URL, type ProjectTab, type SettingsTab } from '../navigation';
import { useOpeners } from '../openers';
import { api } from '../services/api';
import { projectStore, serviceStore, useProjects, useServices, type ProjectCondition } from '../state';
import type { SharedWarning } from '../state/projects';
import { proxyState, rootCaState } from '../state/status';
import { useToast } from '../toast';
import type { CommandResult, Project } from '../types';
import { commandDetails, extractErrorMessage } from '../utils';
import { expectedUrl } from '../utils/addresses';
import { useLasting } from '../hooks';
import AsyncButton from './ui/AsyncButton';
import Button from './ui/Button';
import CopyButton from './ui/CopyButton';
import ErrorDetails from './ui/ErrorDetails';
import Notice from './ui/Notice';

interface StartCause {
  text: string;
  /**
   * What to change. `python` is for a project that needs another Python than the
   * one it was told to use, `uv` and `packages` are for one that uv could not help.
   */
  fix?: 'module' | 'domain' | 'uv' | 'packages' | 'python' | 'databases';
}

/** Messages in which the technical part names the cause: log lines, or what uv or PostgreSQL said. */
const TELLING_DETAILS = /Recent logs|Traceback|^DJAMP PRO could not|PostgreSQL(?! is not installed)|^psql: /;

/** Puts a failed start into words. The controller's own message stays available below. */
function explainStart(message: string, usesUv: boolean, t: Messages['notices']): StartCause {
  const missing = /ModuleNotFoundError: No module named '([^'.]+)|^'([^']+)' is not installed/.exec(message);
  const causes = t.startCauses;

  if (/`uv` is not installed/.test(message)) return { text: causes.uv, fix: 'uv' };
  if (/^DJAMP PRO could not/.test(message)) {
    const offline = /Failed to (fetch|download)|error sending request|dns error/i.test(message);
    return offline ? { text: causes.offline } : { text: causes.environment, fix: 'packages' };
  }
  if (/^PostgreSQL is not installed|^Postgres tools/.test(message)) return { text: causes.postgres, fix: 'databases' };
  if (/PostgreSQL|^psql: /.test(message) && !/Recent logs/.test(message)) {
    return { text: causes.postgresFailed, fix: 'databases' };
  }
  if (/conda/i.test(message) && !/Recent logs/.test(message)) return { text: causes.conda, fix: 'python' };
  if (/^(Custom (interpreter|runtime)|No Python interpreter)/.test(message)) {
    return { text: causes.interpreter, fix: 'python' };
  }
  if (/manage\.py not found/.test(message)) return { text: causes.managePy };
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
  onOpenDatabases: (id: string) => void;
  /** Opens a tab and puts the focus into one of its fields. */
  onEditField: (tab: ProjectTab, fieldId: string) => void;
  /** Makes a Conda project use uv, and starts it. */
  onSwitchToUv?: () => Promise<void>;
}

/** What needs attention about a project, most urgent first, each with its next step. */
export default function ProjectNotices({
  project,
  condition,
  onOpenSettings,
  onOpenDatabases,
  onEditField,
  onSwitchToUv,
}: ProjectNoticesProps) {
  const { t } = useI18n();
  const toast = useToast();
  const open = useOpeners();
  const { projects } = useProjects();
  const { proxy, helper, rootCa } = useServices();
  const { status, busy, problem, warnings } = condition;
  const running = status === 'running';
  // The only environments that DJAMP PRO builds itself.
  const usesUv = (project.runtimeMode ?? 'uv') === 'uv';
  const longStart = useLasting(status === 'starting' && usesUv, 6_000);
  const address = expectedUrl(project, proxy, helper);
  const standardPortsActive = Boolean(proxy?.standardHttpActive && proxy.standardHttpsActive);
  const words = t.notices;

  const viewLogs = () => onEditField('logs', 'project-tab-logs');
  const start = () => projectStore.start(project.id);

  const repair = async (
    request: () => Promise<CommandResult>,
    done: string,
    failed: string,
    solves?: SharedWarning,
  ) => {
    try {
      const result = await request();
      if (result.success) {
        toast.success(done);
        if (solves) {
          projectStore.settle(solves);
        }
      } else {
        toast.error(failed, commandDetails(result));
      }
    } catch (error) {
      toast.error(failed, extractErrorMessage(error, t.common.unknownError));
    }
    await serviceStore.refresh();
  };

  const notices: ReactNode[] = [];

  if (longStart) {
    notices.push(
      <Notice
        key="first-start"
        tone="info"
        title={t.project.firstStart}
        actions={
          <Button size="sm" onClick={viewLogs}>
            {words.viewLogs}
          </Button>
        }
      >
        {t.project.firstStartNext}
      </Notice>,
    );
  }

  if (problem && !busy && !problem.hidden) {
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
      const cause = explainStart(problem.message, usesUv, words);
      const canSwitch = cause.fix === 'python' && onSwitchToUv;
      notices.push(
        <Notice
          key="problem"
          tone="bad"
          title={words.startTitle(project.name)}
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
              {cause.fix === 'databases' && (
                <Button size="sm" onClick={() => onOpenDatabases('postgres')}>
                  {words.openDatabases}
                </Button>
              )}
              {cause.fix === 'module' && (
                <Button size="sm" onClick={() => onEditField('python', 'project-module')}>
                  {words.changeModule}
                </Button>
              )}
              {canSwitch && (
                <AsyncButton size="sm" action={onSwitchToUv}>
                  {t.python.switchAndStart}
                </AsyncButton>
              )}
              {(cause.fix === 'python' || cause.fix === 'uv' || cause.fix === 'packages') && (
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
          {canSwitch && ` ${words.switchInstead}`}
          <ErrorDetails text={problem.message} open={TELLING_DETAILS.test(problem.message)} />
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
            action={() => repair(api.reloadProxy, t.settings.proxyReloaded, t.settings.proxyReloadFailed, 'proxy')}
          >
            {words.startProxy}
          </AsyncButton>
        }
      >
        {words.proxyText(address)}
        <ErrorDetails text={warnings?.proxy ?? ''} />
      </Notice>,
    );
  } else if (running && warnings?.ports !== undefined && proxy && !standardPortsActive) {
    notices.push(
      <Notice
        key="ports"
        tone="warn"
        title={words.standardPortsTitle}
        onDismiss={() => projectStore.dismissWarning(project.id, 'ports')}
        actions={
          <AsyncButton
            size="sm"
            variant="primary"
            action={() => repair(api.reloadProxy, t.settings.proxyReloaded, t.settings.proxyReloadFailed, 'proxy')}
          >
            {t.common.tryAgain}
          </AsyncButton>
        }
      >
        {words.standardPortsText(address)}
        <ErrorDetails text={warnings.ports} />
      </Notice>,
    );
  }

  if (running && warnings?.hosts !== undefined) {
    notices.push(
      <Notice
        key="hosts"
        tone="warn"
        title={words.hostsTitle(project.domain)}
        onDismiss={() => projectStore.dismissWarning(project.id, 'hosts')}
        actions={
          <AsyncButton
            size="sm"
            variant="primary"
            action={() => repair(api.syncHosts, t.settings.hostsSynced, t.settings.hostsSyncFailed, 'hosts')}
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

  if (running && warnings?.certificate !== undefined) {
    notices.push(
      <Notice
        key="no-certificate"
        tone="warn"
        title={words.noCertificateTitle(project.domain)}
        onDismiss={() => projectStore.dismissWarning(project.id, 'certificate')}
        actions={
          <Button size="sm" variant="primary" onClick={() => void projectStore.restart(project.id)}>
            {t.toolbar.restart}
          </Button>
        }
      >
        {words.noCertificateText}
        <ErrorDetails text={warnings.certificate} />
      </Notice>,
    );
  }

  /** Where packages are added to the project's list: in Terminal with uv, otherwise in the file itself. */
  const openList = (uvAdd: boolean) => (
    <Button size="sm" onClick={() => void (uvAdd ? open.terminal(project) : open.editor(project))}>
      {uvAdd ? words.openTerminal : words.openEditor}
    </Button>
  );

  if (running && warnings?.modules) {
    const { names, file, uvAdd } = warnings.modules;
    notices.push(
      <Notice
        key="modules"
        tone="warn"
        title={words.modulesTitle}
        onDismiss={() => projectStore.dismissWarning(project.id, 'modules')}
        actions={openList(uvAdd)}
      >
        {uvAdd ? words.modulesUv(names, file) : words.modulesText(names, file)}
      </Notice>,
    );
  }

  if (running && warnings?.added) {
    const { names, file, uvAdd, hasList } = warnings.added;
    const describe = uvAdd ? words.addedUv : hasList ? words.addedText : words.addedNoList;
    notices.push(
      <Notice
        key="added"
        tone="info"
        title={words.addedTitle}
        onDismiss={() => projectStore.dismissWarning(project.id, 'added')}
        actions={
          <>
            {/* On one line after `uv add`: Terminal would take a second line for another command. */}
            <CopyButton text={names.join(uvAdd ? ' ' : '\n')} label={words.copyNames} labelled />
            {openList(uvAdd)}
          </>
        }
      >
        {describe(names, file)}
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
