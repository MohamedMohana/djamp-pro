import assert from 'node:assert/strict';
import { test } from 'node:test';
import { messages } from '../src/i18n';
import { createPoller } from '../src/state/poller';
import { createProjectStore } from '../src/state/projects';
import { canEndStart, displayedStatus, mainAction, startWarnings } from '../src/state/status';
import { pass, sleep, timed } from './clock';
import { createFakeController } from './fakeController';

/** Opens the store on a controller, and notes what the window would show of the first project. */
async function open(options) {
  const controller = createFakeController(options);
  const store = createProjectStore(controller.api);
  const seen = [];
  const events = [];
  const condition = (id = 'a') => {
    const { projects, pending, problems, warnings } = store.getState();
    const project = projects.find((item) => item.id === id);
    return {
      project,
      status: project && displayedStatus(project, pending[id], problems[id]),
      action: project && mainAction(project, problems[id]),
      canEndStart: Boolean(project) && canEndStart(project, pending[id]),
      problem: problems[id],
      warnings: warnings[id],
    };
  };
  store.subscribe(() => {
    const { status } = condition();
    if (status && status !== seen[seen.length - 1]) {
      seen.push(status);
    }
  });
  store.onEvent(({ type }) => events.push(type));
  store.connect();
  await pass(200);
  return { ...controller, store, seen, events, condition };
}

/** The same with a first project that runs. */
async function openRunning(options) {
  const window = await open(options);
  void window.store.start('a');
  await pass(9_000);
  assert.equal(window.condition().status, 'running');
  [window.calls, window.seen, window.events].forEach((list) => list.splice(0));
  return window;
}

/** Runs an action to its end and returns what it resolved with. */
async function resultOf(promise, ms = 9_000) {
  let result = 'not done';
  promise.then((value) => {
    result = value;
  });
  await pass(ms);
  return result;
}

const twoProjects = (port) => [{ id: 'a', port: 8001 }, { id: 'b', port }];

// ---------------------------------------------------------------- starting

timed('a start shows one steady status, and a second click changes nothing', async () => {
  const { store, calls, seen, events } = await open();
  void store.start('a');
  void store.start('a');
  await pass(8_000);
  assert.deepEqual(seen, ['stopped', 'starting', 'running']);
  assert.deepEqual(events, ['started']);
  assert.deepEqual(calls, ['start a']);
});

timed('a failed start keeps its reason after the controller forgot it', async () => {
  const { store, seen, events, condition } = await open({ startFails: 'ModuleNotFoundError' });
  void store.start('a');
  await pass(20_000);
  assert.deepEqual(seen, ['stopped', 'starting', 'error']);
  assert.deepEqual(events, ['start-failed']);
  assert.equal(condition().project.status, 'stopped');
  assert.match(condition().problem.message, /^Project failed to start.*ModuleNotFoundError/s);
  store.dismissProblem('a');
  assert.equal(condition().status, 'stopped');
});

timed('another program on the port is a problem, and Stop never ends it', async () => {
  const { store, foreign, events, condition } = await open({ foreignPorts: [8001] });
  void store.start('a');
  await pass(6_000);
  assert.deepEqual(events, ['start-failed']);
  assert.equal(condition().project.status, 'running', 'the controller only sees that the port answers');
  assert.deepEqual([condition().status, condition().action], ['error', 'start']);
  store.dismissProblem('a');
  await pass(3_000);
  assert.equal(condition().action, 'start', 'also after its notice was closed');
  foreign.clear();
  await pass(3_000);
  assert.equal(condition().problem, undefined);
});

timed('a start that takes longer than the host waits goes on', async () => {
  const { store, api, seen, events } = await open({ installMs: 60_000 });
  const { startProject } = api;
  api.startProject = async (id) => {
    void startProject(id);
    await sleep(45_000);
    return Promise.reject('request failed: operation timed out');
  };
  void store.start('a');
  await pass(50_000);
  assert.deepEqual(seen, ['stopped', 'starting']);
  await pass(20_000);
  assert.deepEqual(seen, ['stopped', 'starting', 'running']);
  assert.deepEqual(events, []);
});

timed('Stop ends a start, and the late answer of that start changes nothing', async () => {
  const { store, calls, seen, events, condition } = await open({ installMs: 20_000 });
  void store.start('a');
  void store.stop('a');
  await pass(100);
  assert.deepEqual(calls, ['start a'], 'not before the controller is known to be starting it');
  await pass(3_000);
  assert.equal(condition().canEndStart, true);
  void store.stop('a');
  void store.stop('a');
  await pass(30_000);
  assert.deepEqual(calls, ['start a', 'stop a on 8001']);
  assert.deepEqual(seen, ['stopped', 'starting', 'stopping', 'stopped']);
  assert.deepEqual(events, ['stopped']);
  assert.equal(condition().problem, undefined);
});

timed('a new start is not disturbed by the answer of the one that was stopped', async () => {
  const { store, seen, events } = await open({ installMs: 10_000 });
  void store.start('a');
  await pass(4_000);
  void store.stop('a');
  await pass(1_500);
  void store.start('a');
  await pass(7_000);
  assert.deepEqual(seen, ['stopped', 'starting', 'stopping', 'stopped', 'starting']);
  await pass(12_000);
  assert.equal(seen[seen.length - 1], 'running');
  assert.deepEqual(events, ['stopped', 'started']);
});

timed('deleting a project that is starting reports no failed start', async () => {
  const { store, events } = await open({ installMs: 10_000 });
  void store.start('a');
  await pass(4_000);
  void store.remove('a');
  await pass(15_000);
  assert.deepEqual(store.getState().projects, []);
  assert.deepEqual(events, []);
});

// ------------------------------------------------------ saving and restarting

timed('a new port is saved only after the project stopped on the old one', async () => {
  const { store, calls, seen, events } = await openRunning();
  assert.equal(await resultOf(store.save('a', { port: 8005, domain: 'x.test' }, true)), 'saved');
  assert.deepEqual(calls, ['update a {"domain":"x.test"}', 'stop a on 8001', 'update a {"port":8005}', 'start a']);
  assert.deepEqual(seen, ['starting', 'running']);
  assert.deepEqual(events, ['restarted']);
});

timed('a new port does not end the project that runs on the old one', async () => {
  const { store, calls, isOpen, condition } = await openRunning({ projects: twoProjects(8001) });
  assert.equal(await resultOf(store.save('b', { port: 8002, name: 'Second' }, true)), 'saved');
  assert.deepEqual(calls, ['update b {"port":8002,"name":"Second"}', 'start b']);
  assert.deepEqual([isOpen(8001), isOpen(8002)], [true, true]);
  assert.deepEqual([condition('a').status, condition('b').status], ['running', 'running']);
});

timed('a new port that another program has changes nothing, and Stop never ends that program', async () => {
  const { store, calls, find, isOpen, events, condition } = await openRunning({
    projects: twoProjects(8001),
    foreignPorts: [8002],
  });
  assert.equal(await resultOf(store.save('a', { port: 8002, name: 'First' }, true)), 'port-taken');
  assert.deepEqual([find('a').port, find('a').name], [8001, 'A']);
  assert.deepEqual([condition().status, condition().problem, events], ['running', undefined, []]);
  calls.length = 0;
  await resultOf(store.stop('a'));
  assert.deepEqual(calls, ['stop a on 8001']);
  assert.deepEqual([isOpen(8001), isOpen(8002)], [false, true]);
});

timed('a change the controller refuses never stops the project', async () => {
  const { store, calls, condition } = await openRunning({ updateFails: 'Invalid domain' });
  assert.deepEqual(await resultOf(store.save('a', { domain: 'bad domain' }, true)), { error: 'Invalid domain' });
  assert.deepEqual(calls, ['update a {"domain":"bad domain"}']);
  assert.equal(condition().status, 'running');
});

timed('Stop during Save and Restart keeps the changes', async () => {
  const { store, seen, events, condition } = await openRunning({ installMs: 5_000 });
  const saving = store.save('a', { domain: 'x.test' }, true);
  await pass(200);
  assert.equal(condition().canEndStart, false, 'not while it still stops');
  await pass(3_000);
  assert.equal(condition().canEndStart, true);
  void store.stop('a');
  assert.equal(await resultOf(saving), 'saved');
  assert.equal(condition().project.domain, 'x.test');
  assert.equal(seen[seen.length - 1], 'stopped');
  assert.deepEqual(events, ['stopped']);
});

timed('nothing is saved while something else is under way', async () => {
  const { store, calls } = await open();
  void store.start('a');
  assert.equal(await resultOf(store.save('a', { name: 'X' }, false), 1_000), 'busy');
  assert.deepEqual(calls, ['start a']);
});

timed('a restart uses one command, or two when only the start can tell whether a warning is over', async () => {
  const { store, behaviour, calls, events, condition } = await openRunning({ proxyFails: true });
  assert.match(condition().warnings.proxy, /caddy/);
  await resultOf(store.restart('a'));
  assert.deepEqual(calls, ['stop a on 8001', 'start a']);
  assert.match(condition().warnings.proxy, /caddy/, 'the reason is still known');
  behaviour.proxyFails = false;
  await resultOf(store.restart('a'));
  assert.equal(condition().warnings, undefined);
  calls.length = 0;
  await resultOf(store.restart('a'));
  assert.deepEqual(calls, ['restart a']);
  assert.deepEqual(events, ['restarted', 'restarted', 'restarted']);
});

timed('a restart that cannot stop the project does not start it', async () => {
  const { store, behaviour, calls, events, condition } = await openRunning({ proxyFails: true });
  behaviour.stopFails = true;
  await resultOf(store.restart('a'));
  assert.deepEqual(calls, ['stop a on 8001']);
  assert.deepEqual(events, ['stop-failed']);
  assert.deepEqual([condition().problem.kind, condition().status], ['stop', 'running']);
});

timed('a project deleted during a restart is not started again', async () => {
  const { store, calls } = await openRunning({ proxyFails: true });
  void store.restart('a');
  await pass(100);
  void store.remove('a');
  await pass(6_000);
  assert.deepEqual(calls, ['stop a on 8001', 'delete a']);
});

// ----------------------------------------------------------- what a start says

timed('a proxy that works again ends the warning of every project', async () => {
  const { store, behaviour, condition } = await openRunning({ projects: twoProjects(8002), proxyFails: true });
  assert.notEqual(condition('a').warnings.proxy, undefined);
  behaviour.proxyFails = false;
  await resultOf(store.start('b'));
  assert.equal(condition('a').warnings.proxy, undefined);
});

test('packages are only news when a start installed something', () => {
  const environment = {
    created: true,
    python: '3.12',
    source: 'requirements.txt',
    packages: 3,
    added: ['pillow'],
    notRecognized: [],
  };
  assert.deepEqual(startWarnings({ environment }).added, {
    names: ['pillow'],
    file: 'requirements.txt',
    uvAdd: false,
    hasList: true,
  });
  assert.equal(startWarnings({ environment: { ...environment, created: false } }), undefined);
  assert.equal(startWarnings({ environment: { ...environment, added: [] } }), undefined);
});

test('missing packages belong in the list the project has, never in a new one beside it', () => {
  const placeFor = (source) => {
    const environment = { created: true, python: '3.12', source, packages: 3, added: ['pillow'], notRecognized: ['billing'] };
    const { added, modules } = startWarnings({ environment });
    assert.deepEqual([added.file, added.uvAdd], [modules.file, modules.uvAdd]);
    return [added.file, added.hasList, added.uvAdd];
  };
  for (const file of ['requirements.txt', 'backend/requirements.txt', 'requirements/local.txt', 'pyproject.toml', 'Pipfile', 'environment.yml']) {
    assert.deepEqual(placeFor(file), [file, true, false]);
  }
  // An empty source comes from a record saved after a build that was interrupted.
  for (const source of ['code', 'conda environment web', 'venv folder', '']) {
    assert.deepEqual(placeFor(source), ['requirements.txt', false, false]);
  }
  // What uv.lock does not say is not installed, and only uv writes that file.
  assert.deepEqual(placeFor('uv.lock'), ['pyproject.toml', true, true]);
  assert.deepEqual(placeFor('backend/uv.lock'), ['backend/pyproject.toml', true, true]);
});

test('a uv project is told to use uv add, and in which folder', () => {
  for (const { notices } of Object.values(messages)) {
    for (const text of [notices.modulesUv(['billing'], 'backend/pyproject.toml'), notices.addedUv(['pillow'], 'backend/pyproject.toml')]) {
      assert.match(text, /uv add/);
      assert.match(text, /backend\/pyproject\.toml/);
    }
  }
});

test('an environment without a noted source is based on the code of the project', () => {
  const summary = (source) => Object.values(messages).map(({ toasts }) => toasts.environment({ python: '3.12', packages: 9, source }));
  assert.deepEqual(summary(''), summary('code'));
  assert.notDeepEqual(summary('uv.lock'), summary('code'));
});

test('what the window knows from elsewhere is no warning of a start', () => {
  const ok = { success: true, output: '', error: '' };
  const helper = 'DJAMP Helper is not installed/running. Install it from Settings.';
  assert.equal(startWarnings({ certificateWarning: 'DJAMP PRO Root CA is not trusted yet.' }), undefined);
  assert.equal(startWarnings({ proxy: { ...ok, warning: helper } }), undefined);
  assert.equal(startWarnings({ certificateWarning: 'Certificate setup failed.' }).certificate, 'Certificate setup failed.');
  assert.equal(startWarnings({ proxy: { ...ok, warning: 'failed to bind 127.0.0.1:80' } }).ports, 'failed to bind 127.0.0.1:80');
});

// -------------------------------------------------------------- the connection

timed('the last known list stays while the controller does not answer', async () => {
  const { store, behaviour } = await open({ unreachable: 'controller not found; looked for /x' });
  const phase = () => store.getState().connection.phase;
  assert.deepEqual(store.getState().connection, { phase: 'failed', error: 'controller not found; looked for /x' });
  store.retry();
  assert.equal(phase(), 'starting');
  behaviour.unreachable = '';
  await pass(16_000);
  assert.equal(phase(), 'ready');
  behaviour.unreachable = 'request failed: connection refused';
  await pass(3_000);
  assert.equal(phase(), 'lost');
  assert.equal(store.getState().projects.length, 1);
});

timed('calls never overlap, and an answer from before a change is dropped', async () => {
  const answers = [];
  let active = 0;
  let most = 0;
  let count = 0;
  const poller = createPoller({
    load: async () => {
      active += 1;
      most = Math.max(most, active);
      count += 1;
      const answer = count;
      await sleep(5_000);
      active -= 1;
      return answer;
    },
    onData: (answer) => answers.push(answer),
    onError: () => undefined,
    delay: () => 2_000,
  });
  await pass(1_000);
  poller.invalidate();
  assert.equal(await resultOf(poller.refresh().then(() => 'done'), 4_100), 'not done');
  assert.deepEqual(answers, []);
  await pass(5_200);
  assert.deepEqual(answers, [2]);
  await pass(20_000);
  assert.equal(most, 1);
  poller.stop();
  const before = count;
  await pass(20_000);
  assert.equal(count, before);
});
