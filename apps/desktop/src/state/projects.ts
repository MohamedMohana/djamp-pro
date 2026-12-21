import type { DjampApi } from '../services/api';
import type { Project } from '../types';
import { extractErrorMessage } from '../utils';
import { createPoller, type Poller } from './poller';
import {
  isPortInUse,
  isSolved,
  isUnanswered,
  startWarnings,
  type Connection,
  type PendingAction,
  type ProjectProblem,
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
  | 'getLogs'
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
  stop: (id: string) => Promise<void>;
  restart: (id: string) => Promise<void>;
  /** Saves changes, optionally restarting the project. Resolves with an error message or null. */
  save: (id: string, changes: Partial<Project>, restart: boolean) => Promise<string | null>;
  /** Adds a project and resolves with its new ID. Rejects when the controller refuses it. */
  add: (project: NewProject) => Promise<string | null>;
  remove: (id: string) => Promise<void>;
  dismissProblem: (id: string) => void;
  dismissWarnings: (id: string) => void;
}

const POLL_MS = 2_000;
const RETRY_LIMIT_MS = 15_000;
/** Long enough for a first start that installs a project's Python packages. */
const UNANSWERED_START_LIMIT_MS = 5 * 60_000;
const LOG_EXCERPT_CHARS = 2_000;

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

  const emit = (type: ProjectEvent['type'], project: Project) => {
    eventListeners.forEach((listener) => listener({ type, project }));
  };

  const find = (id: string) => state.projects.find((project) => project.id === id);

  /** Reloads the list, ignoring any answer the controller gave before this moment. */
  const reload = async () => {
    poller?.invalidate();
    await poller?.refresh();
  };

  const begin = (id: string, kind: PendingAction['kind']) => {
    set({
      pending: { ...state.pending, [id]: { kind } },
      problems: { ...state.problems, [id]: undefined },
      warnings: { ...state.warnings, [id]: undefined },
    });
  };

  /** Keeps an action's status on screen until the list that includes its result has arrived. */
  const finish = async (id: string) => {
    await reload();
    put('pending', id, undefined);
  };

  const reportUnansweredStart = async (project: Project, kind: 'start' | 'unanswered') => {
    set({
      pending: { ...state.pending, [project.id]: undefined },
      problems: { ...state.problems, [project.id]: { kind, message: '' } },
    });
    emit('start-failed', project);
    const logs = await api.getLogs(project.id, 'django').catch(() => '');
    if (state.problems[project.id]?.kind === kind) {
      put('problems', project.id, { kind, message: logs.slice(-LOG_EXCERPT_CHARS).trim() });
    }
  };

  // Nobody reports back on a start that outlived the host's time limit, so its
  // outcome has to be read from the statuses that follow.
  const followUnansweredStart = (project: Project) => {
    const action = state.pending[project.id];
    if (!action?.unansweredSince) {
      return;
    }
    if (project.status === 'running') {
      put('pending', project.id, undefined);
      emit('started', project);
    } else if (project.status === 'error') {
      // Its process exists but does not answer yet.
      put('pending', project.id, { ...action, sawProcess: true });
    } else if (action.sawProcess) {
      void reportUnansweredStart(project, 'start');
    } else if (Date.now() - action.unansweredSince > UNANSWERED_START_LIMIT_MS) {
      void reportUnansweredStart(project, 'unanswered');
    }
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
    projects.forEach(followUnansweredStart);
  };

  const onFailure = (error: unknown) => {
    const message = extractErrorMessage(error, '');
    set({ connection: { phase: answeredOnce ? 'lost' : 'failed', error: message } });
  };

  const runStart = async (
    project: Project,
    request: () => ReturnType<ProjectsApi['startProject']> | Promise<void>,
    success: 'started' | 'restarted',
  ) => {
    const startedAt = Date.now();
    let outcome: ProjectEvent['type'] = success;
    try {
      const result = (await request()) ?? undefined;
      if (isPortInUse(result?.message ?? '')) {
        put('problems', project.id, { kind: 'port', message: result?.message ?? '' });
        outcome = 'start-failed';
      } else {
        put('warnings', project.id, startWarnings(result));
      }
    } catch (error) {
      const message = extractErrorMessage(error, '');
      if (isUnanswered(message, Date.now() - startedAt)) {
        put('pending', project.id, { kind: 'start', unansweredSince: Date.now() });
        void reload();
        return;
      }
      put('problems', project.id, { kind: 'start', message });
      outcome = 'start-failed';
    }
    await finish(project.id);
    emit(outcome, project);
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
      begin(id, 'start');
      await runStart(project, () => api.startProject(id), 'started');
    },
    stop: async (id) => {
      const project = find(id);
      if (!project || state.pending[id]) {
        return;
      }
      begin(id, 'stop');
      let outcome: ProjectEvent['type'] = 'stopped';
      try {
        await api.stopProject(id);
      } catch (error) {
        put('problems', id, { kind: 'stop', message: extractErrorMessage(error, '') });
        outcome = 'stop-failed';
      }
      await finish(id);
      emit(outcome, project);
    },
    restart: async (id) => {
      const project = find(id);
      if (!project || state.pending[id]) {
        return;
      }
      begin(id, 'restart');
      await runStart(project, () => api.restartProject(id), 'restarted');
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
      begin(id, 'save');
      try {
        if (Object.keys(others).length > 0) {
          await api.updateProject(id, others);
        }
        await api.stopProject(id);
        if (port !== undefined) {
          await api.updateProject(id, { port });
        }
      } catch (error) {
        await finish(id);
        return extractErrorMessage(error, '');
      }
      await runStart({ ...project, ...changes }, () => api.startProject(id), 'restarted');
      return null;
    },
    add: async (project) => {
      const known = new Set(state.projects.map((item) => item.id));
      await api.addProject(project);
      await reload();
      return state.projects.find((item) => !known.has(item.id))?.id ?? null;
    },
    remove: async (id) => {
      await api.deleteProject(id);
      await reload();
    },
    dismissProblem: (id) => put('problems', id, undefined),
    dismissWarnings: (id) => put('warnings', id, undefined),
  };
}
