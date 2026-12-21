import { useSyncExternalStore } from 'react';
import { api } from '../services/api';
import { createProjectStore, type ProjectsState } from './projects';
import { createServiceStore, type ServicesState } from './services';

export const projectStore = createProjectStore(api);
export const serviceStore = createServiceStore(api);

export function useProjects(): ProjectsState {
  return useSyncExternalStore(projectStore.subscribe, projectStore.getState);
}

export function useServices(): ServicesState {
  return useSyncExternalStore(serviceStore.subscribe, serviceStore.getState);
}
