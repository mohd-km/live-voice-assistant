import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GeminiLiveSession,
  LiveVoiceSession,
  createEphemeralTokenPool,
  createAudioPipeline,
  INPUT_SAMPLE_RATE,
  OUTPUT_SAMPLE_RATE,
  float32ToPcm16,
  pcm16ToFloat32,
  resampleLinear,
  encodePcm16Base64,
  decodePcm16Base64,
  createRealtimeAudioChunk,
  extractServerAudioChunks,
} from '../src/voice-session.js';

function createMockWebSocketClass({ failOnConnect = false } = {}) {
  const instances = [];
  class MockWebSocket {
    constructor(url) {
      this.url = url;
      this.sent = [];
      this.closed = false;
      this._listeners = new Map();
      instances.push(this);
      queueMicrotask(() => {
        if (failOnConnect) {
          this._emit('error', new Error('Simulated WS handshake failure'));
        } else {
          this._emit('open', {});
        }
      });
    }
    addEventListener(type, fn, opts = {}) {
      const list = this._listeners.get(type) || [];
      list.push({ fn, once: Boolean(opts.once) });
      this._listeners.set(type, list);
    }
    _emit(type, payload) {
      const list = this._listeners.get(type) || [];
      const keep = [];
      for (const item of list) {
        item.fn(payload);
        if (!item.once) keep.push(item);
      }
      this._listeners.set(type, keep);
    }
    send(data) {
      this.sent.push(JSON.parse(data));
    }
    receiveServerMessage(obj) {
      this._emit('message', { data: JSON.stringify(obj) });
    }
    close() {
      this.closed = true;
      this._emit('close', {});
    }
  }
  return { MockWebSocket, instances };
}

test('PCM 16kHz input and 24kHz output framing, resampling, and base64 roundtrip', () => {
  assert.equal(INPUT_SAMPLE_RATE, 16000);
  assert.equal(OUTPUT_SAMPLE_RATE, 24000);

  const inputFloats = new Float32Array([-1, -0.5, 0, 0.5, 1]);
  const pcm16 = float32ToPcm16(inputFloats);
  assert.equal(pcm16[0], -32768);
  assert.equal(pcm16[2], 0);
  assert.equal(pcm16[4], 32767);

  const roundtrip = pcm16ToFloat32(pcm16);
  assert.ok(Math.abs(roundtrip[0] - (-1)) < 0.001);
  assert.ok(Math.abs(roundtrip[4] - 1) < 0.001);

  const resampled = resampleLinear(new Float32Array(480), 48000, 16000);
  assert.equal(resampled.length, 160);

  const b64 = encodePcm16Base64(pcm16);
  const decoded = decodePcm16Base64(b64);
  assert.deepEqual([...decoded], [...pcm16]);

  const chunk = createRealtimeAudioChunk(pcm16, { sampleRate: INPUT_SAMPLE_RATE });
  assert.equal(chunk.realtimeInput.mediaChunks[0].mimeType, 'audio/pcm;rate=16000');
  assert.equal(chunk.realtimeInput.mediaChunks[0].data, b64);

  const serverAudio = new Int16Array([1000, -1000, 2000, -2000]);
  const parsed = extractServerAudioChunks({
    serverContent: {
      interrupted: true,
      turnComplete: false,
      modelTurn: {
        parts: [
          { inlineData: { mimeType: 'audio/pcm;rate=24000', data: encodePcm16Base64(serverAudio) } },
          { text: 'Hello from Gemini Live' },
        ],
      },
    },
  });
  assert.equal(parsed.sampleRate, 24000);
  assert.equal(parsed.interrupted, true);
  assert.equal(parsed.turnComplete, false);
  assert.equal(parsed.audioChunks.length, 1);
  assert.deepEqual([...parsed.audioChunks[0]], [...serverAudio]);
  assert.deepEqual(parsed.textParts, ['Hello from Gemini Live']);
});

test('2-token ephemeral pool prefetches 2 slots, rotates on take, refreshes margin, and prunes expired', async () => {
  let seq = 0;
  let clock = 10_000;
  const pool = createEphemeralTokenPool({
    size: 2,
    ttlMs: 60_000,
    refreshMarginMs: 10_000,
    now: () => clock,
    fetchToken: async () => ({ token: `eph-${++seq}` }),
  });

  await pool.warm();
  assert.equal(pool.stats().capacity, 2);
  assert.equal(pool.stats().available, 2);

  const t1 = await pool.take();
  assert.equal(t1.token, 'eph-1');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(pool.stats().available, 2, 'pool replenishes back to 2 standing tokens');
  assert.equal(pool.stats().consumed, 1);

  // Advance into refresh margin (55s into 60s TTL) and rotate
  clock += 55_000;
  const rot = await pool.rotate();
  assert.equal(rot.dropped, 2);
  assert.equal(pool.stats().available, 2);
  assert.equal(pool.stats().rotated, 2);

  // Advance past full TTL (65s) and verify expired tokens are pruned and fresh token is minted
  clock += 65_000;
  assert.equal(pool.hasWarmToken(), false);
  assert.equal(pool.stats().expired, 2);
  const tFresh = await pool.take();
  assert.ok(tFresh.token.startsWith('eph-'));
});

test('AudioWorkletNode pipeline captures 16kHz PCM, plays 24kHz PCM, and flushes on barge-in', async () => {
  const captured = [];
  let workletPort = null;
  let stoppedSources = 0;

  class FakeAudioWorkletNode {
    constructor(ac, name) {
      this.name = name;
      this.port = { onmessage: null };
      workletPort = this.port;
    }
    disconnect() {}
  }

  const fakeAudioContext = {
    sampleRate: 48000,
    currentTime: 1.0,
    state: 'running',
    destination: {},
    audioWorklet: {
      added: [],
      async addModule(url) { this.added.push(url); },
    },
    createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
    createBuffer: (ch, len, rate) => ({
      numberOfChannels: ch,
      length: len,
      sampleRate: rate,
      data: new Float32Array(len),
      copyToChannel(src) { this.data.set(src); },
    }),
    createBufferSource: () => ({
      buffer: null,
      connect() {},
      start(t) { this.startedAt = t; },
      stop() { stoppedSources += 1; },
      onended: null,
    }),
  };

  const pipeline = createAudioPipeline({
    audioContext: fakeAudioContext,
    AudioWorkletNodeImpl: FakeAudioWorkletNode,
    mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) },
    workletModuleUrl: '/worklets/pcm16.js',
    onPcmFrame: (pcm16, meta) => captured.push({ pcm16, meta }),
  });

  const info = await pipeline.startCapture();
  assert.equal(info.mode, 'audio-worklet');
  assert.equal(pipeline.getMode(), 'audio-worklet');
  assert.equal(fakeAudioContext.audioWorklet.added[0], '/worklets/pcm16.js');

  // Simulate 48kHz worklet frame -> resampled to 16kHz PCM16
  workletPort.onmessage({ data: new Float32Array(480).fill(0.5) });
  assert.equal(captured.length, 1);
  assert.equal(captured[0].meta.sampleRate, 16000);
  assert.equal(captured[0].pcm16.length, 160);

  // Schedule 24kHz playback and flush on barge-in
  const playRes = pipeline.enqueuePlayback(new Int16Array(2400));
  assert.equal(playRes.scheduled, true);
  assert.ok(Math.abs(playRes.durationSec - 0.1) < 0.001);
  pipeline.flushPlayback();
  assert.equal(stoppedSources, 1);

  await pipeline.stop();
  assert.equal(pipeline.getMode(), 'idle');
});

test('Audio pipeline falls back cleanly to ScriptProcessor when AudioWorkletNode is unavailable', async () => {
  const captured = [];
  let processorRef = null;

  const fakeAudioContext = {
    sampleRate: 16000,
    currentTime: 0,
    state: 'running',
    destination: {},
    createScriptProcessor: () => {
      processorRef = { onaudioprocess: null, connect() {}, disconnect() {} };
      return processorRef;
    },
    createMediaStreamSource: () => ({ connect() {}, disconnect() {} }),
  };

  const pipeline = createAudioPipeline({
    audioContext: fakeAudioContext,
    AudioWorkletNodeImpl: undefined,
    mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop() {} }] }) },
    onPcmFrame: (pcm16) => captured.push(pcm16),
  });

  const info = await pipeline.startCapture();
  assert.equal(info.mode, 'fallback');
  processorRef.onaudioprocess({
    inputBuffer: { getChannelData: () => new Float32Array(320).fill(0.25) },
  });
  assert.equal(captured.length, 1);
  assert.equal(captured[0].length, 320);
  await pipeline.stop();
});

test('GeminiLiveSession connects with BidiGenerateContent setup, streams 16kHz/24kHz PCM, and handles barge-in', async () => {
  let tokenFetches = 0;
  const { MockWebSocket, instances } = createMockWebSocketClass();
  const receivedAudio = [];
  let interruptedCount = 0;
  const modes = [];

  const session = new GeminiLiveSession({
    wsEndpoint: 'wss://example.test/bidi',
    model: 'models/gemini-live-custom',
    setup: { generationConfig: { temperature: 0.4 } },
    WebSocketImpl: MockWebSocket,
    fetchImpl: async () => {
      tokenFetches += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({ token: `gem-tok-${tokenFetches}` }),
      };
    },
    onMode: (m) => modes.push(m),
    onAudio: (pcm, meta) => receivedAudio.push({ pcm, meta }),
    onInterrupted: () => { interruptedCount += 1; },
  });

  const startInfo = await session.start({ contextKey: 'build:repo', mode: 'specialist' });
  assert.equal(startInfo.provider, 'gemini-live');
  assert.equal(session.connected, true);
  assert.equal(instances.length, 1);

  const ws = instances[0];
  assert.ok(ws.url.startsWith('wss://example.test/bidi?access_token=gem-tok-1'));
  assert.equal(ws.sent[0].setup.model, 'models/gemini-live-custom');
  assert.deepEqual(ws.sent[0].setup.generationConfig.responseModalities, ['AUDIO']);
  assert.equal(ws.sent[0].setup.generationConfig.temperature, 0.4);

  // Send 16kHz PCM frame
  session.sendAudioFrame(new Int16Array([100, 200, 300]));
  assert.equal(ws.sent[1].realtimeInput.mediaChunks[0].mimeType, 'audio/pcm;rate=16000');

  // Receive 24kHz PCM audio chunk from server
  const outPcm = new Int16Array([500, -500, 1000, -1000]);
  ws.receiveServerMessage({
    serverContent: {
      modelTurn: {
        parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: encodePcm16Base64(outPcm) } }],
      },
    },
  });
  assert.equal(receivedAudio.length, 1);
  assert.equal(receivedAudio[0].meta.sampleRate, 24000);
  assert.deepEqual([...receivedAudio[0].pcm], [...outPcm]);

  // Simulate server barge-in interruption
  ws.receiveServerMessage({ serverContent: { interrupted: true } });
  assert.equal(interruptedCount, 1);
  assert.equal(modes.at(-1), 'listening');

  await session.stop();
  assert.equal(session.connected, false);
});

test('LiveVoiceSession fails over automatically from Gemini Live primary to ElevenLabs WebRTC fallback', async () => {
  const { MockWebSocket } = createMockWebSocketClass({ failOnConnect: true });
  const failovers = [];
  let elevenLabsStarted = false;

  const FakeConversation = {
    async startSession(opts) {
      elevenLabsStarted = true;
      return {
        sendContextualUpdate() {},
        sendUserMessage() {},
        async endSession() { opts.onDisconnect?.(); },
      };
    },
  };

  const session = new LiveVoiceSession({
    provider: 'gemini-live',
    autoFallback: true,
    fetchImpl: async (url) => ({
      ok: true,
      status: 200,
      json: async () => (String(url).includes('gemini')
        ? { token: 'gem-fail-tok' }
        : { conversationToken: 'el-fallback-tok', callRef: 'call-fb-1' }),
    }),
    gemini: { WebSocketImpl: MockWebSocket },
    onProviderFailover: (ev) => failovers.push(ev),
  });

  const started = await session.start({
    Conversation: FakeConversation,
    contextKey: 'research:brief',
    app: 'research',
  });

  assert.equal(started.provider, 'elevenlabs');
  assert.equal(session.activeProvider, 'elevenlabs');
  assert.equal(elevenLabsStarted, true);
  assert.equal(failovers.length, 1);
  assert.equal(failovers[0].from, 'gemini-live');
  assert.equal(failovers[0].to, 'elevenlabs');

  await session.stop();
});

test('pointerdown context-keyed prefetch caches per contextKey and serves warm start without cold fetch', async () => {
  let fetchCount = 0;
  const prefetchEvents = [];
  const { MockWebSocket } = createMockWebSocketClass();

  const listeners = new Map();
  const fakeButton = {
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
    triggerPointerdown() { listeners.get('pointerdown')?.(); },
  };

  let activeCtx = { contextKey: 'build:deploy', app: 'build', tab: 'deployments' };

  const session = new GeminiLiveSession({
    WebSocketImpl: MockWebSocket,
    fetchImpl: async () => {
      fetchCount += 1;
      return { ok: true, status: 200, json: async () => ({ token: `tok-${fetchCount}` }) };
    },
    onPrefetch: (ev) => prefetchEvents.push(ev),
  });

  const unbind = session.bindPointerdownPrefetch(fakeButton, () => activeCtx);
  fakeButton.triggerPointerdown();
  await new Promise((r) => setTimeout(r, 15));

  // Pool of 2 warmed on first pointerdown
  assert.equal(fetchCount, 2);
  assert.equal(prefetchEvents.length, 1);
  assert.equal(prefetchEvents[0].contextKey, 'build:deploy');
  assert.equal(prefetchEvents[0].hit, false);

  // Second pointerdown on same contextKey is a warm cache hit (zero extra fetches)
  fakeButton.triggerPointerdown();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fetchCount, 2);
  assert.equal(prefetchEvents.at(-1).hit, true);

  // Switch contextKey and pointerdown -> caches second context independently while reusing warm pool
  activeCtx = { contextKey: 'network:contacts', app: 'network' };
  fakeButton.triggerPointerdown();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(fetchCount, 2, '2-token pool already warm so context snapshot caches without extra mints');

  // Start consumes a warm token immediately
  await session.start({ contextKey: 'build:deploy' });
  assert.equal(session.connected, true);

  unbind();
  assert.equal(listeners.has('pointerdown'), false);
  await session.stop();
});

test('switchContext updates contextKey and mode mid-call without dropping Gemini Live or ElevenLabs', async () => {
  // 1. Gemini Live mid-call switch
  const { MockWebSocket, instances } = createMockWebSocketClass();
  const switches = [];

  const gemini = new GeminiLiveSession({
    WebSocketImpl: MockWebSocket,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ token: 'gem-1' }) }),
    onContextSwitch: (ev) => switches.push(ev),
  });

  await gemini.start({ contextKey: 'memory:tasks', mode: 'fast' });
  assert.equal(gemini.connected, true);

  const gEv = await gemini.switchContext('build:ci', 'deep', { repo: 'live-voice-assistant' });
  assert.equal(gemini.connected, true, 'WebSocket must stay open after switchContext');
  assert.equal(instances[0].closed, false);
  assert.equal(gEv.previousContextKey, 'memory:tasks');
  assert.equal(gEv.contextKey, 'build:ci');
  assert.equal(gEv.previousMode, 'fast');
  assert.equal(gEv.mode, 'deep');

  const wireMsg = instances[0].sent.at(-1);
  assert.equal(wireMsg.clientContent.turnComplete, false);
  const parsedSwitch = JSON.parse(wireMsg.clientContent.turns[0].parts[0].text);
  assert.equal(parsedSwitch.type, 'context_switch');
  assert.equal(parsedSwitch.contextKey, 'build:ci');
  assert.equal(parsedSwitch.mode, 'deep');
  await gemini.stop();

  // 2. ElevenLabs fallback mid-call switch
  const contextualUpdates = [];
  let closed = false;
  const FakeConversation = {
    async startSession(opts) {
      return {
        sendContextualUpdate(msg) { contextualUpdates.push(msg); },
        async endSession() { closed = true; opts.onDisconnect?.(); },
      };
    },
  };

  const elSession = new LiveVoiceSession({
    provider: 'elevenlabs',
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ conversationToken: 'el-1', callRef: 'ref-1' }),
    }),
    onContextSwitch: (ev) => switches.push(ev),
  });

  await elSession.start({ Conversation: FakeConversation, contextKey: 'memory:home', mode: 'specialist' });
  const eEv = await elSession.switchContext('research:sources', 'deep');
  assert.equal(elSession.connected, true);
  assert.equal(closed, false);
  assert.equal(eEv.provider, 'elevenlabs');
  assert.equal(eEv.contextKey, 'research:sources');
  assert.equal(eEv.mode, 'deep');
  assert.equal(contextualUpdates.length, 1);
  assert.ok(contextualUpdates[0].includes('research:sources'));
  assert.equal(switches.length, 2);
  await elSession.stop();
});
