import assert from 'node:assert/strict';
import test from 'node:test';
import { createBackgroundRunner, createProjectScope, DEFAULT_WAIT_CAP_MS } from '../src/project-scope.js';

test('scope survives turns and injects into calls', async () => {
  const scope = createProjectScope({ project: 'alpha', fn: 'build' });
  const tool = scope.wrap(async args => args);
  assert.deepEqual(await tool({}), { projectId: 'alpha', fn: 'build' });
  assert.equal((await tool({ text: 'x' })).projectId, 'alpha');
});

test('a different project is refused until the scope is changed', async () => {
  const scope = createProjectScope({ project: 'alpha' });
  const tool = scope.wrap(async args => args);
  assert.equal((await tool({ projectId: 'beta' })).code, 'scope_mismatch');
  scope.set({ project: 'beta' });
  assert.equal((await tool({ projectId: 'beta' })).projectId, 'beta');
});

test('default wait cap sits between 5 and 6 seconds', () => {
  assert.ok(DEFAULT_WAIT_CAP_MS >= 5000 && DEFAULT_WAIT_CAP_MS <= 6000);
});

test('fast work returns its result inside the cap', async () => {
  const runner = createBackgroundRunner({ waitCapMs: 200 });
  const out = await runner.run('Build', async () => 42);
  assert.equal(out.status, 'done');
  assert.equal(out.result, 42);
});

test('slow work returns at the cap and is spoken when idle', async () => {
  let idle = false; const said = [];
  const runner = createBackgroundRunner({ waitCapMs: 20, isIdle: () => idle, speak: t => said.push(t) });
  let finish;
  const out = await runner.run('Deploy', () => new Promise(resolve => { finish = resolve; }));
  assert.equal(out.status, 'running');
  finish(); await new Promise(r => setTimeout(r, 10));
  assert.equal(runner.pending, 1);
  assert.deepEqual(said, []);
  idle = true;
  assert.equal(runner.flush(), 1);
  assert.deepEqual(said, ['Deploy is finished.']);
});

test('failed slow work is reported as retryable', async () => {
  const said = [];
  const runner = createBackgroundRunner({ waitCapMs: 10, speak: t => said.push(t) });
  await runner.run('Sync', () => new Promise((_, reject) => setTimeout(() => reject(new Error('x')), 30)));
  await new Promise(r => setTimeout(r, 50));
  assert.match(said[0], /did not finish/);
});
