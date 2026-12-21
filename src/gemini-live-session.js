/**
 * Pluggable Gemini Live Bidirectional Audio Session Adapter
 *
 * Zero-dependency browser & Node.js adapter for direct 16kHz input / 24kHz output
 * PCM streaming over WebSocket (BidiGenerateContent), with:
 * - AudioWorkletNode capture/playback pipeline + clean ScriptProcessor/AudioBuffer fallback
 * - 2-token standing ephemeral pool (prefetch, rotation, expiry/refresh)
 * - pointerdown context-keyed prefetch (token + context snapshot)
 * - live mid-call context & mode switching without dropping the WebSocket
 */

export const INPUT_SAMPLE_RATE = 16000;
export const OUTPUT_SAMPLE_RATE = 24000;
export const DEFAULT_GEMINI_MODEL = 'models/gemini-2.5-flash-native-audio-preview';
export const DEFAULT_GEMINI_WS_ENDPOINT =
  'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.BidiGenerateContent';
export const DEFAULT_EPHEMERAL_TTL_MS = 8 * 60 * 1000;
export const DEFAULT_REFRESH_MARGIN_MS = 30 * 1000;

/* -------------------------------------------------------------------------- */
/* PCM 16kHz / 24kHz framing & base64 helpers (browser + Node, zero deps)     */
/* -------------------------------------------------------------------------- */

export function float32ToPcm16(float32) {
  const out = new Int16Array(float32.length);
  for (let i = 0; i < float32.length; i += 1) {
    const s = Math.max(-1, Math.min(1, float32[i]));
    out[i] = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
  }
  return out;
}

export function pcm16ToFloat32(pcm16) {
  const view = pcm16 instanceof Int16Array
    ? pcm16
    : new Int16Array(pcm16.buffer, pcm16.byteOffset, Math.floor(pcm16.byteLength / 2));
  const out = new Float32Array(view.length);
  for (let i = 0; i < view.length; i += 1) {
    out[i] = view[i] / (view[i] < 0 ? 32768 : 32767);
  }
  return out;
}

export function resampleLinear(samples, fromRate, toRate) {
  if (!samples || samples.length === 0 || fromRate === toRate) {
    return samples instanceof Float32Array ? samples : new Float32Array(samples || 0);
  }
  const ratio = fromRate / toRate;
  const outLength = Math.max(1, Math.round(samples.length / ratio));
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i += 1) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = samples[idx] ?? 0;
    const b = samples[Math.min(idx + 1, samples.length - 1)] ?? a;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

export function encodePcm16Base64(pcm16) {
  const bytes = pcm16 instanceof Uint8Array
    ? pcm16
    : new Uint8Array(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength);
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function decodePcm16Base64(base64) {
  let bytes;
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(base64, 'base64');
    bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } else {
    const binary = atob(base64);
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
  }
  const aligned = new Uint8Array(bytes.byteLength);
  aligned.set(bytes);
  return new Int16Array(aligned.buffer, 0, Math.floor(aligned.byteLength / 2));
}

export function createRealtimeAudioChunk(samples, { sampleRate = INPUT_SAMPLE_RATE } = {}) {
  const pcm16 = samples instanceof Int16Array ? samples : float32ToPcm16(samples);
  return {
    realtimeInput: {
      mediaChunks: [
        {
          mimeType: `audio/pcm;rate=${sampleRate}`,
          data: encodePcm16Base64(pcm16),
        },
      ],
    },
  };
}

export function extractServerAudioChunks(message) {
  const result = {
    audioChunks: [],
    textParts: [],
    sampleRate: OUTPUT_SAMPLE_RATE,
    turnComplete: false,
    interrupted: false,
    setupComplete: Boolean(message?.setupComplete),
  };

  const serverContent = message?.serverContent;
  if (!serverContent) return result;

  result.turnComplete = Boolean(serverContent.turnComplete);
  result.interrupted = Boolean(serverContent.interrupted);

  const parts = serverContent.modelTurn?.parts || [];
  for (const part of parts) {
    if (part?.inlineData?.data && String(part.inlineData.mimeType || '').startsWith('audio/pcm')) {
      const rateMatch = String(part.inlineData.mimeType).match(/rate=(\d+)/i);
      if (rateMatch) result.sampleRate = Number(rateMatch[1]);
      result.audioChunks.push(decodePcm16Base64(part.inlineData.data));
    }
    if (typeof part?.text === 'string' && part.text.length > 0) {
      result.textParts.push(part.text);
    }
  }
  return result;
}

/* -------------------------------------------------------------------------- */
/* 2-token standing ephemeral pool (prefetch + rotation + expiry/refresh)     */
/* -------------------------------------------------------------------------- */

export function createEphemeralTokenPool({
  fetchToken,
  size = 2,
  ttlMs = DEFAULT_EPHEMERAL_TTL_MS,
  refreshMarginMs = DEFAULT_REFRESH_MARGIN_MS,
  now = Date.now,
} = {}) {
  if (typeof fetchToken !== 'function') {
    throw new Error('fetchToken function is required');
  }
  const capacity = Math.max(1, Math.floor(size));
  const slots = [];
  let inFlightCount = 0;
  let consumed = 0;
  let rotated = 0;
  let expired = 0;

  function isValid(entry, currentTime = now()) {
    if (!entry) return false;
    const expiresAt = entry.expiresAt ?? (entry.at + ttlMs);
    return currentTime < expiresAt;
  }

  function needsRefresh(entry, currentTime = now()) {
    if (!entry) return true;
    const expiresAt = entry.expiresAt ?? (entry.at + ttlMs);
    return currentTime >= (expiresAt - refreshMarginMs);
  }

  function pruneExpired() {
    const currentTime = now();
    let removed = 0;
    for (let i = slots.length - 1; i >= 0; i -= 1) {
      if (!isValid(slots[i], currentTime)) {
        slots.splice(i, 1);
        expired += 1;
        removed += 1;
      }
    }
    return removed;
  }

  async function fetchOne(meta = {}) {
    inFlightCount += 1;
    try {
      const data = await fetchToken(meta);
      const at = now();
      const entry = {
        ...data,
        at,
        expiresAt: data?.expiresAt ?? (at + ttlMs),
      };
      if (slots.length < capacity) {
        slots.push(entry);
      }
      return entry;
    } finally {
      inFlightCount -= 1;
    }
  }

  async function replenish(meta = {}) {
    pruneExpired();
    const needed = Math.max(0, capacity - (slots.length + inFlightCount));
    if (needed === 0) return [...slots];
    const tasks = [];
    for (let i = 0; i < needed; i += 1) {
      tasks.push(fetchOne(meta));
    }
    await Promise.all(tasks);
    return [...slots];
  }

  async function rotate(meta = {}) {
    const currentTime = now();
    let dropped = 0;
    for (let i = slots.length - 1; i >= 0; i -= 1) {
      if (needsRefresh(slots[i], currentTime)) {
        slots.splice(i, 1);
        rotated += 1;
        dropped += 1;
      }
    }
    await replenish(meta);
    return { dropped, available: slots.length };
  }

  async function take(meta = {}) {
    pruneExpired();
    const currentTime = now();

    // Prefer a fresh token not inside refreshMarginMs, else take any valid token
    let idx = slots.findIndex((entry) => isValid(entry, currentTime) && !needsRefresh(entry, currentTime));
    if (idx === -1) {
      idx = slots.findIndex((entry) => isValid(entry, currentTime));
    }

    let token;
    if (idx !== -1) {
      [token] = slots.splice(idx, 1);
      consumed += 1;
      replenish(meta).catch(() => {});
      return token;
    }

    const freshData = await fetchToken(meta);
    const at = now();
    token = {
      ...freshData,
      at,
      expiresAt: freshData?.expiresAt ?? (at + ttlMs),
    };
    consumed += 1;
    replenish(meta).catch(() => {});
    return token;
  }

  function stats() {
    pruneExpired();
    const currentTime = now();
    const warmCount = slots.filter((s) => isValid(s, currentTime)).length;
    return {
      capacity,
      available: warmCount,
      warmCount,
      inFlight: inFlightCount,
      consumed,
      rotated,
      expired,
    };
  }

  return {
    warm: replenish,
    replenish,
    rotate,
    take,
    stats,
    hasWarmToken: () => stats().warmCount > 0,
    clear: () => { slots.length = 0; },
  };
}

/* -------------------------------------------------------------------------- */
/* AudioWorkletNode capture/playback pipeline + clean browser fallback        */
/* -------------------------------------------------------------------------- */

const INLINE_CAPTURE_WORKLET_SOURCE = `
class Pcm16CaptureProcessor extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0] && inputs[0][0];
    if (input && input.length) {
      this.port.postMessage(input.slice(0));
    }
    return true;
  }
}
registerProcessor('lva-pcm16-capture', Pcm16CaptureProcessor);
`;

export function createAudioPipeline({
  audioContext = null,
  AudioContextImpl = globalThis.AudioContext || globalThis.webkitAudioContext,
  AudioWorkletNodeImpl = globalThis.AudioWorkletNode,
  mediaDevices = globalThis.navigator?.mediaDevices,
  inputSampleRate = INPUT_SAMPLE_RATE,
  outputSampleRate = OUTPUT_SAMPLE_RATE,
  workletModuleUrl = null,
  onPcmFrame = () => {},
} = {}) {
  let ctx = audioContext;
  let stream = null;
  let sourceNode = null;
  let captureNode = null;
  let mode = 'idle';
  let nextPlayTime = 0;
  let activePlaybackSources = [];
  let blobUrl = null;
  let started = false;

  async function ensureContext() {
    if (!ctx) {
      if (typeof AudioContextImpl !== 'function') {
        throw new Error('AudioContext is not available in this environment');
      }
      ctx = new AudioContextImpl({ sampleRate: outputSampleRate });
    }
    if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      await ctx.resume();
    }
    return ctx;
  }

  function emitFloatFrame(float32) {
    const srcRate = ctx?.sampleRate || inputSampleRate;
    const resampled = resampleLinear(float32, srcRate, inputSampleRate);
    const pcm16 = float32ToPcm16(resampled);
    onPcmFrame(pcm16, { sampleRate: inputSampleRate });
  }

  async function startCapture() {
    if (started) return { mode };
    const ac = await ensureContext();

    if (mediaDevices && typeof mediaDevices.getUserMedia === 'function') {
      stream = await mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          sampleRate: inputSampleRate,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    }

    const canUseWorklet = Boolean(
      ac.audioWorklet &&
      typeof ac.audioWorklet.addModule === 'function' &&
      typeof AudioWorkletNodeImpl === 'function'
    );

    if (canUseWorklet) {
      let moduleUrl = workletModuleUrl;
      if (!moduleUrl && typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        blobUrl = URL.createObjectURL(new Blob([INLINE_CAPTURE_WORKLET_SOURCE], { type: 'application/javascript' }));
        moduleUrl = blobUrl;
      }
      await ac.audioWorklet.addModule(moduleUrl || 'lva-pcm16-capture.js');
      captureNode = new AudioWorkletNodeImpl(ac, 'lva-pcm16-capture');
      if (captureNode.port) {
        captureNode.port.onmessage = (event) => {
          if (event?.data) emitFloatFrame(event.data);
        };
      }
      mode = 'audio-worklet';
    } else if (typeof ac.createScriptProcessor === 'function') {
      captureNode = ac.createScriptProcessor(2048, 1, 1);
      captureNode.onaudioprocess = (event) => {
        const input = event?.inputBuffer?.getChannelData?.(0);
        if (input) emitFloatFrame(input);
      };
      mode = 'fallback';
    } else {
      mode = 'fallback';
    }

    if (stream && typeof ac.createMediaStreamSource === 'function' && captureNode) {
      sourceNode = ac.createMediaStreamSource(stream);
      sourceNode.connect(captureNode);
      if (mode === 'fallback' && ac.destination && typeof captureNode.connect === 'function') {
        captureNode.connect(ac.destination);
      }
    }

    started = true;
    return { mode, inputSampleRate, outputSampleRate };
  }

  function enqueuePlayback(pcm16, { sampleRate = outputSampleRate } = {}) {
    if (!ctx || typeof ctx.createBuffer !== 'function' || typeof ctx.createBufferSource !== 'function') {
      return { scheduled: false, samples: pcm16?.length || 0 };
    }
    const floats = pcm16ToFloat32(pcm16);
    const buffer = ctx.createBuffer(1, floats.length, sampleRate);
    if (typeof buffer.copyToChannel === 'function') {
      buffer.copyToChannel(floats, 0);
    } else if (typeof buffer.getChannelData === 'function') {
      buffer.getChannelData(0).set(floats);
    }
    const node = ctx.createBufferSource();
    node.buffer = buffer;
    if (ctx.destination && typeof node.connect === 'function') {
      node.connect(ctx.destination);
    }
    const nowTime = ctx.currentTime || 0;
    const startAt = Math.max(nowTime, nextPlayTime);
    node.start(startAt);
    nextPlayTime = startAt + (floats.length / sampleRate);
    activePlaybackSources.push(node);
    node.onended = () => {
      activePlaybackSources = activePlaybackSources.filter((s) => s !== node);
    };
    return { scheduled: true, startAt, durationSec: floats.length / sampleRate };
  }

  function flushPlayback() {
    for (const src of activePlaybackSources) {
      try { src.stop(); } catch {}
    }
    activePlaybackSources = [];
    nextPlayTime = ctx?.currentTime || 0;
  }

  async function stop() {
    started = false;
    flushPlayback();
    try { sourceNode?.disconnect?.(); } catch {}
    try { captureNode?.disconnect?.(); } catch {}
    if (stream && typeof stream.getTracks === 'function') {
      for (const t of stream.getTracks()) {
        try { t.stop(); } catch {}
      }
    }
    if (blobUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      try { URL.revokeObjectURL(blobUrl); } catch {}
      blobUrl = null;
    }
    sourceNode = null;
    captureNode = null;
    stream = null;
    mode = 'idle';
  }

  return {
    startCapture,
    enqueuePlayback,
    flushPlayback,
    stop,
    getMode: () => mode,
    isStarted: () => started,
  };
}

/* -------------------------------------------------------------------------- */
/* GeminiLiveSession — 16kHz/24kHz PCM WebSocket + 2-token pool + switching   */
/* -------------------------------------------------------------------------- */

export class GeminiLiveSession {
  constructor({
    tokenEndpoint = '/api/gemini-live-token',
    wsEndpoint = DEFAULT_GEMINI_WS_ENDPOINT,
    model = DEFAULT_GEMINI_MODEL,
    setup = {},
    poolSize = 2,
    prefetchTtlMs = DEFAULT_EPHEMERAL_TTL_MS,
    refreshMarginMs = DEFAULT_REFRESH_MARGIN_MS,
    inputSampleRate = INPUT_SAMPLE_RATE,
    outputSampleRate = OUTPUT_SAMPLE_RATE,
    fetchImpl = globalThis.fetch?.bind(globalThis),
    WebSocketImpl = globalThis.WebSocket,
    audioPipeline = null,
    tokenPool = null,
    now = Date.now,
    onMode,
    onAudio,
    onText,
    onInterrupted,
    onContextSwitch,
    onPrefetch,
    onDisconnect,
  } = {}) {
    this.tokenEndpoint = tokenEndpoint;
    this.wsEndpoint = wsEndpoint;
    this.model = model;
    this.setup = setup;
    this.prefetchTtlMs = prefetchTtlMs;
    this.inputSampleRate = inputSampleRate;
    this.outputSampleRate = outputSampleRate;
    this.fetch = fetchImpl;
    this.WebSocketImpl = WebSocketImpl;
    this.audioPipeline = audioPipeline;
    this.now = now;

    this.onMode = onMode || (() => {});
    this.onAudio = onAudio || (() => {});
    this.onText = onText || (() => {});
    this.onInterrupted = onInterrupted || (() => {});
    this.onContextSwitch = onContextSwitch || (() => {});
    this.onPrefetch = onPrefetch || (() => {});
    this.onDisconnect = onDisconnect || (() => {});

    this.ws = null;
    this.connected = false;
    this.activeContextKey = 'default';
    this.activeMode = 'specialist';
    this.provider = 'gemini-live';
    this._contextCache = new Map();
    this._contextInFlight = new Map();

    this.tokenPool = tokenPool || createEphemeralTokenPool({
      size: poolSize,
      ttlMs: prefetchTtlMs,
      refreshMarginMs,
      now,
      fetchToken: (meta) => this._fetchEphemeralToken(meta),
    });
  }

  async _fetchEphemeralToken(meta = {}) {
    if (typeof this.fetch !== 'function') {
      throw new Error('fetch implementation is required to mint ephemeral tokens');
    }
    const res = await this.fetch(this.tokenEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        provider: 'gemini-live',
        model: this.model,
        contextKey: meta.contextKey || this.activeContextKey,
        context: meta.context || {},
      }),
    });
    if (!res.ok) {
      throw new Error(`Gemini Live token mint failed (${res.status})`);
    }
    return res.json();
  }

  /**
   * Prefetch token pool + context snapshot keyed by contextKey (e.g. on pointerdown).
   */
  async prefetchForContext(contextKey, ctx = {}) {
    const key = String(contextKey || 'default');
    const cached = this._contextCache.get(key);
    if (cached && (this.now() - cached.at) < this.prefetchTtlMs) {
      this.onPrefetch({ contextKey: key, hit: true, pool: this.tokenPool.stats() });
      return cached;
    }
    if (this._contextInFlight.has(key)) {
      return this._contextInFlight.get(key);
    }

    const promise = (async () => {
      await this.tokenPool.warm({ contextKey: key, context: ctx });
      const snapshot = {
        contextKey: key,
        context: { ...ctx },
        at: this.now(),
      };
      this._contextCache.set(key, snapshot);
      this.onPrefetch({ contextKey: key, hit: false, pool: this.tokenPool.stats() });
      return snapshot;
    })().finally(() => {
      this._contextInFlight.delete(key);
    });

    this._contextInFlight.set(key, promise);
    return promise;
  }

  /**
   * Bind pointerdown prefetch on any DOM element or EventTarget.
   * Returns an unsubscribe function.
   */
  bindPointerdownPrefetch(target, getContext) {
    if (!target || typeof target.addEventListener !== 'function') {
      throw new Error('target with addEventListener is required');
    }
    const handler = () => {
      const resolved = typeof getContext === 'function' ? getContext() : (getContext || {});
      const key = typeof resolved === 'string' ? resolved : (resolved?.contextKey || 'default');
      const ctx = typeof resolved === 'object' && resolved !== null ? resolved : { contextKey: key };
      this.prefetchForContext(key, ctx).catch(() => {});
    };
    target.addEventListener('pointerdown', handler);
    return () => target.removeEventListener?.('pointerdown', handler);
  }

  buildSetupPayload({ contextKey, mode, context = {}, systemInstruction } = {}) {
    const instructionText = systemInstruction
      || this.setup.systemInstruction
      || `Active context: ${contextKey || this.activeContextKey}. Routing mode: ${mode || this.activeMode}.`;

    return {
      setup: {
        model: this.setup.model || this.model,
        generationConfig: {
          responseModalities: ['AUDIO'],
          ...(this.setup.generationConfig || {}),
        },
        systemInstruction: typeof instructionText === 'string'
          ? { parts: [{ text: instructionText }] }
          : instructionText,
        ...(this.setup.tools ? { tools: this.setup.tools } : {}),
        ...(context && Object.keys(context).length > 0 ? { metadata: context } : {}),
      },
    };
  }

  _buildWsUrl(tokenData) {
    const base = tokenData?.wsUrl || this.wsEndpoint;
    const token = tokenData?.token || tokenData?.ephemeralToken || tokenData?.accessToken || '';
    if (!token) return base;
    const sep = base.includes('?') ? '&' : '?';
    return `${base}${sep}access_token=${encodeURIComponent(token)}`;
  }

  async start({
    contextKey = 'default',
    mode = 'specialist',
    context = {},
    systemInstruction,
    startAudio = false,
  } = {}) {
    const key = String(contextKey || 'default');
    const cachedCtx = this._contextCache.get(key);
    const mergedContext = (cachedCtx && (this.now() - cachedCtx.at) < this.prefetchTtlMs)
      ? { ...cachedCtx.context, ...context }
      : { ...context };

    const tokenData = await this.tokenPool.take({ contextKey: key, context: mergedContext });

    if (typeof this.WebSocketImpl !== 'function') {
      throw new Error('WebSocket implementation is required for GeminiLiveSession');
    }

    const wsUrl = this._buildWsUrl(tokenData);
    const ws = new this.WebSocketImpl(wsUrl);
    this.ws = ws;
    this.activeContextKey = key;
    this.activeMode = mode;

    await new Promise((resolve, reject) => {
      let settled = false;
      const onOpen = () => {
        if (settled) return;
        settled = true;
        const payload = this.buildSetupPayload({
          contextKey: key,
          mode,
          context: mergedContext,
          systemInstruction,
        });
        ws.send(JSON.stringify(payload));
        this.connected = true;
        this.onMode('listening');
        resolve();
      };
      const onError = (err) => {
        if (settled) return;
        settled = true;
        reject(err instanceof Error ? err : new Error('Gemini Live WebSocket connection failed'));
      };
      if (typeof ws.addEventListener === 'function') {
        ws.addEventListener('open', onOpen, { once: true });
        ws.addEventListener('error', onError, { once: true });
        ws.addEventListener('message', (ev) => this._handleMessage(ev.data));
        ws.addEventListener('close', () => {
          this.connected = false;
          this.onDisconnect();
        });
      } else {
        ws.onopen = onOpen;
        ws.onerror = onError;
        ws.onmessage = (ev) => this._handleMessage(ev.data);
        ws.onclose = () => {
          this.connected = false;
          this.onDisconnect();
        };
      }
    });

    if (startAudio && this.audioPipeline) {
      await this.audioPipeline.startCapture();
    }

    return {
      provider: 'gemini-live',
      contextKey: this.activeContextKey,
      mode: this.activeMode,
      tokenRef: tokenData?.tokenRef || tokenData?.token || '',
      pool: this.tokenPool.stats(),
    };
  }

  sendAudioFrame(samples, { sampleRate = this.inputSampleRate } = {}) {
    if (!this.connected || !this.ws) {
      throw new Error('GeminiLiveSession is not connected');
    }
    const payload = createRealtimeAudioChunk(samples, { sampleRate });
    this.ws.send(JSON.stringify(payload));
    return payload;
  }

  /**
   * Live mid-call context & routing mode switch without dropping the WebSocket.
   */
  async switchContext(contextKey, mode = this.activeMode, extraContext = {}) {
    if (!this.connected || !this.ws) {
      throw new Error('Cannot switch context while disconnected');
    }
    const previousContextKey = this.activeContextKey;
    const previousMode = this.activeMode;
    const nextKey = String(contextKey || previousContextKey);
    const nextMode = String(mode || previousMode);

    const cached = this._contextCache.get(nextKey);
    const merged = (cached && (this.now() - cached.at) < this.prefetchTtlMs)
      ? { ...cached.context, ...extraContext }
      : { ...extraContext };

    const updateMessage = {
      clientContent: {
        turns: [
          {
            role: 'user',
            parts: [
              {
                text: JSON.stringify({
                  type: 'context_switch',
                  contextKey: nextKey,
                  mode: nextMode,
                  context: merged,
                }),
              },
            ],
          },
        ],
        turnComplete: false,
      },
    };

    this.ws.send(JSON.stringify(updateMessage));
    this.activeContextKey = nextKey;
    this.activeMode = nextMode;

    const event = {
      provider: 'gemini-live',
      contextKey: nextKey,
      mode: nextMode,
      previousContextKey,
      previousMode,
      connected: this.connected,
    };
    this.onContextSwitch(event);
    return event;
  }

  _handleMessage(raw) {
    let msg;
    try {
      msg = typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch {
      return;
    }
    const extracted = extractServerAudioChunks(msg);
    if (extracted.interrupted) {
      this.audioPipeline?.flushPlayback?.();
      this.onMode('listening');
      this.onInterrupted();
    }
    for (const chunk of extracted.audioChunks) {
      this.onMode('speaking');
      this.audioPipeline?.enqueuePlayback?.(chunk, { sampleRate: extracted.sampleRate });
      this.onAudio(chunk, { sampleRate: extracted.sampleRate });
    }
    for (const text of extracted.textParts) {
      this.onText(text);
    }
    if (extracted.turnComplete) {
      this.onMode('listening');
    }
  }

  async stop() {
    this.connected = false;
    try { await this.audioPipeline?.stop?.(); } catch {}
    try { this.ws?.close?.(); } catch {}
    this.ws = null;
  }
}
