import assert from 'node:assert/strict';
import test from 'node:test';
import { buildBriefDeck, createOperatorTools, operatorToolDeclarations } from '../src/operator-tools.js';

const okFetch = (log, body = {}) => async (url, init) => {
  log.push([url, JSON.parse(init.body)]);
  return { ok: true, status: 200, json: async () => body };
};

test('brief deck fits 90 seconds, orders by urgency and adds three taps', () => {
  const items = Array.from({ length: 40 }, (_, i) => ({
    id: i, title: `Item number ${i}`, detail: 'word '.repeat(20), state: i === 39 ? 'blocked' : 'done',
  }));
  const deck = buildBriefDeck(items);
  assert.ok(deck.seconds <= 90);
  assert.equal(deck.cards[0].id, '39');
  assert.deepEqual(deck.cards[0].actions.map(a => a.action), ['retry', 'approve', 'open']);
  assert.ok(deck.dropped > 0);
});

test('dispatch_parallel fans out and binds completion alerts', async () => {
  const log = []; const bound = [];
  const tools = createOperatorTools({
    bridgeUrl: 'https://bridge.example.com/', fetchImpl: okFetch(log, { runId: 'r9' }),
    alerts: { bind: (id, label) => bound.push([id, label]) },
  });
  const result = await tools.dispatch_parallel({ projectId: 'p1', tasks: ['a', 'b'] });
  assert.equal(result.runs.length, 2);
  assert.equal(bound.length, 2);
  assert.equal(log[0][0], 'https://bridge.example.com/dispatch');
  assert.equal((await tools.dispatch_parallel({ tasks: [] })).code, 'invalid_tasks');
});

test('dispatch_parallel reports partial failure', async () => {
  let n = 0;
  const tools = createOperatorTools({
    bridgeUrl: 'https://b.example.com',
    fetchImpl: async () => (++n === 1 ? { ok: false, status: 500, json: async () => ({}) } : { ok: true, json: async () => ({ runId: 'x' }) }),
  });
  const result = await tools.dispatch_parallel({ tasks: ['a', 'b'] });
  assert.equal(result.runs.length, 1);
  assert.equal(result.failed, 1);
});

test('configure_project_view only writes allowed keys', async () => {
  let saved = { p1: { title: 'Old' } };
  const tools = createOperatorTools({ viewStore: { read: async () => saved, write: async v => { saved = v; } } });
  const result = await tools.configure_project_view({ projectId: 'p1', patch: { pinned: true, evil: 1 } });
  assert.deepEqual(result.view, { title: 'Old', pinned: true });
  assert.equal((await tools.configure_project_view({ projectId: 'p1', patch: { evil: 1 } })).code, 'invalid_patch');
});

test('handoff, friction and machine switch', async () => {
  const log = []; const switched = [];
  const tools = createOperatorTools({
    bridgeUrl: 'https://b.example.com', fetchImpl: okFetch(log), machines: ['laptop', 'server'], onMachine: m => switched.push(m),
  });
  assert.equal((await tools.handoff_to_ide({ projectId: 'p1', note: 'pick up' })).ok, true);
  assert.equal((await tools.log_friction({ text: '' })).code, 'invalid_text');
  assert.equal((await tools.log_friction({ text: 'slow' })).ok, true);
  assert.equal((await tools.switch_machine({ machine: 'nope' })).code, 'unknown_machine');
  assert.equal((await tools.switch_machine({ machine: 'server' })).ok, true);
  assert.equal(tools.activeMachine, 'server');
  assert.deepEqual(switched, ['server']);
});

test('unconfigured bridge fails cleanly', async () => {
  assert.equal((await createOperatorTools().log_friction({ text: 'x' })).code, 'not_configured');
});

test('six declarations are exposed', () => {
  assert.deepEqual(operatorToolDeclarations().map(d => d.name),
    ['brief_me', 'dispatch_parallel', 'configure_project_view', 'handoff_to_ide', 'log_friction', 'switch_machine']);
});
