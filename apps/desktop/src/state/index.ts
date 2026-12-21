import { useSyncExternalStore } from 'react';
import { api } from '../services/api';
import type { Project, ProjectStatus } from '../types';
import { createProjectStore, type ProjectsState } from './projects';
import { createServiceStore, type ServicesState } from './services';
import {
  displayedStatus,
  mainAction,
  type PendingAction,
  type ProjectProblem,
  type StartWarnings,
} from './status';

export const projectStore = createProjectStore(api);
export const serviceStore = createServiceStore(api);

export function useProjects(): ProjectsState {
  return useSyncExternalStore(projectStore.subscribe, projectStore.getState);
}

export function useServices(): ServicesState {
  return useSyncExternalStore(serviceStore.subscribe, serviceStore.getState);
}

/** Everything the window shows about how one project is doing. */
export interface ProjectCondition {
  status: ProjectStatus;
  /** Starting, stopping or saving: no other action is possible. */
  busy: boolean;
  /** Its process is there or on its way, but nothing answers yet. */
  silent: boolean;
  mainAction: 'start' | 'stop';
  pending?: PendingAction;
  problem?: ProjectProblem;
  warnings?: StartWarnings;
}

export function conditionOf(state: ProjectsState, project: Project): ProjectCondition {
  const pending = state.pending[project.id];
  const problem = state.problems[project.id];
  const status = displayedStatus(project, pending, problem);
  const action = mainAction(project, problem);
  return {
    status,
    busy: pending !== undefined,
    silent: status === 'starting' || (status === 'error' && action === 'stop'),
    mainAction: action,
    pending,
    problem,
    warnings: state.warnings[project.id],
  };
}
