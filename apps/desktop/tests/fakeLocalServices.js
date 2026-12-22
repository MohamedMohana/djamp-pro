import { sleep } from './clock';

const HOST_PATIENCE = 25_000;

const newService = (id) => ({
  id,
  name: id.toUpperCase(),
  state: 'stopped',
  problem: null,
  startOnLaunch: false,
  install: { running: false, step: '', problem: null, formulas: [] },
});

/**
 * The habits of the real controller that the store of the databases has to cope
 * with (`routes.py` and `manager.py` in djamp_controller/local_services):
 *
 * - A start or stop answers when it is done, but after 25 seconds at the latest.
 * - A start that fails is no error of the call: the state says `error`.
 * - Every state can be read meanwhile, also what a project or the launch started.
 * - An installation runs in the background, and says only at its end how it went.
 *
 * `plan` says how starts and installations go, and can be changed while a test runs.
 */
export function createFakeLocalServices(...ids) {
  const services = ids.map(newService);
  /** Everything that was asked for, except the list. */
  const calls = [];
  const plan = { startMs: 1_000, startFails: false, installMs: 10_000, installFails: false, refuses: '', readMs: 50 };
  let reads = 0;

  const find = (id) => services.find((service) => service.id === id);
  const overview = () => structuredClone({ services, homebrew: { installed: true, url: '' } });

  /** What the controller does on its own, or for a call. */
  const start = async (id, { startMs, startFails } = plan) => {
    const service = find(id);
    Object.assign(service, { state: 'starting', problem: null });
    await sleep(startMs);
    if (service.state === 'starting') {
      Object.assign(service, startFails ? { state: 'error', problem: { code: 'start_failed' } } : { state: 'running' });
    }
  };

  const stop = async (id) => {
    find(id).state = 'stopping';
    await sleep(500);
    find(id).state = 'stopped';
  };

  const install = async ({ install: job }) => {
    await sleep(plan.installMs);
    if (job.running) {
      Object.assign(job, { running: false, step: '' }, plan.installFails ? { problem: { code: 'install_failed' } } : { formulas: [] });
    }
  };

  const answer = async (call, work, result) => {
    calls.push(call);
    if (plan.refuses) {
      await sleep(50);
      return Promise.reject(JSON.stringify({ detail: plan.refuses }));
    }
    await Promise.race([work(), sleep(HOST_PATIENCE)]);
    return structuredClone(result());
  };
  const idsIn = (...states) => services.filter(({ state }) => states.includes(state)).map(({ id }) => id);

  const api = {
    getLocalServices: async () => {
      reads += 1;
      const seen = overview();
      await sleep(plan.readMs);
      return seen;
    },
    startLocalService: (id) => answer(`start ${id}`, () => start(id), () => find(id)),
    stopLocalService: (id) => answer(`stop ${id}`, () => stop(id), () => find(id)),
    startAllLocalServices: () =>
      answer('start all', () => Promise.all(idsIn('stopped', 'error').map((id) => start(id))), overview),
    stopAllLocalServices: () => answer('stop all', () => Promise.all(idsIn('running').map(stop)), overview),
    updateLocalService: (id, changes) =>
      answer(`change ${id} ${JSON.stringify(changes)}`, async () => Object.assign(find(id), changes), () => find(id)),
    installLocalService: (id) =>
      answer(
        `install ${id}`,
        async () => {
          const service = find(id);
          Object.assign(service.install, { running: true, step: 'preparing', problem: null, formulas: [id] });
          void install(service);
        },
        () => find(id),
      ),
    cancelLocalServiceInstall: (id) =>
      answer(`cancel ${id}`, async () => Object.assign(find(id).install, { running: false, step: '' }), () => find(id)),
  };

  return { api, calls, plan, find, start, readCount: () => reads };
}
