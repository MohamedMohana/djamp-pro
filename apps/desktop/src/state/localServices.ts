import type { DjampApi } from '../services/api';
import type { LocalService, LocalServicesOverview, LocalServiceState } from '../types';
import { extractErrorMessage } from '../utils';
import { createPoller, type Poller } from './poller';

type LocalServicesApi = Pick<
  DjampApi,
  | 'getLocalServices'
  | 'startAllLocalServices'
  | 'stopAllLocalServices'
  | 'startLocalService'
  | 'stopLocalService'
  | 'updateLocalService'
  | 'installLocalService'
  | 'cancelLocalServiceInstall'
>;

/** A start or stop that the controller has not reported yet. */
interface Request {
  state: 'starting' | 'stopping';
  before: LocalServiceState;
}

export interface LocalServicesState {
  /** `null` until the controller has answered. */
  overview: LocalServicesOverview | null;
  /** Why the list could not be read the last time. */
  error: string | null;
  pending: Readonly<Record<string, Request | undefined>>;
}

export type LocalServiceEvent =
  | { type: 'install-failed' | 'start-failed'; service: LocalService }
  /** `before`: the service as it was during the install, which says what was missing. */
  | { type: 'installed'; service: LocalService; before: LocalService }
  /** The controller refused a request or did not answer it. */
  | { type: 'request-failed'; service?: LocalService; message: string };

export interface LocalServiceStore {
  getState: () => LocalServicesState;
  subscribe: (listener: () => void) => () => void;
  /** Reports how starts and installs ended, however long they took. */
  onEvent: (listener: (event: LocalServiceEvent) => void) => () => void;
  /** Starts polling; returns the function that ends it. */
  connect: () => () => void;
  /** Polls more often while the services are on screen; returns the function that ends it. */
  watch: () => () => void;
  refresh: () => Promise<void>;
  start: (id: string) => Promise<void>;
  stop: (id: string) => Promise<void>;
  startAll: () => Promise<void>;
  stopAll: () => Promise<void>;
  change: (id: string, changes: Parameters<DjampApi['updateLocalService']>[1]) => Promise<void>;
  install: (id: string) => Promise<void>;
  cancelInstall: (id: string) => Promise<void>;
}

/** While something is under way, while the services are on screen, and otherwise. */
const BUSY_POLL_MS = 1_000;
const WATCHED_POLL_MS = 4_000;
const POLL_MS = 15_000;

/** The state to show: what was just asked for counts before the controller reports it. */
export function stateOf(service: LocalService, { pending }: LocalServicesState): LocalServiceState {
  return pending[service.id]?.state ?? service.state;
}

export const isInstalled = ({ state }: LocalService) => state !== 'not_installed' && state !== 'installing';

const STARTABLE: readonly LocalServiceState[] = ['stopped', 'error'];
const STOPPABLE: readonly LocalServiceState[] = ['running', 'starting'];

const isUnderWay = ({ state, install }: LocalService) =>
  state === 'starting' || state === 'stopping' || install.running;

export function createLocalServiceStore(api: LocalServicesApi): LocalServiceStore {
  let state: LocalServicesState = { overview: null, error: null, pending: {} };
  let poller: Poller | null = null;
  let watchers = 0;
  /** Services whose start was asked for here and is not answered yet. */
  const asked = new Set<string>();
  const listeners = new Set<() => void>();
  const eventListeners = new Set<(event: LocalServiceEvent) => void>();

  const set = (patch: Partial<LocalServicesState>) => {
    state = { ...state, ...patch };
    listeners.forEach((listener) => listener());
  };

  const emit = (event: LocalServiceEvent) => {
    eventListeners.forEach((listener) => listener(event));
  };

  const find = (id: string) => state.overview?.services.find((service) => service.id === id);

  const show = (overview: LocalServicesOverview) => {
    const known = state.overview?.services ?? [];
    const pending = { ...state.pending };
    overview.services.forEach(({ id, state: now }) => {
      if (pending[id] && pending[id].before !== now) {
        delete pending[id];
      }
    });
    set({ overview, error: null, pending });

    overview.services.forEach((service) => {
      const before = known.find((item) => item.id === service.id);
      // A start can outlast its answer, or be the work of a project or of the app's launch.
      if (before?.state === 'starting' && service.state === 'error' && !asked.has(service.id)) {
        emit({ type: 'start-failed', service });
      }
      if (!before?.install.running || service.install.running) {
        return;
      }
      if (service.install.problem) {
        emit({ type: 'install-failed', service });
      } else if (service.install.formulas.length === 0) {
        emit({ type: 'installed', service, before });
      }
      // Otherwise the user cancelled it.
    });
  };

  /** Shows the answer to a request, unless a poll that began before it says something older. */
  const accept = (answer: LocalService | LocalServicesOverview) => {
    poller?.invalidate();
    if ('services' in answer) {
      show(answer);
    } else if (state.overview) {
      const services = state.overview.services.map((service) => (service.id === answer.id ? answer : service));
      show({ ...state.overview, services });
    }
  };

  const send = async (
    service: LocalService | undefined,
    request: () => Promise<LocalService | LocalServicesOverview | void>,
  ) => {
    try {
      const answer = await request();
      if (answer) {
        accept(answer);
      }
    } catch (error) {
      emit({ type: 'request-failed', service, message: extractErrorMessage(error, '') });
    }
  };

  /** Starts or stops services. Their new state shows at once, and each result as soon as it is there. */
  const operate = async (
    services: LocalService[],
    transition: Request['state'],
    request: () => Promise<LocalService | LocalServicesOverview>,
  ) => {
    const requests = new Map(services.map(({ id, state: before }) => [id, { state: transition, before }]));
    set({ pending: { ...state.pending, ...Object.fromEntries(requests) } });
    if (transition === 'starting') {
      requests.forEach((_, id) => asked.add(id));
    }
    void poller?.refresh();

    await send(services.length === 1 ? services[0] : undefined, request);

    const pending = { ...state.pending };
    requests.forEach((own, id) => {
      if (pending[id] === own) {
        delete pending[id];
      }
    });
    set({ pending });
    requests.forEach((_, id) => {
      const service = find(id);
      if (asked.delete(id) && service?.state === 'error') {
        emit({ type: 'start-failed', service });
      }
    });
    await refresh();
  };

  const refresh = async () => {
    poller?.invalidate();
    await poller?.refresh();
  };

  /** The services in one of these states that nothing was asked of yet. */
  const those = (...states: LocalServiceState[]) =>
    (state.overview?.services ?? []).filter(
      (service) => states.includes(service.state) && !state.pending[service.id],
    );
  const one = (id: string, ...states: LocalServiceState[]) => those(...states).filter((service) => service.id === id);

  /** Sends a request that is answered at once. */
  const ask = async (id: string, request: () => Promise<LocalService | void>) => {
    await send(find(id), request);
    await refresh();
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
        load: api.getLocalServices,
        onData: show,
        onError: (error) => {
          console.error('Failed to read the local services:', error);
          set({ error: extractErrorMessage(error, '') });
        },
        delay: (failures) => {
          if (failures > 0) {
            return Math.min(WATCHED_POLL_MS * failures, POLL_MS);
          }
          if (Object.keys(state.pending).length > 0 || state.overview?.services.some(isUnderWay)) {
            return BUSY_POLL_MS;
          }
          return watchers > 0 ? WATCHED_POLL_MS : POLL_MS;
        },
      });
      poller = own;
      return () => {
        own.stop();
        if (poller === own) {
          poller = null;
        }
      };
    },
    watch: () => {
      watchers += 1;
      void poller?.refresh();
      return () => {
        watchers -= 1;
      };
    },
    refresh,
    start: async (id) => {
      const services = one(id, ...STARTABLE);
      if (services.length > 0) {
        await operate(services, 'starting', () => api.startLocalService(id));
      }
    },
    stop: async (id) => {
      const services = one(id, ...STOPPABLE);
      if (services.length > 0) {
        await operate(services, 'stopping', () => api.stopLocalService(id));
      }
    },
    startAll: () => operate(those(...STARTABLE), 'starting', api.startAllLocalServices),
    stopAll: () => operate(those(...STOPPABLE), 'stopping', api.stopAllLocalServices),
    change: (id, changes) => ask(id, () => api.updateLocalService(id, changes)),
    install: (id) => ask(id, () => api.installLocalService(id)),
    cancelInstall: (id) => ask(id, () => api.cancelLocalServiceInstall(id)),
  };
}

/** The service whose page is open: the chosen one, or the first in the list. */
export function shownService({ overview }: LocalServicesState, chosenId: string | null): LocalService | undefined {
  const services = overview?.services ?? [];
  return services.find((service) => service.id === chosenId) ?? services.find(isInstalled) ?? services[0];
}

export type LocalServicesSummary =
  | { kind: 'unknown' | 'off' | 'installing' | 'starting' | 'attention' }
  | { kind: 'on'; count: number };

/** Problems the controller looks up by itself, also for a service that nobody uses. */
const CONDITIONS = new Set(['program_broken', 'data_version', 'data_unknown', 'port_in_use']);

/** All services in a word, for the sidebar. */
export function summaryOf(local: LocalServicesState): LocalServicesSummary {
  const services = local.overview?.services;
  if (!services) {
    return { kind: 'unknown' };
  }
  const states = services.map((service) => stateOf(service, local));
  const failed = services.some(
    ({ problem, startOnLaunch }, index) =>
      states[index] === 'error' && (startOnLaunch || !CONDITIONS.has(problem?.code ?? '')),
  );
  if (failed) {
    return { kind: 'attention' };
  }
  if (services.some((service) => service.install.running)) {
    return { kind: 'installing' };
  }
  if (states.includes('starting')) {
    return { kind: 'starting' };
  }
  const count = states.filter((value) => value === 'running').length;
  return count > 0 ? { kind: 'on', count } : { kind: 'off' };
}
