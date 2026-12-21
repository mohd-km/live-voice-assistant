/**
 * Sanitized Open-Source Voice Session Orchestrator & Adapters
 *
 * Supports:
 * - Primary: GeminiLiveSession (direct 16kHz/24kHz PCM WebSocket + AudioWorkletNode + 2-token ephemeral pool)
 * - Fallback: ElevenLabs Conversational AI WebRTC adapter (hardware AEC + instant barge-in + late-result polling)
 * - Automatic failover from Gemini Live -> ElevenLabs WebRTC
 * - pointerdown context-keyed prefetch (token + context snapshot before click/connect)
 * - Live mid-call context & mode switching without dropping the call
 */

import {
  GeminiLiveSession,
  createEphemeralTokenPool,
  createAudioPipeline,
  INPUT_SAMPLE_RATE,
  OUTPUT_SAMPLE_RATE,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_GEMINI_WS_ENDPOINT,
  float32ToPcm16,
  pcm16ToFloat32,
  resampleLinear,
  encodePcm16Base64,
  decodePcm16Base64,
  createRealtimeAudioChunk,
  extractServerAudioChunks,
} from './gemini-live-session.js';

export {
  GeminiLiveSession,
  createEphemeralTokenPool,
  createAudioPipeline,
  INPUT_SAMPLE_RATE,
  OUTPUT_SAMPLE_RATE,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_GEMINI_WS_ENDPOINT,
  float32ToPcm16,
  pcm16ToFloat32,
  resampleLinear,
  encodePcm16Base64,
  decodePcm16Base64,
  createRealtimeAudioChunk,
  extractServerAudioChunks,
};

export const DEFAULT_PREFETCH_TTL_MS = 8 * 60 * 1000;

/**
 * Standing server-side WebRTC token pool (zero minutes billed until a client connects).
 * Keeps one hot short-lived token in RAM and replenishes in the background after consumption.
 */
export function createTokenPool({ fetchToken, ttlMs = DEFAULT_PREFETCH_TTL_MS, now = Date.now } = {}) {
  if (typeof fetchToken !== 'function') throw new Error('fetchToken function is required');
  let cached = null;
  let inFlight = null;

  async function replenish() {
    if (inFlight) return inFlight;
    inFlight = Promise.resolve()
      .then(() => fetchToken())
      .then((tokenData) => {
        cached = { ...tokenData, at: now() };
        return cached;
      })
      .finally(() => { inFlight = null; });
    return inFlight;
  }

  async function take() {
    if (cached && now() - cached.at < ttlMs) {
      const hit = cached;
      cached = null;
      replenish().catch(() => {});
      return hit;
    }
    if (inFlight) {
      const hit = await inFlight;
      cached = null;
      replenish().catch(() => {});
      return hit;
    }
    const fresh = await fetchToken();
    replenish().catch(() => {});
    return fresh;
  }

  return {
    replenish,
    take,
    hasWarmToken: () => Boolean(cached && now() - cached.at < ttlMs),
    clear: () => { cached = null; },
  };
}

export class LiveVoiceSession {
  constructor({
    provider = 'elevenlabs',
    autoFallback = true,
    sessionEndpoint = '/api/voice-session',
    prefetchTtlMs = DEFAULT_PREFETCH_TTL_MS,
    fetchImpl = globalThis.fetch?.bind(globalThis),
    now = Date.now,
    gemini = null,
    onMode,
    onUpdate,
    onContextSwitch,
    onPrefetch,
    onProviderFailover,
    onDisconnect,
  } = {}) {
    if (provider !== 'gemini-live' && provider !== 'elevenlabs') {
      throw new Error(`Unsupported voice provider: ${provider}`);
    }
    this.provider = provider;
    this.activeProvider = provider;
    this.autoFallback = autoFallback;
    this.sessionEndpoint = sessionEndpoint;
    this.prefetchTtlMs = prefetchTtlMs;
    this.fetch = fetchImpl;
    this.now = now;
    this.onMode = onMode || (() => {});
    this.onUpdate = onUpdate || (() => {});
    this.onContextSwitch = onContextSwitch || (() => {});
    this.onPrefetch = onPrefetch || (() => {});
    this.onProviderFailover = onProviderFailover || (() => {});
    this.onDisconnect = onDisconnect || (() => {});

    this.conv = null;
    this.geminiSession = null;
    this.callRef = '';
    this.pollTimer = null;
    this.connected = false;
    this.activeContextKey = 'memory';
    this.activeMode = 'specialist';

    this._prefetched = null;
    this._prefetchKey = '';
    this._prefetchInFlight = null;
    this._contextPrefetchMap = new Map();
    this._contextPrefetchInFlight = new Map();

    if (gemini instanceof GeminiLiveSession) {
      this.geminiSession = gemini;
    } else if (provider === 'gemini-live' || gemini) {
      this.geminiSession = new GeminiLiveSession({
        fetchImpl,
        prefetchTtlMs,
        now,
        onMode: (m) => this.onMode(m),
        onContextSwitch: (ev) => this.onContextSwitch(ev),
        onPrefetch: (ev) => this.onPrefetch(ev),
        onDisconnect: () => {
          this.connected = false;
          this.onDisconnect();
        },
        ...(gemini || {}),
      });
    }
  }

  _contextKey({ contextKey, app = 'memory', title = '', tab = '', entityType = '', entityId = '' } = {}) {
    if (contextKey) return String(contextKey);
    return JSON.stringify([app, title, tab, entityType, entityId]);
  }

  async _fetchSession(ctx = {}) {
    const { app = 'memory', title = '', tab = '', entityType = '', entityId = '', contextKey } = ctx;
    const res = await this.fetch(this.sessionEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ app, title, tab, entityType, entityId, ...(contextKey ? { contextKey } : {}) }),
    });
    if (!res.ok) throw new Error(`Voice session bootstrap failed (${res.status})`);
    return res.json();
  }

  /**
   * Prefetch a session on page load or app switch so tapping the orb connects immediately.
   */
  async prefetch(ctx = {}) {
    const key = this._contextKey(ctx);
    if (this.provider === 'gemini-live' && this.geminiSession) {
      return this.geminiSession.prefetchForContext(key, ctx);
    }
    if (this._prefetched && this._prefetchKey === key && this.now() - this._prefetched.at < this.prefetchTtlMs) {
      this.onPrefetch({ contextKey: key, hit: true, provider: 'elevenlabs' });
      return this._prefetched.session;
    }
    if (this._prefetchInFlight && this._prefetchKey === key) {
      return this._prefetchInFlight;
    }
    this._prefetchKey = key;
    this._prefetchInFlight = this._fetchSession(ctx)
      .then((session) => {
        const entry = { session, at: this.now(), contextKey: key, context: { ...ctx } };
        this._prefetched = entry;
        this._contextPrefetchMap.set(key, entry);
        this.onPrefetch({ contextKey: key, hit: false, provider: 'elevenlabs' });
        return session;
      })
      .finally(() => { this._prefetchInFlight = null; });
    return this._prefetchInFlight;
  }

  /**
   * Context-keyed prefetch designed for pointerdown before click/connect.
   */
  async prefetchForContext(contextKey, ctx = {}) {
    const key = String(contextKey || 'default');
    if (this.provider === 'gemini-live' && this.geminiSession) {
      return this.geminiSession.prefetchForContext(key, ctx);
    }
    const cached = this._contextPrefetchMap.get(key);
    if (cached && this.now() - cached.at < this.prefetchTtlMs) {
      this.onPrefetch({ contextKey: key, hit: true, provider: 'elevenlabs' });
      return cached.session;
    }
    if (this._contextPrefetchInFlight.has(key)) {
      return this._contextPrefetchInFlight.get(key);
    }
    const promise = this._fetchSession({ ...ctx, contextKey: key })
      .then((session) => {
        const entry = { session, at: this.now(), contextKey: key, context: { ...ctx } };
        this._contextPrefetchMap.set(key, entry);
        this._prefetched = entry;
        this._prefetchKey = key;
        this.onPrefetch({ contextKey: key, hit: false, provider: 'elevenlabs' });
        return session;
      })
      .finally(() => {
        this._contextPrefetchInFlight.delete(key);
      });
    this._contextPrefetchInFlight.set(key, promise);
    return promise;
  }

  /**
   * Bind pointerdown prefetch to a DOM element / EventTarget.
   * Returns an unsubscribe function.
   */
  bindPointerdownPrefetch(target, getContext) {
    if (!target || typeof target.addEventListener !== 'function') {
      throw new Error('target with addEventListener is required');
    }
    const handler = () => {
      const resolved = typeof getContext === 'function' ? getContext() : (getContext || {});
      const key = typeof resolved === 'string' ? resolved : (resolved?.contextKey || this._contextKey(resolved));
      const ctx = typeof resolved === 'object' && resolved !== null ? resolved : { contextKey: key };
      this.prefetchForContext(key, ctx).catch(() => {});
    };
    target.addEventListener('pointerdown', handler);
    return () => target.removeEventListener?.('pointerdown', handler);
  }

  async _startElevenLabs({ Conversation, app = 'memory', title = '', tab = '', entityType = '', entityId = '', contextKey, mode = 'specialist' } = {}) {
    const ctx = { app, title, tab, entityType, entityId, ...(contextKey ? { contextKey } : {}) };
    const key = this._contextKey(ctx);
    let session;

    const mapHit = this._contextPrefetchMap.get(key);
    if (mapHit && this.now() - mapHit.at < this.prefetchTtlMs) {
      session = mapHit.session;
      this._contextPrefetchMap.delete(key);
      if (this._prefetchKey === key) this._prefetched = null;
    } else if (this._prefetched && this._prefetchKey === key && this.now() - this._prefetched.at < this.prefetchTtlMs) {
      session = this._prefetched.session;
      this._prefetched = null;
    } else if (this._prefetchInFlight && this._prefetchKey === key) {
      session = await this._prefetchInFlight;
      this._prefetched = null;
    } else if (this._contextPrefetchInFlight.has(key)) {
      session = await this._contextPrefetchInFlight.get(key);
      this._contextPrefetchMap.delete(key);
    } else {
      this._prefetched = null;
      session = await this._fetchSession(ctx);
    }

    this.callRef = session.callRef || '';
    this.activeContextKey = contextKey || app || 'memory';
    this.activeMode = mode;
    this.activeProvider = 'elevenlabs';

    this.conv = await Conversation.startSession({
      conversationToken: session.conversationToken,
      connectionType: 'webrtc',
      dynamicVariables: session.dynamicVariables || {},
      onModeChange: ({ mode: m }) => this.onMode(m),
      onDisconnect: () => {
        this.connected = false;
        this.stopPolling();
        this.onDisconnect();
      },
    });
    this.connected = true;
    this.startPolling();
    return { ...session, provider: 'elevenlabs' };
  }

  async start(opts = {}) {
    const requestedProvider = opts.provider || this.provider;
    const contextKey = opts.contextKey || opts.app || 'memory';
    const mode = opts.mode || this.activeMode;

    if (requestedProvider === 'gemini-live' && this.geminiSession) {
      try {
        const res = await this.geminiSession.start({
          contextKey,
          mode,
          context: opts.context || {
            app: opts.app || 'memory',
            title: opts.title || '',
            tab: opts.tab || '',
          },
          systemInstruction: opts.systemInstruction,
          startAudio: opts.startAudio,
        });
        this.activeProvider = 'gemini-live';
        this.activeContextKey = contextKey;
        this.activeMode = mode;
        this.connected = true;
        return res;
      } catch (err) {
        if (!this.autoFallback || !opts.Conversation) {
          throw err;
        }
        this.onProviderFailover({
          from: 'gemini-live',
          to: 'elevenlabs',
          reason: err?.message || 'Gemini Live connection failed',
        });
        return this._startElevenLabs(opts);
      }
    }

    return this._startElevenLabs(opts);
  }

  /**
   * Live mid-call context & routing mode switching without dropping the active session.
   */
  async switchContext(contextKey, mode = this.activeMode, extraContext = {}) {
    if (!this.connected) {
      throw new Error('Cannot switch context while disconnected');
    }
    if (this.activeProvider === 'gemini-live' && this.geminiSession) {
      const event = await this.geminiSession.switchContext(contextKey, mode, extraContext);
      this.activeContextKey = event.contextKey;
      this.activeMode = event.mode;
      return event;
    }

    const previousContextKey = this.activeContextKey;
    const previousMode = this.activeMode;
    const nextKey = String(contextKey || previousContextKey);
    const nextMode = String(mode || previousMode);

    const payload = `[Context switch -> ${nextKey} | mode=${nextMode}]${
      extraContext && Object.keys(extraContext).length > 0 ? ` ${JSON.stringify(extraContext)}` : ''
    }`;
    if (typeof this.conv?.sendContextualUpdate === 'function') {
      this.conv.sendContextualUpdate(payload);
    } else if (typeof this.conv?.sendUserMessage === 'function') {
      this.conv.sendUserMessage(payload);
    }

    this.activeContextKey = nextKey;
    this.activeMode = nextMode;

    const event = {
      provider: 'elevenlabs',
      contextKey: nextKey,
      mode: nextMode,
      previousContextKey,
      previousMode,
      connected: this.connected,
    };
    this.onContextSwitch(event);
    return event;
  }

  startPolling() {
    this.stopPolling();
    this.pollTimer = setInterval(async () => {
      if (!this.connected || !this.conv || !this.callRef) return;
      try {
        const url = `${this.sessionEndpoint}?action=poll&callRef=${encodeURIComponent(this.callRef)}`;
        const r = await this.fetch(url, { credentials: 'include' });
        if (!r.ok) return;
        const data = await r.json();
        for (const item of data.updates || []) {
          if (item?.text && this.conv?.sendUserMessage) {
            this.conv.sendUserMessage(`[Background update — share briefly]: ${item.text}`);
            this.onUpdate(item);
          }
        }
      } catch {}
    }, 4000);
  }

  stopPolling() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  async stop() {
    this.connected = false;
    this.stopPolling();
    if (this.activeProvider === 'gemini-live' && this.geminiSession) {
      try { await this.geminiSession.stop(); } catch {}
    }
    try { await this.conv?.endSession(); } catch {}
    this.conv = null;
  }
}
