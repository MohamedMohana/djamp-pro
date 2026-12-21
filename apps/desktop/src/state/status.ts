import type { CommandResult, HelperStatus, Project, ProjectStatus, ProxyStatus } from '../types';

/** How the window stands with the controller, the background service it talks to. */
export type Connection =
  | { phase: 'starting' }
  | { phase: 'ready' }
  /** It has not answered since the app was opened. */
  | { phase: 'failed'; error: string }
  /** It answered before and stopped answering. */
  | { phase: 'lost'; error: string };

export interface PendingAction {
  kind: 'start' | 'stop' | 'restart' | 'save';
  /** Set once the host stopped waiting for a start the controller may still finish. */
  unansweredSince?: number;
  /** While unanswered: a poll has seen the project's process. */
  sawProcess?: boolean;
}

export interface ProjectProblem {
  /**
   * - `start`: the start failed; `message` says why, often with recent log lines.
   * - `port`: another program already answers on the project's port.
   * - `stop`: the stop request failed.
   * - `unanswered`: nobody reported whether the start worked.
   */
  kind: 'start' | 'port' | 'stop' | 'unanswered';
  message: string;
}

/** What went wrong around a start that otherwise worked. */
export interface StartWarnings {
  certificate?: string;
  hosts?: string;
  proxy?: string;
}

export interface StartResult {
  message?: string;
  hosts?: CommandResult;
  proxy?: CommandResult;
  certificateWarning?: string;
}

/**
 * The status to show for a project. The controller derives its own status from
 * the port alone, so while a project starts it reports `stopped` or `error`,
 * and it forgets a failed start within seconds. An action in progress therefore
 * wins over a known problem, and a known problem wins over the reported status.
 */
export function displayedStatus(
  project: Project,
  pending?: PendingAction,
  problem?: ProjectProblem,
): ProjectStatus {
  if (pending) {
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
  return project.status === 'running' || project.status === 'error' ? 'stop' : 'start';
}

/** Whether a new controller answer shows that a problem is over. */
export function isSolved(problem: ProjectProblem, project: Project): boolean {
  if (problem.kind === 'port' || problem.kind === 'stop') {
    // For `port`, "running" only means that the other program still answers.
    return project.status === 'stopped';
  }
  return project.status === 'running';
}

/** The controller answers a start on an occupied port with this message, not with an error. */
export function isPortInUse(message: string): boolean {
  return /^Port \d+ is already in use/.test(message);
}

/** The host gives up on a request after 45 seconds; the controller keeps working on it. */
export function isUnanswered(message: string, elapsedMs: number): boolean {
  return elapsedMs >= 40_000 && message.startsWith('request failed: ');
}

export function startWarnings(result: StartResult | null | undefined): StartWarnings | undefined {
  const failure = (command?: CommandResult) =>
    command && !command.success ? command.error || command.output || '' : undefined;

  const warnings: StartWarnings = {
    certificate: result?.certificateWarning || undefined,
    hosts: failure(result?.hosts),
    proxy: failure(result?.proxy),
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
