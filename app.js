import { mountLiquidSilverOrb } from './src/orb.js';
import { createEphemeralTokenPool } from './src/gemini-live-session.js';
import { createOperatorTools, operatorToolDeclarations } from './src/operator-tools.js';
import { createProjectScope, createBackgroundRunner, DEFAULT_WAIT_CAP_MS } from './src/project-scope.js';

export const OPERATOR_TOOL_NAMES = Object.freeze([
  'brief_me',
  'dispatch_parallel',
  'configure_project_view',
  'handoff_to_ide',
  'log_friction',
  'switch_machine',
]);

/**
 * Reads opt-in operator tool settings from an environment map without touching globals.
 * Disabled by default so existing sessions behave identically until explicitly opted in.
 */
export function readOperatorConfig(env = {}) {
  const rawCap = Number(env.BACKGROUND_WAIT_CAP_MS);
  const waitCapMs = Number.isFinite(rawCap) && rawCap > 0 ? rawCap : DEFAULT_WAIT_CAP_MS;
  const machines = String(env.MACHINES || '')
    .split(',')
    .map(name => name.trim())
    .filter(Boolean);
  const token = String(env.BRIDGE_TOKEN || '').trim();
  return Object.freeze({
    enabled: String(env.OPERATOR_TOOLS_ENABLED || '').toLowerCase() === 'true',
    bridgeUrl: String(env.BRIDGE_URL || '').trim(),
    authHeaders: () => (token ? { authorization: `Bearer ${token}` } : {}),
    waitCapMs,
    machines,
  });
}

/**
 * Wires the six voice operator tools behind active project/function scoping and the
 * non-blocking background wait cap. Calls are refused unless `enabled: true` is passed.
 */
export function createRuntimeToolDispatcher({
  enabled = false,
  project = null,
  fn = null,
  waitCapMs = DEFAULT_WAIT_CAP_MS,
  bridgeUrl = '',
  fetchImpl = globalThis.fetch,
  authHeaders = () => ({}),
  viewStore = null,
  alerts = null,
  machines = [],
  onMachine = () => {},
  getItems = async () => [],
  isIdle = () => true,
  speak = () => {},
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  scope = null,
  backgroundRunner = null,
  tools = null,
} = {}) {
  const activeScope = scope || createProjectScope({ project, fn });
  const runner = backgroundRunner || createBackgroundRunner({
    waitCapMs,
    isIdle,
    speak,
    setTimer,
    clearTimer,
  });
  const operatorTools = tools || createOperatorTools({
    bridgeUrl,
    fetchImpl,
    authHeaders,
    viewStore,
    alerts,
    machines,
    onMachine,
    getItems,
  });

  const scopedHandlers = new Map(
    OPERATOR_TOOL_NAMES.map(name => [
      name,
      activeScope.wrap(args => operatorTools[name](args)),
    ]),
  );

  return Object.freeze({
    enabled: Boolean(enabled),
    scope: activeScope,
    runner,
    tools: operatorTools,
    declarations: enabled ? operatorToolDeclarations() : [],
    getScope: () => activeScope.get(),
    setScope: next => activeScope.set(next),
    flushPending: () => runner.flush(),
    get pendingUpdates() { return runner.pending; },
    async dispatch(toolName, args = {}) {
      if (!enabled) {
        return {
          ok: false,
          code: 'operator_tools_disabled',
          message: 'Operator tools are disabled.',
        };
      }
      const handler = scopedHandlers.get(toolName);
      if (!handler) {
        return {
          ok: false,
          code: 'unknown_tool',
          message: `Unknown operator tool: ${String(toolName)}.`,
        };
      }
      const runResult = await runner.run(toolName, () => handler(args));
      if (runResult.status === 'done') return runResult.result;
      return {
        ok: false,
        status: runResult.status,
        ref: runResult.ref,
        speech: runResult.speech,
      };
    },
  });
}

const APP_BRIEFS = {
  memory: { label: 'Memory', contextKey: 'memory:tasks', greeting: 'Memory loaded. Tasks, approvals, and calendar are ready. What do you need?' },
  research: { label: 'Research', contextKey: 'research:brief', greeting: 'On Research. Your active report outline and source queue are loaded.' },
  build: { label: 'Build', contextKey: 'build:repo', greeting: 'On Build. Your active repository, deploy status, and warm worker lane are ready.' },
  network: { label: 'Network', contextKey: 'network:contacts', greeting: 'On Network. Outreach pipeline and contact timelines are loaded.' },
  operations: { label: 'Operations', contextKey: 'operations:trackers', greeting: 'On Operations. Finance, legal, and active project trackers are loaded.' },
  health: { label: 'Health', contextKey: 'health:daily', greeting: 'On Health. Private health boundary is active and daily logs are ready.' },
};

const MODE_LABELS = {
  fast: 'Fast',
  specialist: 'Specialist',
  deep: 'Deep',
};

const SPEAK_LINES = {
  memory: 'You have two tasks due today and one pending approval in Memory. Want me to walk through them?',
  research: 'I pulled the latest sources for your active Research brief. Ready to synthesize the key takeaways whenever you are.',
  build: 'The latest Build deployment passed all checks on Vercel. Standing warm worker is ready for your next edit.',
  network: 'Two follow-ups are due in Network today, and your latest contact timelines are hydrated.',
  operations: 'Operations trackers are up to date with zero overdue filings or pending approvals.',
  health: 'Your Health log is current for today inside the private boundary. Ready for your next check-in.',
};

function bootShowcase() {
const orbCanvas = document.getElementById('orb-canvas');
const orbWrap = document.getElementById('orb-wrap');
const orbDot = document.getElementById('orb-dot');
const orbStateLabel = document.getElementById('orb-state-label');
const orbSurfaceBadge = document.getElementById('orb-surface-badge');
const orbToast = document.getElementById('orb-toast');
const traceList = document.getElementById('lva-trace');
const soundBtn = document.getElementById('btn-sound-toggle');
const poolTelemetry = document.getElementById('pool-telemetry');
const prefetchTelemetry = document.getElementById('prefetch-telemetry');
const metricTransport = document.getElementById('metric-transport');
const metricPipeline = document.getElementById('metric-pipeline');
const metricPool = document.getElementById('metric-pool');

const orb = mountLiquidSilverOrb(orbCanvas);

let currentMode = 'idle';
let currentApp = 'memory';
let currentRoutingMode = 'specialist';
let currentProvider = 'gemini-live';
let animTick = 0;
let soundEnabled = true;
let chimeCtx = null;
let tokenSeq = 0;

const prefetchedContexts = new Set();
const hasAudioWorklet = typeof window !== 'undefined' && typeof window.AudioWorkletNode === 'function';

const runtimeTools = createRuntimeToolDispatcher({
  enabled: false,
  project: currentApp,
  fn: currentRoutingMode,
  waitCapMs: DEFAULT_WAIT_CAP_MS,
  isIdle: () => currentMode !== 'speaking',
  speak: line => speakLine(line),
});

const demoPool = createEphemeralTokenPool({
  size: 2,
  ttlMs: 8 * 60 * 1000,
  refreshMarginMs: 30 * 1000,
  fetchToken: async () => ({ token: `eph-${++tokenSeq}` }),
});

function updateTelemetryUI() {
  const s = demoPool.stats();
  const pipelineName = hasAudioWorklet ? 'AudioWorkletNode' : 'ScriptProcessor Fallback';
  if (currentProvider === 'gemini-live') {
    if (metricTransport) metricTransport.textContent = 'Gemini Live PCM';
    if (metricPipeline) metricPipeline.textContent = hasAudioWorklet ? '16kHz / 24kHz Worklet' : '16kHz / 24kHz Fallback';
    if (poolTelemetry) poolTelemetry.textContent = `${s.available}/${s.capacity} warm · ${pipelineName}`;
  } else {
    if (metricTransport) metricTransport.textContent = 'ElevenLabs WebRTC';
    if (metricPipeline) metricPipeline.textContent = 'WebRTC + Hardware AEC';
    if (poolTelemetry) poolTelemetry.textContent = `${s.available}/${s.capacity} warm · WebRTC Fallback`;
  }
  if (metricPool) metricPool.textContent = `${s.available}/${s.capacity} Warm Tokens`;
  if (orbSurfaceBadge) {
    orbSurfaceBadge.textContent = `${APP_BRIEFS[currentApp].label} · ${MODE_LABELS[currentRoutingMode]}`;
  }
}

function playChime(on) {
  if (!soundEnabled) return;
  try {
    if (!chimeCtx) chimeCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (chimeCtx.state === 'suspended') chimeCtx.resume();
    const osc = chimeCtx.createOscillator();
    const g = chimeCtx.createGain();
    osc.type = 'sine';
    const now = chimeCtx.currentTime;
    osc.frequency.setValueAtTime(on ? 520 : 420, now);
    osc.frequency.exponentialRampToValueAtTime(on ? 780 : 280, now + 0.14);
    g.gain.setValueAtTime(0.001, now);
    g.gain.exponentialRampToValueAtTime(0.08, now + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.18);
    osc.connect(g);
    g.connect(chimeCtx.destination);
    osc.start(now);
    osc.stop(now + 0.19);
  } catch {}
}

function stopSpeech() {
  try { window.speechSynthesis?.cancel(); } catch {}
}

function speakLine(text) {
  stopSpeech();
  if (!soundEnabled || !('speechSynthesis' in window)) return;
  try {
    const utt = new SpeechSynthesisUtterance(text);
    utt.rate = 1.04;
    utt.pitch = 1.0;
    const voices = window.speechSynthesis.getVoices?.() || [];
    const preferred = voices.find(v => /en-(US|GB|IN)/i.test(v.lang) && /Google|Natural|Samantha|Daniel|Alex/i.test(v.name))
      || voices.find(v => /^en/i.test(v.lang));
    if (preferred) utt.voice = preferred;
    window.speechSynthesis.speak(utt);
  } catch {}
}

function pushTrace(tag, text) {
  const li = document.createElement('li');
  li.innerHTML = `<strong>${tag}</strong> · ${text}`;
  traceList.prepend(li);
  while (traceList.children.length > 8) traceList.lastChild.remove();
}

function setToast(title, body) {
  orbToast.innerHTML = `<strong>${title}</strong>${body}`;
}

async function triggerPointerdownPrefetch(appKey) {
  const brief = APP_BRIEFS[appKey] || APP_BRIEFS.memory;
  const key = `${brief.contextKey}:${currentRoutingMode}`;
  const isWarmHit = prefetchedContexts.has(key) && demoPool.hasWarmToken();
  const startedAt = performance.now();
  await demoPool.warm({ contextKey: key });
  prefetchedContexts.add(key);
  const elapsedMs = Math.max(0, Math.round(performance.now() - startedAt));
  updateTelemetryUI();
  if (prefetchTelemetry) {
    prefetchTelemetry.textContent = isWarmHit
      ? `Details ready · ${brief.contextKey} (${elapsedMs} ms)`
      : `Details prepared · ${brief.contextKey} (${elapsedMs} ms)`;
  }
  pushTrace(
    'Prefetch',
    `Page details ${isWarmHit ? 'reused' : 'prepared'} for ${brief.contextKey} (${demoPool.stats().available}/2 pool ready).`
  );
}

function setProvider(provider, { viaFailover = false } = {}) {
  currentProvider = provider;
  document.querySelectorAll('[data-provider]').forEach(btn => {
    btn.setAttribute('aria-pressed', String(btn.dataset.provider === provider));
  });
  updateTelemetryUI();
  if (viaFailover) {
    setToast('Auto-failover -> ElevenLabs WebRTC', 'Gemini Live handshake failed; switched cleanly to ElevenLabs WebRTC fallback.');
    pushTrace('Failover', 'Gemini Live primary failed -> ElevenLabs WebRTC fallback connected with hardware AEC.');
  } else if (provider === 'gemini-live') {
    pushTrace('Adapter', 'Primary set to Gemini Live (16kHz input / 24kHz output PCM + AudioWorkletNode).');
  } else {
    pushTrace('Adapter', 'Fallback selected: ElevenLabs Conversational AI over WebRTC + hardware AEC.');
  }
}

async function setMode(mode, { speakText = null, chime = false } = {}) {
  const prevMode = currentMode;
  currentMode = mode;
  const connected = mode !== 'idle';
  orbWrap.classList.toggle('is-idle', !connected);
  orbDot.classList.toggle('is-live', connected);
  document.querySelectorAll('[data-mode]').forEach(btn => {
    btn.setAttribute('aria-pressed', String(btn.dataset.mode === mode));
  });

  if (mode === 'idle') {
    stopSpeech();
    if (chime || prevMode !== 'idle') playChime(false);
    orbStateLabel.textContent = 'Idle · tap orb to connect';
    orb.setState({ connected: false, targetMode: 0, micEnergy: 0, aiEnergy: 0 });
    setToast('Session disconnected', 'Press down on the sphere to prefetch, then tap to open a live audio stream.');
    pushTrace('Session', 'Closed cleanly; 2-token ephemeral pool remains warm in background.');
    runtimeTools.flushPending();
  } else if (mode === 'listening') {
    stopSpeech();
    if (chime || prevMode === 'idle') playChime(true);
    if (prevMode === 'idle') {
      const tok = await demoPool.take({ contextKey: APP_BRIEFS[currentApp].contextKey });
      setTimeout(updateTelemetryUI, 20);
      pushTrace(
        currentProvider === 'gemini-live' ? 'Gemini Live' : 'ElevenLabs',
        `Connected using ${tok.token} (${APP_BRIEFS[currentApp].contextKey} · ${MODE_LABELS[currentRoutingMode]}); replenishing 2-token pool.`
      );
    }
    orbStateLabel.textContent = currentProvider === 'gemini-live'
      ? 'Listening · Gemini Live'
      : 'Listening · ElevenLabs Fallback';
    orb.setState({ connected: true, targetMode: 0 });
    setToast(`Listening · ${APP_BRIEFS[currentApp].label}`, APP_BRIEFS[currentApp].greeting);
    runtimeTools.flushPending();
  } else if (mode === 'speaking') {
    if (prevMode === 'idle') playChime(true);
    const line = speakText || SPEAK_LINES[currentApp];
    orbStateLabel.textContent = currentProvider === 'gemini-live'
      ? 'Speaking · barge-in ready'
      : 'Speaking · fallback · barge-in ready';
    orb.setState({ connected: true, targetMode: 1 });
    setToast('Speaking (Demo voice)', `"${line}"`);
    speakLine(line);
    pushTrace('Voice', `Streaming ${currentProvider === 'gemini-live' ? '24kHz PCM' : 'WebRTC'} reply; barge-in flush armed.`);
  } else if (mode === 'thinking') {
    stopSpeech();
    if (prevMode === 'idle') playChime(true);
    orbStateLabel.textContent = 'Warm worker running MCP tool';
    orb.setState({ connected: true, targetMode: 2 });
    setToast('Standing warm worker active', 'Querying MCP Connector Hub (80+ tools); quiet-moment delivery queued.');
    pushTrace('MCP Hub', 'The sample action went to an available assistant.');
  }
  updateTelemetryUI();
}

setInterval(() => {
  animTick += 0.14;
  if (currentMode === 'listening') {
    orb.setState({ micEnergy: 0.22 + Math.abs(Math.sin(animTick * 1.4)) * 0.45, aiEnergy: 0.04 });
  } else if (currentMode === 'speaking') {
    orb.setState({ micEnergy: 0.03, aiEnergy: 0.28 + Math.abs(Math.sin(animTick * 2.1)) * 0.56 });
  } else if (currentMode === 'thinking') {
    orb.setState({ micEnergy: 0.06, aiEnergy: 0.18 + Math.abs(Math.sin(animTick * 0.9)) * 0.22 });
  } else {
    orb.setState({ micEnergy: 0, aiEnergy: 0 });
  }
}, 50);

if (soundBtn) {
  soundBtn.addEventListener('click', () => {
    soundEnabled = !soundEnabled;
    if (!soundEnabled) stopSpeech();
    soundBtn.textContent = soundEnabled ? 'Audio: On' : 'Audio: Muted';
    soundBtn.setAttribute('aria-pressed', String(soundEnabled));
  });
}

orbWrap.addEventListener('pointerdown', () => {
  triggerPointerdownPrefetch(currentApp);
});
orbWrap.addEventListener('click', () => {
  setMode(currentMode === 'idle' ? 'listening' : 'idle', { chime: true });
});
orbWrap.addEventListener('keydown', e => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    setMode(currentMode === 'idle' ? 'listening' : 'idle', { chime: true });
  }
});

document.querySelectorAll('[data-provider]').forEach(btn => {
  btn.addEventListener('click', () => setProvider(btn.dataset.provider));
});

document.getElementById('btn-failover')?.addEventListener('click', () => {
  setProvider('elevenlabs', { viaFailover: true });
  if (currentMode === 'idle') setMode('listening', { chime: true });
});

document.getElementById('btn-rotate-pool')?.addEventListener('click', async () => {
  demoPool.clear();
  await demoPool.warm();
  updateTelemetryUI();
  pushTrace('Token Pool', `Rotated 2-token ephemeral pool -> ${demoPool.stats().available}/2 fresh tokens standing warm.`);
});

document.querySelectorAll('[data-mode]').forEach(btn => {
  btn.addEventListener('click', () => setMode(btn.dataset.mode));
});

document.querySelectorAll('[data-app]').forEach(btn => {
  btn.addEventListener('pointerdown', () => {
    triggerPointerdownPrefetch(btn.dataset.app);
  });
  btn.addEventListener('click', () => {
    const prevKey = APP_BRIEFS[currentApp].contextKey;
    currentApp = btn.dataset.app;
    const nextKey = APP_BRIEFS[currentApp].contextKey;
    runtimeTools.setScope({ project: currentApp, fn: currentRoutingMode });
    document.querySelectorAll('[data-app]').forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
    updateTelemetryUI();
    pushTrace(
      'switchContext',
      `Live mid-call switch ${prevKey} -> ${nextKey} (mode=${currentRoutingMode}) without dropping connection.`
    );
    setMode('speaking', { speakText: APP_BRIEFS[currentApp].greeting });
  });
});

document.querySelectorAll('[data-routing-mode]').forEach(btn => {
  btn.addEventListener('click', () => {
    const prevMode = currentRoutingMode;
    currentRoutingMode = btn.dataset.routingMode;
    runtimeTools.setScope({ project: currentApp, fn: currentRoutingMode });
    document.querySelectorAll('[data-routing-mode]').forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
    updateTelemetryUI();
    pushTrace(
      'switchContext',
      `Updated routing mode ${prevMode} -> ${currentRoutingMode} on ${APP_BRIEFS[currentApp].contextKey} (session stayed live).`
    );
    if (currentMode !== 'idle') {
      setToast(`Mode switched -> ${MODE_LABELS[currentRoutingMode]}`, `Active call stayed open on ${APP_BRIEFS[currentApp].contextKey}.`);
    }
  });
});

document.getElementById('btn-barge-in').addEventListener('click', () => {
  if (currentMode !== 'speaking') {
    setMode('speaking', { speakText: 'Starting a longer spoken update that you are about to interrupt mid-sentence using hardware echo cancellation.' });
  }
  setTimeout(() => {
    stopSpeech();
    setMode('listening');
    setToast('Instant barge-in triggered', 'Playback buffer flushed immediately; microphone captured new instruction.');
    pushTrace('Barge-in', 'AudioWorklet playback flushed; interrupted active speech cleanly.');
  }, 650);
});

document.getElementById('btn-late-result').addEventListener('click', () => {
  const msg = 'Your background build finished and passed all checks.';
  setMode('speaking', { speakText: msg });
  setToast('Quiet-moment late result delivered', `"${msg}"`);
  pushTrace('Late result', 'The assistant read the completed result aloud when playback was quiet.');
});

const tabButtons = [...document.querySelectorAll('[role="tab"]')];
const panels = [...document.querySelectorAll('[role="tabpanel"]')];
tabButtons.forEach(btn => {
  btn.addEventListener('click', () => {
    const targetId = btn.getAttribute('aria-controls');
    tabButtons.forEach(b => {
      const active = b === btn;
      b.setAttribute('aria-selected', String(active));
      b.tabIndex = active ? 0 : -1;
      b.classList.toggle('is-active', active);
      if (active) b.setAttribute('aria-current', 'location');
      else b.removeAttribute('aria-current');
    });
    panels.forEach(p => { p.hidden = p.id !== targetId; });
  });
});

demoPool.warm().then(() => {
  updateTelemetryUI();
  pushTrace('Ready', 'The sample voice service is ready. Press the voice button to prepare details from the selected view.');
});
}

if (typeof document !== 'undefined') {
  bootShowcase();
}
