import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLocalServiceStore, shownService, stateOf, summaryOf } from '../src/state/localServices';
import { pass, timed } from './clock';
import { createFakeLocalServices } from './fakeLocalServices';

/** Opens the store on a controller, and notes what the window would show of each database. */
async function open({ ids = ['postgres', 'redis'], before } = {}) {
  const controller = createFakeLocalServices(...ids);
  before?.(controller);
  const store = createLocalServiceStore(controller.api);
  const seen = Object.fromEntries(ids.map((id) => [id, []]));
  const events = [];
  store.subscribe(() => {
    const local = store.getState();
    local.overview?.services.forEach((service) => {
      const state = stateOf(service, local);
      if (state !== seen[service.id][seen[service.id].length - 1]) {
        seen[service.id].push(state);
      }
    });
  });
  store.onEvent(({ type, service, message }) => events.push([type, service?.id, message].filter(Boolean).join(' ')));
  store.connect();
  await pass(200);
  return { ...controller, store, seen, events, summary: () => summaryOf(store.getState()) };
}

// ---------------------------------------------------------------- starting

timed('a start of a database shows one steady state, and a second click changes nothing', async () => {
  const { store, calls, seen, events } = await open();
  void store.start('postgres');
  assert.deepEqual(seen.postgres, ['stopped', 'starting'], 'before the controller says anything');
  void store.start('postgres');
  await pass(5_000);
  assert.deepEqual(seen, { postgres: ['stopped', 'starting', 'running'], redis: ['stopped'] });
  assert.deepEqual(calls, ['start postgres']);
  assert.deepEqual(events, []);
});

timed('a start that fails is reported once', async () => {
  const { store, plan, seen, events } = await open();
  // Long enough for the list to say "starting" in between.
  Object.assign(plan, { startMs: 3_000, startFails: true });
  void store.start('postgres');
  await pass(20_000);
  assert.deepEqual(seen.postgres, ['stopped', 'starting', 'error']);
  assert.deepEqual(events, ['start-failed postgres']);
  void store.start('postgres');
  await pass(20_000);
  assert.deepEqual(seen.postgres.slice(3), ['starting', 'error'], 'also when it had failed before');
  assert.deepEqual(events, ['start-failed postgres', 'start-failed postgres']);
});

timed('a start that fails long after its answer is reported too', async () => {
  const { store, plan, seen, events } = await open();
  Object.assign(plan, { startMs: 60_000, startFails: true });
  void store.start('postgres');
  await pass(40_000);
  assert.deepEqual([seen.postgres, events], [['stopped', 'starting'], []]);
  await pass(25_000);
  assert.deepEqual([seen.postgres, events], [['stopped', 'starting', 'error'], ['start-failed postgres']]);
});

timed('so is one that a project asked for, or the launch of the app', async () => {
  const { start, seen, events } = await open({ before: ({ find }) => (find('redis').state = 'starting') });
  void start('redis', { startMs: 3_000, startFails: true });
  await pass(10_000);
  assert.deepEqual(seen.redis, ['starting', 'error']);
  assert.deepEqual(events, ['start-failed redis']);
});

timed('a database that already runs or failed when the window opens is no news', async () => {
  const { events } = await open({
    before: ({ find }) => {
      find('postgres').state = 'error';
      find('redis').state = 'running';
    },
  });
  await pass(60_000);
  assert.deepEqual(events, []);
});

timed('with Start All, each database shows its result as soon as it is there', async () => {
  const { api, start, store, calls, seen } = await open({
    ids: ['postgres', 'mysql', 'redis'],
    before: ({ find }) => (find('redis').state = 'running'),
  });
  api.startAllLocalServices = async () => {
    calls.push('start all');
    await Promise.all([start('postgres', { startMs: 500 }), start('mysql', { startMs: 8_000 })]);
    return api.getLocalServices();
  };
  void store.startAll();
  await pass(3_000);
  assert.equal(seen.postgres[seen.postgres.length - 1], 'running');
  assert.equal(seen.mysql[seen.mysql.length - 1], 'starting');
  await pass(8_000);
  assert.deepEqual(seen, {
    postgres: ['stopped', 'starting', 'running'],
    mysql: ['stopped', 'starting', 'running'],
    redis: ['running'],
  });
  assert.deepEqual(calls, ['start all']);
});

timed('a request that the controller refuses says why, and leaves the state as it was', async () => {
  const { store, plan, seen, events } = await open();
  plan.refuses = 'DJAMP PRO is closing.';
  void store.start('postgres');
  await pass(3_000);
  assert.deepEqual(seen.postgres, ['stopped', 'starting', 'stopped']);
  assert.deepEqual(events, ['request-failed postgres DJAMP PRO is closing.']);
});

timed('a list that was asked for before a change does not undo it', async () => {
  const { store, plan, seen } = await open();
  plan.readMs = 5_000;
  void store.refresh();
  await pass(1_000);
  void store.change('postgres', { startOnLaunch: true });
  await pass(100);
  const shown = () => store.getState().overview.services[0].startOnLaunch;
  assert.equal(shown(), true);
  await pass(4_500);
  assert.equal(shown(), true, 'the old list has arrived meanwhile');
  assert.deepEqual(seen.postgres, ['stopped']);
});

// -------------------------------------------------------------- installing

timed('the end of an installation is reported once, whichever page is open', async () => {
  const { store, plan, events, summary } = await open();
  void store.install('redis');
  await pass(5_000);
  assert.deepEqual([events, summary()], [[], { kind: 'installing' }]);
  await pass(20_000);
  assert.deepEqual([events, summary()], [['installed redis'], { kind: 'off' }]);
  plan.installFails = true;
  void store.install('redis');
  await pass(30_000);
  assert.deepEqual(events, ['installed redis', 'install-failed redis']);
});

timed('an installation that was cancelled ends without a message', async () => {
  const { store, calls, events, summary } = await open();
  void store.install('redis');
  await pass(3_000);
  void store.cancelInstall('redis');
  await pass(20_000);
  assert.deepEqual(calls, ['install redis', 'cancel redis']);
  assert.deepEqual([events, summary()], [[], { kind: 'off' }]);
});

// ------------------------------------------------------------ what is shown

timed('the list is read often only while it is on screen or something is under way', async () => {
  const { store, plan, readCount } = await open();
  const readsIn = async (ms) => {
    const before = readCount();
    await pass(ms);
    return readCount() - before;
  };
  assert.ok((await readsIn(60_000)) <= 4);
  const leave = store.watch();
  assert.ok((await readsIn(60_000)) >= 14);
  leave();
  await pass(5_000);
  assert.ok((await readsIn(60_000)) <= 4);
  plan.startMs = 20_000;
  void store.start('postgres');
  assert.ok((await readsIn(20_000)) >= 18);
});

const overviewOf = (...services) => ({
  overview: { services: services.map((service, index) => ({ id: `${index}`, install: { running: false }, ...service })) },
  pending: {},
});

test('the sidebar asks for attention only when it matters', () => {
  const failed = (code, startOnLaunch = false) => ({ state: 'error', problem: { code }, startOnLaunch });
  const running = { state: 'running' };
  const kindOf = (...services) => summaryOf(overviewOf(...services)).kind;
  assert.equal(kindOf(running, failed('stopped_unexpectedly')), 'attention');
  assert.equal(kindOf(running, failed('start_failed')), 'attention');
  // Nobody uses this one, so its busy port or missing version bothers nobody.
  assert.equal(kindOf(running, failed('port_in_use')), 'on');
  assert.equal(kindOf(running, failed('port_in_use', true)), 'attention');
  assert.equal(kindOf({ state: 'not_installed' }, { state: 'stopped' }), 'off');
  assert.equal(kindOf(running, { state: 'starting' }), 'starting');
  assert.deepEqual(summaryOf(overviewOf(running, running, { state: 'stopped' })), { kind: 'on', count: 2 });
  assert.deepEqual(summaryOf({ overview: null, pending: {} }), { kind: 'unknown' });
});

test('the page that opens is the chosen database, or the first that is installed', () => {
  const local = overviewOf({ state: 'not_installed' }, { state: 'stopped' }, { state: 'running' });
  assert.equal(shownService(local, null).id, '1');
  assert.equal(shownService(local, '2').id, '2');
  assert.equal(shownService(overviewOf({ state: 'not_installed' }), null).id, '0');
  assert.equal(shownService({ overview: null, pending: {} }, null), undefined);
});
