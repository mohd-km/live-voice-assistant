/**
 * Sanitized Open-Source WebRTC Voice Session Adapter
 * Connects directly from the browser to ElevenLabs Conversational AI via WebRTC
 * (hardware acoustic echo cancellation + instant barge-in) and polls a bridge endpoint
 * for quiet-moment late-result delivery from standing warm workers.
 */
export class LiveVoiceSession {
  constructor({ sessionEndpoint = '/api/voice-session', onMode, onUpdate, onDisconnect } = {}) {
    this.sessionEndpoint = sessionEndpoint;
    this.onMode = onMode || (() => {});
    this.onUpdate = onUpdate || (() => {});
    this.onDisconnect = onDisconnect || (() => {});
    this.conv = null;
    this.callRef = '';
    this.pollTimer = null;
    this.connected = false;
  }

  async start({ Conversation, app = 'memory', title = '', tab = '', entityType = '', entityId = '' } = {}) {
    const res = await fetch(this.sessionEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ app, title, tab, entityType, entityId }),
    });
    if (!res.ok) throw new Error(`Voice session bootstrap failed (${res.status})`);
    const session = await res.json();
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
        const r = await fetch(url, { credentials: 'include' });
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
