import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createRuntimeToolDispatcher,
  OPERATOR_TOOL_NAMES,
  readOperatorConfig,
} from '../app.js';

const okFetch = (log, body = {}) => async (url, init) => {
  log.push({ url, body: JSON.parse(init.body), headers: init.headers });
  return { ok: true, status: 200, json: async () => body };
};

test('runtime dispatcher is opt-in and disabled by default', async () => {
  const dispatcher = createRuntimeToolDispatcher({ project: 'alpha', fn: 'build' });
  assert.equal(dispatcher.enabled, false);
  assert.deepEqual(dispatcher.declarations, []);
  const res = await dispatcher.dispatch('log_friction', { text: 'slow start' });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'operator_tools_disabled');
});

test('readOperatorConfig parses env settings with 5500 ms default wait cap', () => {
  const defaults = readOperatorConfig({});
  assert.equal(defaults.enabled, false);
  assert.equal(defaults.waitCapMs, 5500);
  assert.deepEqual(defaults.machines, []);
  assert.deepEqual(defaults.authHeaders(), {});

  const configured = readOperatorConfig({
    OPERATOR_TOOLS_ENABLED: 'true',
    BRIDGE_URL: 'https://bridge.example.com',
    BRIDGE_TOKEN: 'secret-token',
    BACKGROUND_WAIT_CAP_MS: '6000',
    MACHINES: 'laptop, server',
  });
  assert.equal(configured.enabled, true);
  assert.equal(configured.bridgeUrl, 'https://bridge.example.com');
  assert.deepEqual(configured.authHeaders(), { authorization: 'Bearer secret-token' });
  assert.equal(configured.waitCapMs, 6000);
  assert.deepEqual(configured.machines, ['laptop', 'server']);
});

test('enabled dispatcher exposes and invokes all six operator tools through app.js', async () => {
  const log = [];
  const boundAlerts = [];
  const switched = [];
  let savedView = { alpha: { title: 'Alpha' } };

  const dispatcher = createRuntimeToolDispatcher({
    enabled: true,
    project: 'alpha',
    fn: 'build',
    bridgeUrl: 'https://bridge.example.com',
    fetchImpl: okFetch(log, { runId: 'run-42' }),
    alerts: { bind: (id, label) => boundAlerts.push([id, label]) },
    machines: ['laptop', 'server'],
    onMachine: machine => switched.push(machine),
    viewStore: {
      read: async () => savedView,
      write: async next => { savedView = next; },
    },
    getItems: async projectId => [
      { id: '1', title: `Blocked in ${projectId}`, detail: 'needs review', state: 'blocked' },
    ],
  });

  assert.deepEqual(dispatcher.declarations.map(d => d.name), OPERATOR_TOOL_NAMES);

  const brief = await dispatcher.dispatch('brief_me', {});
  assert.equal(brief.ok, true);
  assert.equal(brief.cards[0].title, 'Blocked in alpha');

  const parallel = await dispatcher.dispatch('dispatch_parallel', { tasks: ['lint', 'test'] });
  assert.equal(parallel.ok, true);
  assert.equal(parallel.runs.length, 2);
  assert.equal(boundAlerts.length, 2);

  const view = await dispatcher.dispatch('configure_project_view', { patch: { pinned: true, invalid: true } });
  assert.equal(view.ok, true);
  assert.deepEqual(view.view, { title: 'Alpha', pinned: true });

  const handoff = await dispatcher.dispatch('handoff_to_ide', { note: 'resume here' });
  assert.equal(handoff.ok, true);

  const friction = await dispatcher.dispatch('log_friction', { text: 'token rotated mid-call' });
  assert.equal(friction.ok, true);

  const machine = await dispatcher.dispatch('switch_machine', { machine: 'server' });
  assert.equal(machine.ok, true);
  assert.deepEqual(switched, ['server']);

  const unknown = await dispatcher.dispatch('does_not_exist', {});
  assert.equal(unknown.ok, false);
  assert.equal(unknown.code, 'unknown_tool');

  assert.equal(log[0].body.projectId, 'alpha');
  assert.equal(dispatcher.getScope().fn, 'build');
});

test('runtime dispatcher enforces active project scope across turns until changed', async () => {
  const seen = [];
  const dispatcher = createRuntimeToolDispatcher({
    enabled: true,
    project: 'alpha',
    fn: 'research',
    tools: {
      brief_me: async args => {
        seen.push({ projectId: args.projectId, fn: args.fn });
        return { ok: true, cards: [], seconds: 0, dropped: 0 };
      },
    },
  });

  const denied = await dispatcher.dispatch('brief_me', { projectId: 'beta' });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'scope_mismatch');
  assert.equal(seen.length, 0);

  dispatcher.setScope({ project: 'beta', fn: 'build' });
  assert.deepEqual(dispatcher.getScope(), { project: 'beta', fn: 'build' });

  const allowed = await dispatcher.dispatch('brief_me', {});
  assert.equal(allowed.ok, true);
  assert.deepEqual(seen, [{ projectId: 'beta', fn: 'build' }]);
});

test('runtime dispatcher applies wait cap and queues spoken updates until idle', async () => {
  let idle = false;
  let resolveSlow;
  const spoken = [];

  const dispatcher = createRuntimeToolDispatcher({
    enabled: true,
    project: 'alpha',
    fn: 'build',
    waitCapMs: 20,
    isIdle: () => idle,
    speak: text => spoken.push(text),
    getItems: () => new Promise(resolve => { resolveSlow = resolve; }),
  });

  const slow = await dispatcher.dispatch('brief_me', {});
  assert.equal(slow.ok, false);
  assert.equal(slow.status, 'running');
  assert.match(slow.speech, /running in the background/i);

  resolveSlow([{ id: '1', title: 'Done', detail: 'ready', state: 'done' }]);
  await new Promise(resolve => setTimeout(resolve, 15));

  assert.equal(dispatcher.pendingUpdates, 1);
  assert.deepEqual(spoken, []);

  idle = true;
  assert.equal(dispatcher.flushPending(), 1);
  assert.deepEqual(spoken, ['brief_me is finished.']);
});
