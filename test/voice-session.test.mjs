import test from 'node:test';
import assert from 'node:assert/strict';
import { LiveVoiceSession, createTokenPool } from '../src/voice-session.js';

test('createTokenPool serves warm token immediately and replenishes in background', async () => {
  let seq = 0;
  let clock = 1000;
  const pool = createTokenPool({
    ttlMs: 5000,
    now: () => clock,
    fetchToken: async () => ({ conversationToken: `tok-${++seq}`, callRef: `ref-${seq}` }),
  });

  assert.equal(pool.hasWarmToken(), false);
  await pool.replenish();
  assert.equal(pool.hasWarmToken(), true);

  const first = await pool.take();
  assert.equal(first.conversationToken, 'tok-1');
  // Background replenish populates tok-2
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(pool.hasWarmToken(), true);

  // Expire tok-2 and verify fresh fetch
  clock += 6000;
  assert.equal(pool.hasWarmToken(), false);
  const afterExpiry = await pool.take();
  assert.equal(afterExpiry.conversationToken, 'tok-3');
});

test('LiveVoiceSession prefetch eliminates cold fetch on start and respects TTL', async () => {
  let fetches = 0;
  let clock = 10_000;
  const fakeFetch = async () => {
    fetches += 1;
    return {
      ok: true,
      status: 200,
      json: async () => ({
        conversationToken: `webrtc-token-${fetches}`,
        callRef: `call-${fetches}`,
        dynamicVariables: { app: 'build' },
      }),
    };
  };

  let startedToken = '';
  const FakeConversation = {
    async startSession(opts) {
      startedToken = opts.conversationToken;
      return {
        sendUserMessage() {},
        async endSession() { opts.onDisconnect?.(); },
      };
    },
  };

  let disconnected = false;
  const session = new LiveVoiceSession({
    fetchImpl: fakeFetch,
    prefetchTtlMs: 4000,
    now: () => clock,
    onDisconnect: () => { disconnected = true; },
  });

  await session.prefetch({ app: 'build', title: 'Workspace' });
  assert.equal(fetches, 1);

  await session.start({ Conversation: FakeConversation, app: 'build', title: 'Workspace' });
  assert.equal(fetches, 1, 'start() should consume prefetched session without refetching');
  assert.equal(startedToken, 'webrtc-token-1');
  assert.equal(session.connected, true);

  await session.stop();
  assert.equal(session.connected, false);
  assert.equal(disconnected, true);

  // Prefetch again, advance past TTL, and verify start() fetches fresh
  await session.prefetch({ app: 'build', title: 'Workspace' });
  assert.equal(fetches, 2);
  clock += 5000;
  await session.start({ Conversation: FakeConversation, app: 'build', title: 'Workspace' });
  assert.equal(fetches, 3);
  assert.equal(startedToken, 'webrtc-token-3');
  await session.stop();
});
