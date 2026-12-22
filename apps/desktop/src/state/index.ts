import { useSyncExternalStore } from 'react';
import { api } from '../services/api';
import type { Project, ProjectStatus } from '../types';
import { createProjectStore, type ProjectsState } from './projects';
import { createServiceStore, type ServicesState } from './services';
import {
  canEndStart,
  displayedStatus,
  mainAction,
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
  /** Starting, stopping or saving: no other action is possible, except to end a start. */
  busy: boolean;
  /** Stop would end the start that is under way. */
  canEndStart: boolean;
  /** Its process is there or on its way, but nothing answers yet. */
  silent: boolean;
  mainAction: 'start' | 'stop';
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
    busy: pending !== undefined || project.status === 'starting',
    canEndStart: canEndStart(project, pending),
    silent: status === 'starting' || (status === 'error' && action === 'stop'),
    mainAction: action,
    problem,
    warnings: state.warnings[project.id],
  };
}
