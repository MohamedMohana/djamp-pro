import type { DjampApi } from '../services/api';
import type { Project, ProjectEnvironment } from '../types';
import { extractErrorMessage } from '../utils';
import { createPoller, type Poller } from './poller';
import {
  canEndStart,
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
  /** Saves changes, optionally restarting the project. Resolves with an error message or null. */
  save: (id: string, changes: Partial<Project>, restart: boolean) => Promise<string | null>;
  /** Adds a project and resolves with its new ID. Rejects when the controller refuses it. */
  add: (project: NewProject) => Promise<string | null>;
  remove: (id: string) => Promise<void>;
  dismissProblem: (id: string) => void;
  dismissWarning: (id: string, kind: keyof StartWarnings) => void;
}

const POLL_MS = 2_000;
const RETRY_LIMIT_MS = 15_000;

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
      if (isPortInUse(result?.message ?? '')) {
        problem = { kind: 'port', message: result?.message ?? '' };
      }
    } catch (error) {
      problem = { kind: 'start', message: extractErrorMessage(error, '') };
    }
    if (state.pending[project.id] !== action) {
      // It was stopped or deleted meanwhile, so how this start ended is no news.
      return;
    }
    put('problems', project.id, problem);
    put('warnings', project.id, problem ? undefined : startWarnings(result));
    const current = await finish(project.id, action);
    // Still starting: only the host gave up waiting, and the controller goes on.
    if (current && find(project.id)?.status !== 'starting') {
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
      let type: ProjectEvent['type'] = 'stopped';
      try {
        await api.stopProject(id);
      } catch (error) {
        put('problems', id, { kind: 'stop', message: extractErrorMessage(error, '') });
        type = 'stop-failed';
      }
      if (await finish(id, action)) {
        emit({ type, project });
      }
    },
    restart: async (id) => {
      const project = find(id);
      if (!project || state.pending[id]) {
        return;
      }
      await runStart(project, begin(id, 'restart'), () => api.restartProject(id), 'restarted');
    },
    save: async (id, changes, restart) => {
      const project = find(id);
      if (!project || state.pending[id]) {
        return null;
      }
      if (!restart) {
        try {
          await api.updateProject(id, changes);
        } catch (error) {
          return extractErrorMessage(error, '');
        }
        await reload();
        return null;
      }

      // Stopping a project ends whatever listens on its port, so a new port is
      // saved only after the project stopped on the old one. Otherwise the stop
      // would end an unrelated program that already uses the new port.
      const { port, ...others } = changes;
      const action = begin(id, 'save');
      try {
        if (Object.keys(others).length > 0) {
          await api.updateProject(id, others);
        }
        await api.stopProject(id);
        if (port !== undefined) {
          await api.updateProject(id, { port });
        }
      } catch (error) {
        await finish(id, action);
        return extractErrorMessage(error, '');
      }
      await runStart({ ...project, ...changes }, action, () => api.startProject(id), 'restarted');
      return null;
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
    dismissProblem: (id) => put('problems', id, undefined),
    dismissWarning: (id, kind) => put('warnings', id, { ...state.warnings[id], [kind]: undefined }),
  };
}
