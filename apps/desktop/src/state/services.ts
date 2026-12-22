import type { DjampApi } from '../services/api';
import type { HelperStatus, ProxyStatus } from '../types';
import { createPoller, type Poller } from './poller';

type ServicesApi = Pick<DjampApi, 'getProxyStatus' | 'getHelperStatus' | 'checkRootCAStatus'>;

/** What the window knows about each service; `null` until it has answered. */
export interface ServicesState {
  proxy: ProxyStatus | null;
  helper: HelperStatus | null;
  rootCa: { installed: boolean; valid: boolean } | null;
}

export interface ServiceStore {
  getState: () => ServicesState;
  subscribe: (listener: () => void) => () => void;
  /** Starts polling; returns the function that ends it. */
  connect: () => () => void;
  refresh: () => Promise<void>;
}

const POLL_MS = 5_000;
/** The certificate check starts several system tools, so it runs far less often. */
const ROOT_CA_POLL_MS = 60_000;

export function createServiceStore(api: ServicesApi): ServiceStore {
  let state: ServicesState = { proxy: null, helper: null, rootCa: null };
  let pollers: Poller[] = [];
  const listeners = new Set<() => void>();

  const set = (patch: Partial<ServicesState>) => {
    state = { ...state, ...patch };
    listeners.forEach((listener) => listener());
  };

  const follow = <T>(load: () => Promise<T>, apply: (data: T) => void, interval: number) =>
    createPoller<T>({
      load,
      onData: apply,
      // The project list reports a lost controller; the last known status stays.
      onError: (error) => console.error('Failed to read a service status:', error),
      delay: (failures) => interval * Math.min(failures + 1, 4),
    });

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    connect: () => {
      const own = [
        follow(api.getProxyStatus, (proxy) => set({ proxy }), POLL_MS),
        follow(api.getHelperStatus, (helper) => set({ helper }), POLL_MS),
        follow(api.checkRootCAStatus, (rootCa) => set({ rootCa }), ROOT_CA_POLL_MS),
      ];
      pollers = own;
      return () => {
        own.forEach((poller) => poller.stop());
        if (pollers === own) {
          pollers = [];
        }
      };
    },
    refresh: async () => {
      pollers.forEach((poller) => poller.invalidate());
      await Promise.all(pollers.map((poller) => poller.refresh()));
    },
  };
}
