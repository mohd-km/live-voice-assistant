import { mountLiquidSilverOrb } from './src/orb.js';

const APP_BRIEFS = {
  memory: { label: 'Memory', greeting: 'Memory loaded. Tasks, approvals, and calendar are ready. What do you need?' },
  research: { label: 'Research', greeting: 'On Research. Your active report outline and source queue are loaded.' },
  build: { label: 'Build', greeting: 'On Build. Your active repository, deploy status, and warm worker lane are ready.' },
  network: { label: 'Network', greeting: 'On Network. Outreach pipeline and contact timelines are loaded.' },
  operations: { label: 'Operations', greeting: 'On Operations. Finance, legal, and active project trackers are loaded.' },
  health: { label: 'Health', greeting: 'On Health. Private health boundary is active and daily logs are ready.' },
};

const SPEAK_LINES = {
  memory: 'You have two tasks due today and one pending approval in Memory. Want me to walk through them?',
  research: 'I pulled the latest sources for your active Research brief. Ready to synthesize the key takeaways whenever you are.',
  build: 'The latest Build deployment passed all checks on Vercel. Standing warm worker is ready for your next edit.',
  network: 'Two follow-ups are due in Network today, and your latest contact timelines are hydrated.',
  operations: 'Operations trackers are up to date with zero overdue filings or pending approvals.',
  health: 'Your Health log is current for today inside the private boundary. Ready for your next check-in.',
};

const orbCanvas = document.getElementById('orb-canvas');
const orbWrap = document.getElementById('orb-wrap');
const orbDot = document.getElementById('orb-dot');
const orbStateLabel = document.getElementById('orb-state-label');
const orbSurfaceBadge = document.getElementById('orb-surface-badge');
const orbToast = document.getElementById('orb-toast');
const traceList = document.getElementById('lva-trace');
const soundBtn = document.getElementById('btn-sound-toggle');

const orb = mountLiquidSilverOrb(orbCanvas);

let currentMode = 'idle';
let currentApp = 'memory';
let animTick = 0;
let soundEnabled = true;
let chimeCtx = null;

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

function setMode(mode, { speakText = null, chime = false } = {}) {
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
    setToast('Session disconnected', 'Tap the liquid-silver sphere to open a direct WebRTC stream.');
    pushTrace('WebRTC', 'Session closed cleanly; wake lock released.');
  } else if (mode === 'listening') {
    stopSpeech();
    if (chime || prevMode === 'idle') playChime(true);
    orbStateLabel.textContent = 'Listening · hardware AEC on';
    orb.setState({ connected: true, targetMode: 0 });
    setToast(`Listening · ${APP_BRIEFS[currentApp].label}`, APP_BRIEFS[currentApp].greeting);
    pushTrace('WebRTC', `Connected (${APP_BRIEFS[currentApp].label} specialist preloaded; hardware AEC active).`);
  } else if (mode === 'speaking') {
    if (prevMode === 'idle') playChime(true);
    const line = speakText || SPEAK_LINES[currentApp];
    orbStateLabel.textContent = 'Speaking · barge-in armed';
    orb.setState({ connected: true, targetMode: 1 });
    setToast('Speaking (Demo voice)', `"${line}"`);
    speakLine(line);
    pushTrace('Voice', 'Streaming spoken reply; barge-in listener armed.');
  } else if (mode === 'thinking') {
    stopSpeech();
    if (prevMode === 'idle') playChime(true);
    orbStateLabel.textContent = 'Warm worker running tool';
    orb.setState({ connected: true, targetMode: 2 });
    setToast('Standing warm worker active', 'Querying 80+ connector hub; quiet-moment delivery queued.');
    pushTrace('Worker', 'Dispatched to resident warm worker (0 ms cold start).');
  }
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

orbWrap.addEventListener('click', () => {
  setMode(currentMode === 'idle' ? 'listening' : 'idle', { chime: true });
});
orbWrap.addEventListener('keydown', e => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    setMode(currentMode === 'idle' ? 'listening' : 'idle', { chime: true });
  }
});

document.querySelectorAll('[data-mode]').forEach(btn => {
  btn.addEventListener('click', () => setMode(btn.dataset.mode));
});

document.querySelectorAll('[data-app]').forEach(btn => {
  btn.addEventListener('click', () => {
    currentApp = btn.dataset.app;
    orbSurfaceBadge.textContent = APP_BRIEFS[currentApp].label;
    document.querySelectorAll('[data-app]').forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
    pushTrace('Specialist', `Preloaded ${APP_BRIEFS[currentApp].label} context packet (<1 s) without covering workspace.`);
    setMode('speaking', { speakText: APP_BRIEFS[currentApp].greeting });
  });
});

document.getElementById('btn-barge-in').addEventListener('click', () => {
  if (currentMode !== 'speaking') {
    setMode('speaking', { speakText: 'Starting a longer spoken update that you are about to interrupt mid-sentence using hardware echo cancellation.' });
  }
  setTimeout(() => {
    stopSpeech();
    setMode('listening');
    setToast('Instant barge-in triggered', 'AI speech cut off immediately; microphone captured new instruction.');
    pushTrace('Barge-in', 'Hardware AEC detected user speech; interrupted active audio cleanly.');
  }, 650);
});

document.getElementById('btn-late-result').addEventListener('click', () => {
  const msg = 'Your background build finished and passed all checks.';
  setMode('speaking', { speakText: msg });
  setToast('Quiet-moment late result delivered', `"${msg}"`);
  pushTrace('Late result', 'Poll picked up completed warm-worker output and spoke it during quiet window.');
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

pushTrace('Ready', 'Liquid-silver WebGL2 orb initialized. Click Speaking (AI) or tap the sphere.');
