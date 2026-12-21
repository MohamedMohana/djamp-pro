/** Waits on the clock of the test. */
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The host rejects with the controller's raw JSON answer. */
const refuse = (detail) => Promise.reject(JSON.stringify({ detail }));

/**
 * A controller with those habits of the real one that the project store has to
 * cope with (`_start_project` and `stop_project` in djamp_controller/main.py):
 *
 * - A project counts as running when anything answers on its port.
 * - Stopping a project ends whatever answers on its port.
 * - A start on a port that is in use gets an answer, not an error.
 * - A start answers only when it is done, and gives up when the project is stopped.
 * - The answer to a restart leaves out what its start said.
 *
 * `behaviour` can be changed while a test runs.
 */
export function createFakeController({ projects = [{ id: 'a', port: 8001 }], foreignPorts = [], ...behaviour } = {}) {
  /** Everything that was asked for, except the list of projects. */
  const calls = [];
  const registry = projects.map((project) => ({ name: project.id.toUpperCase(), status: 'stopped', ...project }));
  const processes = new Map();
  const foreign = new Set(foreignPorts);
  const starting = new Map();

  const find = (id) => registry.find((project) => project.id === id);
  const isOpen = (port) =>
    foreign.has(port) || [...processes.values()].some((process) => process.answers && process.port === port);

  const statusOf = ({ id, port }) => {
    if (starting.has(id)) {
      return 'starting';
    }
    if (isOpen(port)) {
      return 'running';
    }
    return processes.has(id) ? 'error' : 'stopped';
  };

  const end = ({ id, port }) => {
    foreign.delete(port);
    [...processes]
      .filter(([owner, process]) => owner === id || process.port === port)
      .forEach(([owner]) => processes.delete(owner));
  };

  const start = async (project, isWanted) => {
    if (processes.has(project.id) && isOpen(project.port)) {
      return { message: 'Project already running' };
    }
    processes.delete(project.id);
    if (isOpen(project.port)) {
      return {
        message: `Port ${project.port} is already in use. Stop the conflicting process or change project port.`,
      };
    }
    await sleep(behaviour.installMs ?? 1_000);
    if (!isWanted()) {
      return refuse('The project was stopped while it was starting.');
    }
    const { port } = project;
    processes.set(project.id, { port, answers: false });
    await sleep(behaviour.bootMs ?? 2_000);
    if (behaviour.startFails || !processes.has(project.id)) {
      processes.delete(project.id);
      return refuse(`Project failed to start. Recent logs:\n${behaviour.startFails}`);
    }
    processes.set(project.id, { port, answers: true });
    return {
      message: 'Project started',
      hosts: { success: true, output: '', error: '' },
      proxy: behaviour.proxyFails
        ? { success: false, output: '', error: '`caddy` was not found in PATH' }
        : { success: true, output: '', error: '' },
      certificateWarning: '',
      environment: behaviour.environment,
    };
  };

  const launch = async (id) => {
    if (starting.has(id)) {
      return { message: 'Project is already starting' };
    }
    const token = {};
    const isWanted = () => starting.get(id) === token;
    starting.set(id, token);
    try {
      return await start(find(id), isWanted);
    } finally {
      if (isWanted()) {
        starting.delete(id);
      }
    }
  };

  const api = {
    getProjects: async () => {
      await sleep(50);
      return behaviour.unreachable
        ? Promise.reject(behaviour.unreachable)
        : registry.map((project) => ({ ...project, status: statusOf(project) }));
    },
    addProject: async (project) => {
      calls.push('add');
      await sleep(200);
      registry.push({ id: 'new', status: 'stopped', ...project });
    },
    updateProject: async (id, updates) => {
      calls.push(`update ${id} ${JSON.stringify(updates)}`);
      await sleep(50);
      if (behaviour.updateFails) {
        return refuse(behaviour.updateFails);
      }
      Object.assign(find(id), updates);
    },
    deleteProject: async (id) => {
      const project = find(id);
      calls.push(`delete ${id}`);
      starting.delete(id);
      await sleep(100);
      end(project);
      registry.splice(registry.indexOf(project), 1);
    },
    startProject: (id) => {
      calls.push(`start ${id}`);
      return launch(id);
    },
    stopProject: async (id) => {
      const project = find(id);
      calls.push(`stop ${id} on ${project.port}`);
      starting.delete(id);
      await sleep(300);
      if (behaviour.stopFails) {
        return Promise.reject('request failed: connection closed');
      }
      end(project);
    },
    restartProject: async (id) => {
      calls.push(`restart ${id}`);
      await sleep(300);
      end(find(id));
      await launch(id);
    },
  };

  return { api, behaviour, calls, foreign, isOpen, find };
}
