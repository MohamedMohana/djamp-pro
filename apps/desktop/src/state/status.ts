import type { DjampApi } from '../services/api';
import type {
  CommandResult,
  HelperStatus,
  Project,
  ProjectEnvironment,
  ProjectStatus,
  ProxyStatus,
} from '../types';

/** How the window stands with the controller, the background service it talks to. */
export type Connection =
  | { phase: 'starting' }
  | { phase: 'ready' }
  /** It has not answered since the app was opened. */
  | { phase: 'failed'; error: string }
  /** It answered before and stopped answering. */
  | { phase: 'lost'; error: string };

/** An action under way. Each one is an object of its own, which tells it apart from the next. */
export interface PendingAction {
  kind: 'start' | 'stop' | 'restart' | 'save' | 'delete';
}

export interface ProjectProblem {
  /**
   * - `start`: the start failed; `message` says why, often with recent log lines.
   * - `port`: another program already answers on the project's port.
   * - `stop`: the stop request failed.
   */
  kind: 'start' | 'port' | 'stop';
  message: string;
  /** The user closed its notice. */
  hidden?: boolean;
}

/** What a start that worked leaves to say about the project. */
export interface StartWarnings {
  /** The project's certificate could not be created. */
  certificate?: string;
  hosts?: string;
  proxy?: string;
  /** The proxy runs, but ports 80 and 443 could not be taken. */
  ports?: string;
  /** Modules that were not installed, and where their packages belong. */
  modules?: { names: string[] } & PackageList;
  /** Packages this start installed although the project does not list them, and where they belong. */
  added?: { names: string[]; hasList: boolean } & PackageList;
}

/** Where a project lists its packages. */
interface PackageList {
  file: string;
  /**
   * Whether packages are added with `uv add` instead of by editing the file: the
   * controller installs what the uv.lock beside it says, and only uv writes that.
   */
  uvAdd: boolean;
}

export type StartResult = Awaited<ReturnType<DjampApi['startProject']>>;

/**
 * The status to show for a project. The controller forgets a failed start
 * within seconds, and it notices an action only a moment after it began. So an
 * action in progress wins over a known problem, and a known problem wins over
 * the reported status.
 */
export function displayedStatus(
  project: Project,
  pending?: PendingAction,
  problem?: ProjectProblem,
): ProjectStatus {
  if (pending && pending.kind !== 'delete') {
    return pending.kind === 'stop' ? 'stopping' : 'starting';
  }
  if (problem && problem.kind !== 'stop') {
    return 'error';
  }
  return project.status;
}

/**
 * What the main button does. Never "stop" while another program holds the
 * project's port: stopping a project ends whatever listens there.
 */
export function mainAction(project: Project, problem?: ProjectProblem): 'start' | 'stop' {
  if (problem && problem.kind !== 'stop') {
    return 'start';
  }
  return project.status === 'stopped' ? 'start' : 'stop';
}

/**
 * Whether Stop can end the start that is under way. Not before the controller
 * says that it is starting the project: until then the stop could come first,
 * and the start would follow it.
 */
export function canEndStart(project: Project, pending?: PendingAction): boolean {
  return project.status === 'starting' && pending?.kind !== 'stop' && pending?.kind !== 'delete';
}

/** Whether a new controller answer shows that a problem is over. */
export function isSolved(problem: ProjectProblem, project: Project): boolean {
  if (problem.kind === 'start') {
    // "Starting" after a failure: only the host gave up waiting, the controller goes on.
    return project.status === 'running' || project.status === 'starting';
  }
  // For `port`, "running" only means that the other program still answers.
  return project.status === 'stopped';
}

/** The controller answers a start on an occupied port with this message, not with an error. */
export function isPortInUse(message: string): boolean {
  return /^Port \d+ is already in use/.test(message);
}

/** The controller answers this when the project's own process is alive and something answers on its port. */
export function isAlreadyRunning(message: string): boolean {
  return message === 'Project already running';
}

/**
 * The file in which a project lists its packages, if it has one. Only this file
 * will do for a missing package: the controller follows the first list it finds,
 * so a new requirements.txt would take the place of a list that is elsewhere.
 */
function packageListOf({ source }: ProjectEnvironment): PackageList | undefined {
  if (!source || source === 'code' || /^conda environment | folder$/.test(source)) {
    return undefined;
  }
  // uv writes its lock file itself, from the pyproject.toml beside it.
  const file = source.replace(/(^|\/)uv\.lock$/, '$1pyproject.toml');
  return { file, uvAdd: file !== source };
}

export function startWarnings(result: StartResult | null | undefined): StartWarnings | undefined {
  const failure = (command?: CommandResult) =>
    command && !command.success ? command.error || command.output || '' : undefined;
  const certificate = result?.certificateWarning ?? '';
  const ports = result?.proxy?.success ? (result.proxy.warning ?? '') : '';
  const environment = result?.environment;
  const ownList = environment && packageListOf(environment);
  const list = ownList ?? { file: 'requirements.txt', uvAdd: false };

  const warnings: StartWarnings = {
    // Whether the root certificate is trusted and the helper runs is known at any time, not only here.
    certificate: certificate && !/not trusted/.test(certificate) ? certificate : undefined,
    ports: ports && !/Helper is not installed/.test(ports) ? ports : undefined,
    hosts: failure(result?.hosts),
    proxy: failure(result?.proxy),
    modules: environment?.notRecognized.length ? { names: environment.notRecognized, ...list } : undefined,
    // Every later start repeats these, but they are only news when something was installed.
    added:
      environment?.created && environment.added.length
        ? { names: environment.added, ...list, hasList: ownList !== undefined }
        : undefined,
  };
  return Object.values(warnings).some((value) => value !== undefined) ? warnings : undefined;
}

export type ProxyState = 'unknown' | 'running' | 'idle' | 'down';
export type HelperState = 'unknown' | 'running' | 'stopped' | 'missing';
export type RootCaState = 'unknown' | 'trusted' | 'untrusted';

/** The proxy starts with the first project, so it is only missed while one is running. */
export function proxyState(proxy: ProxyStatus | null, anyRunning: boolean): ProxyState {
  if (!proxy) {
    return 'unknown';
  }
  if (proxy.proxyHttpActive || proxy.proxyHttpsActive) {
    return 'running';
  }
  return anyRunning ? 'down' : 'idle';
}

export function helperState(helper: HelperStatus | null): HelperState {
  if (!helper) {
    return 'unknown';
  }
  if (helper.running) {
    return 'running';
  }
  return helper.installed ? 'stopped' : 'missing';
}

export function rootCaState(rootCa: { installed: boolean; valid: boolean } | null): RootCaState {
  if (!rootCa) {
    return 'unknown';
  }
  return rootCa.installed && rootCa.valid ? 'trusted' : 'untrusted';
}
