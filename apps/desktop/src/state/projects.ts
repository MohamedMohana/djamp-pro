import type { DjampApi } from '../services/api';
import type { Project, ProjectEnvironment } from '../types';
import { extractErrorMessage } from '../utils';
import { createPoller, type Poller } from './poller';
import {
  canEndStart,
  isAlreadyRunning,
  isPortInUse,
  isSolved,
  startWarnings,
  type Connection,
  type PendingAction,
  type ProjectProblem,
  type StartResult,
  type StartWarnings,
} from './status';

type ProjectsApi = Pick<
  DjampApi,
  | 'getProjects'
  | 'addProject'
  | 'updateProject'
  | 'deleteProject'
  | 'startProject'
  | 'stopProject'
  | 'restartProject'
>;

export type NewProject = Parameters<DjampApi['addProject']>[0];

export interface ProjectsState {
  connection: Connection;
  projects: Project[];
  pending: Readonly<Record<string, PendingAction | undefined>>;
  problems: Readonly<Record<string, ProjectProblem | undefined>>;
  warnings: Readonly<Record<string, StartWarnings | undefined>>;
}

export interface ProjectEvent {
  type: 'started' | 'stopped' | 'restarted' | 'start-failed' | 'stop-failed';
  project: Project;
  /** After a start with uv: what the project's environment holds. */
  environment?: ProjectEnvironment;
}

/**
 * - `busy`: nothing was sent, because another action is under way for the project.
 * - `port-taken`: another program answers on the new port. The project still runs
 *   with its old settings, and none of the changes were kept.
 */
export type SaveOutcome = 'saved' | 'busy' | 'port-taken' | { error: string };

export interface ProjectStore {
  getState: () => ProjectsState;
  subscribe: (listener: () => void) => () => void;
  /** Reports how start, stop and restart ended, however long they took. */
  onEvent: (listener: (event: ProjectEvent) => void) => () => void;
  /** Starts polling the controller; returns the function that ends it. */
  connect: () => () => void;
  /** Tries again at once after a failed start of the controller. */
  retry: () => void;
  refresh: () => Promise<void>;
  start: (id: string) => Promise<void>;
  /** Stops a project, or ends its start. */
  stop: (id: string) => Promise<void>;
  restart: (id: string) => Promise<void>;
  /** Saves changes, optionally restarting the project. */
  save: (id: string, changes: Partial<Project>, restart: boolean) => Promise<SaveOutcome>;
  /** Adds a project and resolves with its new ID. Rejects when the controller refuses it. */
  add: (project: NewProject) => Promise<string | null>;
  remove: (id: string) => Promise<void>;
  dismissProblem: (id: string) => void;
  dismissWarning: (id: string, kind: keyof StartWarnings) => void;
  /** The proxy or the hosts file works again, which holds for every project. */
  settle: (kind: SharedWarning) => void;
}

/** Warnings about something that all projects share. */
export type SharedWarning = 'proxy' | 'hosts';

const POLL_MS = 2_000;
const RETRY_LIMIT_MS = 15_000;

/** What a project has for the settings that `changes` would change. */
const valuesOf = (project: Project, changes: Partial<Project>) =>
  Object.fromEntries(
    Object.keys(changes).map((key) => [key, project[key as keyof Project]]),
  ) as Partial<Project>;

export function createProjectStore(api: ProjectsApi): ProjectStore {
  let state: ProjectsState = {
    connection: { phase: 'starting' },
    projects: [],
    pending: {},
    problems: {},
    warnings: {},
  };
  let poller: Poller | null = null;
  let answeredOnce = false;
  const listeners = new Set<() => void>();
  const eventListeners = new Set<(event: ProjectEvent) => void>();

  const set = (patch: Partial<ProjectsState>) => {
    state = { ...state, ...patch };
    listeners.forEach((listener) => listener());
  };

  const put = <K extends 'pending' | 'problems' | 'warnings'>(
    key: K,
    id: string,
    value: ProjectsState[K][string],
  ) => {
    set({ [key]: { ...state[key], [id]: value } } as Partial<ProjectsState>);
  };

  const emit = (event: ProjectEvent) => {
    eventListeners.forEach((listener) => listener(event));
  };

  const find = (id: string) => state.projects.find((project) => project.id === id);

  /** Reloads the list, ignoring any answer the controller gave before this moment. */
  const reload = async () => {
    poller?.invalidate();
    await poller?.refresh();
  };

  const begin = (id: string, kind: PendingAction['kind']): PendingAction => {
    const action: PendingAction = { kind };
    set({
      pending: { ...state.pending, [id]: action },
      problems: { ...state.problems, [id]: undefined },
      warnings: { ...state.warnings, [id]: undefined },
    });
    return action;
  };

  /**
   * Keeps an action's status on screen until the list that includes its result
   * has arrived. Resolves with false when another action took its place.
   */
  const finish = async (id: string, action: PendingAction) => {
    await reload();
    if (state.pending[id] !== action) {
      return false;
    }
    put('pending', id, undefined);
    return true;
  };

  const onProjects = (projects: Project[]) => {
    answeredOnce = true;
    const problems = { ...state.problems };
    projects.forEach((project) => {
      const problem = problems[project.id];
      if (problem && isSolved(problem, project)) {
        delete problems[project.id];
      }
    });
    set({ connection: { phase: 'ready' }, projects, problems });
  };

  const onFailure = (error: unknown) => {
    const message = extractErrorMessage(error, '');
    set({ connection: { phase: answeredOnce ? 'lost' : 'failed', error: message } });
  };

  const settle = (kind: SharedWarning) => {
    set({
      warnings: Object.fromEntries(
        Object.entries(state.warnings).map(([id, warnings]) => [id, warnings && { ...warnings, [kind]: undefined }]),
      ),
    });
  };

  const stopFailed = async (project: Project, action: PendingAction, error: unknown) => {
    if (state.pending[project.id] !== action) {
      return;
    }
    put('problems', project.id, { kind: 'stop', message: extractErrorMessage(error, '') });
    if (await finish(project.id, action)) {
      emit({ type: 'stop-failed', project });
    }
  };

  const runStart = async (
    project: Project,
    action: PendingAction,
    request: () => Promise<StartResult | void>,
    success: 'started' | 'restarted',
  ) => {
    let result: StartResult | undefined;
    let problem: ProjectProblem | undefined;
    try {
      result = (await request()) ?? undefined;
      const message = result?.message ?? '';
      if (isPortInUse(message)) {
        problem = { kind: 'port', message };
      }
    } catch (error) {
      problem = { kind: 'start', message: extractErrorMessage(error, '') };
    }
    if (result?.proxy?.success) {
      settle('proxy');
    }
    if (result?.hosts?.success) {
      settle('hosts');
    }
    if (state.pending[project.id] !== action) {
      // It was stopped or deleted meanwhile, so how this start ended is no news.
      return;
    }
    put('problems', project.id, problem);
    put('warnings', project.id, problem ? undefined : startWarnings(result));
    const current = await finish(project.id, action);
    const unchanged = success === 'restarted' && isAlreadyRunning(result?.message ?? '');
    // Still starting: only the host gave up waiting, and the controller goes on.
    if (current && !unchanged && find(project.id)?.status !== 'starting') {
      emit({ type: problem ? 'start-failed' : success, project, environment: result?.environment });
    }
  };

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onEvent: (listener) => {
      eventListeners.add(listener);
      return () => eventListeners.delete(listener);
    },
    connect: () => {
      const own = createPoller({
        load: api.getProjects,
        onData: onProjects,
        onError: onFailure,
        delay: (failures) =>
          failures === 0 ? POLL_MS : Math.min(POLL_MS * 2 ** (failures - 1), RETRY_LIMIT_MS),
      });
      poller = own;
      return () => {
        own.stop();
        if (poller === own) {
          poller = null;
        }
      };
    },
    retry: () => {
      if (state.connection.phase === 'failed') {
        set({ connection: { phase: 'starting' } });
      }
      void poller?.refresh();
    },
    refresh: async () => {
      await poller?.refresh();
    },
    start: async (id) => {
      const project = find(id);
      if (!project || state.pending[id]) {
        return;
      }
      await runStart(project, begin(id, 'start'), () => api.startProject(id), 'started');
    },
    stop: async (id) => {
      const project = find(id);
      if (!project || (state.pending[id] && !canEndStart(project, state.pending[id]))) {
        return;
      }
      const action = begin(id, 'stop');
      try {
        await api.stopProject(id);
      } catch (error) {
        await stopFailed(project, action, error);
        return;
      }
      if (await finish(id, action)) {
        emit({ type: 'stopped', project });
      }
    },
    restart: async (id) => {
      const project = find(id);
      if (!project || state.pending[id]) {
        return;
      }
      const warned = state.warnings[id] !== undefined;
      const action = begin(id, 'restart');
      if (!warned) {
        await runStart(project, action, () => api.restartProject(id), 'restarted');
        return;
      }
      // The answer to a restart leaves out what its start said. To know whether
      // a warning is over, take the same two steps as the controller does.
      try {
        await api.stopProject(id);
      } catch (error) {
        await stopFailed(project, action, error);
        return;
      }
      if (state.pending[id] === action) {
        await runStart(project, action, () => api.startProject(id), 'restarted');
      }
    },
    save: async (id, changes, restart) => {
      const project = find(id);
      if (!project || state.pending[id]) {
        return 'busy';
      }
      if (!restart) {
        try {
          await api.updateProject(id, changes);
        } catch (error) {
          return { error: extractErrorMessage(error, '') };
        }
        await reload();
        return 'saved';
      }

      // Stopping a project ends whatever listens on its port, so a new port is
      // saved only after the project stopped on the old one. Otherwise the stop
      // would end an unrelated program that already uses the new port.
      const { port, ...others } = changes;
      // Unless another project has the old port too: it may be the one that
      // runs there. A start on the new port ends this project's old process.
      const skipsStop =
        port !== undefined && state.projects.some((other) => other.id !== id && other.port === project.port);
      const action = begin(id, 'save');
      try {
        if (skipsStop) {
          await api.updateProject(id, changes);
        } else {
          if (Object.keys(others).length > 0) {
            await api.updateProject(id, others);
          }
          await api.stopProject(id);
          if (port !== undefined) {
            await api.updateProject(id, { port });
          }
        }
      } catch (error) {
        await finish(id, action);
        return { error: extractErrorMessage(error, '') };
      }
      if (state.pending[id] !== action) {
        return 'saved';
      }
      let portTaken = false;
      const startAgain = async () => {
        const result = await api.startProject(id);
        if (skipsStop && isAlreadyRunning(result?.message ?? '')) {
          // The controller only saw that the new port answers, but that is another
          // program: this project still runs on its old port. With the new one
          // saved, the next Stop would end that program.
          portTaken = true;
          await api.updateProject(id, valuesOf(project, changes));
        }
        return result;
      };
      await runStart({ ...project, ...changes }, action, startAgain, 'restarted');
      return portTaken ? 'port-taken' : 'saved';
    },
    add: async (project) => {
      const known = new Set(state.projects.map((item) => item.id));
      await api.addProject(project);
      await reload();
      return state.projects.find((item) => !known.has(item.id))?.id ?? null;
    },
    remove: async (id) => {
      // This takes the place of a start that is under way: the deletion ends it.
      const action: PendingAction = { kind: 'delete' };
      put('pending', id, action);
      try {
        await api.deleteProject(id);
      } finally {
        await finish(id, action);
      }
    },
    dismissProblem: (id) => {
      const problem = state.problems[id];
      // Still true, and it keeps Stop from ending the program that holds the port.
      put('problems', id, problem?.kind === 'port' ? { ...problem, hidden: true } : undefined);
    },
    settle,
    dismissWarning: (id, kind) => put('warnings', id, { ...state.warnings[id], [kind]: undefined }),
  };
}
