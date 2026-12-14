/**
 * Sanitized Open-Source WebRTC Voice Session Adapter
 * Connects directly from the browser to ElevenLabs Conversational AI via WebRTC
 * (hardware acoustic echo cancellation + instant barge-in), supports standing
 * prefetched sessions/tokens (cutting activation latency from ~300ms to <5ms),
 * and polls a bridge endpoint for quiet-moment late-result delivery from standing warm workers.
 */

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
    sessionEndpoint = '/api/voice-session',
    prefetchTtlMs = DEFAULT_PREFETCH_TTL_MS,
    fetchImpl = globalThis.fetch?.bind(globalThis),
    now = Date.now,
    onMode,
    onUpdate,
    onDisconnect,
  } = {}) {
    this.sessionEndpoint = sessionEndpoint;
    this.prefetchTtlMs = prefetchTtlMs;
    this.fetch = fetchImpl;
    this.now = now;
    this.onMode = onMode || (() => {});
    this.onUpdate = onUpdate || (() => {});
    this.onDisconnect = onDisconnect || (() => {});
    this.conv = null;
    this.callRef = '';
    this.pollTimer = null;
    this.connected = false;
    this._prefetched = null;
    this._prefetchKey = '';
    this._prefetchInFlight = null;
  }

  _contextKey({ app = 'memory', title = '', tab = '', entityType = '', entityId = '' } = {}) {
    return JSON.stringify([app, title, tab, entityType, entityId]);
  }

  async _fetchSession(ctx = {}) {
    const { app = 'memory', title = '', tab = '', entityType = '', entityId = '' } = ctx;
    const res = await this.fetch(this.sessionEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ app, title, tab, entityType, entityId }),
    });
    if (!res.ok) throw new Error(`Voice session bootstrap failed (${res.status})`);
    return res.json();
  }

  /**
   * Prefetch a WebRTC session on page load or app switch so tapping the orb connects immediately.
   */
  async prefetch(ctx = {}) {
    const key = this._contextKey(ctx);
    if (this._prefetched && this._prefetchKey === key && this.now() - this._prefetched.at < this.prefetchTtlMs) {
      return this._prefetched.session;
    }
    if (this._prefetchInFlight && this._prefetchKey === key) {
      return this._prefetchInFlight;
    }
    this._prefetchKey = key;
    this._prefetchInFlight = this._fetchSession(ctx)
      .then((session) => {
        this._prefetched = { session, at: this.now() };
        return session;
      })
      .finally(() => { this._prefetchInFlight = null; });
    return this._prefetchInFlight;
  }

  async start({ Conversation, app = 'memory', title = '', tab = '', entityType = '', entityId = '' } = {}) {
    const ctx = { app, title, tab, entityType, entityId };
    const key = this._contextKey(ctx);
    let session;
    if (this._prefetched && this._prefetchKey === key && this.now() - this._prefetched.at < this.prefetchTtlMs) {
      session = this._prefetched.session;
      this._prefetched = null;
    } else if (this._prefetchInFlight && this._prefetchKey === key) {
      session = await this._prefetchInFlight;
      this._prefetched = null;
    } else {
      this._prefetched = null;
      session = await this._fetchSession(ctx);
    }

    this.callRef = session.callRef || '';

    this.conv = await Conversation.startSession({
      conversationToken: session.conversationToken,
      connectionType: 'webrtc',
      dynamicVariables: session.dynamicVariables || {},
      onModeChange: ({ mode }) => this.onMode(mode),
      onDisconnect: () => {
        this.connected = false;
        this.stopPolling();
        this.onDisconnect();
      },
    });
    this.connected = true;
    this.startPolling();
    return session;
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
    try { await this.conv?.endSession(); } catch {}
    this.conv = null;
  }
}
