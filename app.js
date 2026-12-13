import { mountLiquidSilverOrb } from './src/orb.js';

const APP_BRIEFS = {
  memory: { label: 'Memory', greeting: 'Memory loaded — tasks, approvals, and calendar ready. What do you need?' },
  research: { label: 'Research', greeting: 'On Research — active report outline and source queue loaded.' },
  build: { label: 'Build', greeting: 'On Build — active repository, deploy status, and worker lane ready.' },
  network: { label: 'Network', greeting: 'On Network — outreach pipeline and contact timelines loaded.' },
  operations: { label: 'Operations', greeting: 'On Operations — finance, legal, and active project trackers loaded.' },
  health: { label: 'Health', greeting: 'On Health — private health boundary active, daily logs ready.' },
};

const orbCanvas = document.getElementById('orb-canvas');
const orbWrap = document.getElementById('orb-wrap');
const orbDot = document.getElementById('orb-dot');
const orbStateLabel = document.getElementById('orb-state-label');
const orbSurfaceBadge = document.getElementById('orb-surface-badge');
const orbToast = document.getElementById('orb-toast');
const traceList = document.getElementById('lva-trace');

const orb = mountLiquidSilverOrb(orbCanvas);

let currentMode = 'idle';
let currentApp = 'memory';
let animTick = 0;

function pushTrace(tag, text) {
  const li = document.createElement('li');
  li.innerHTML = `<strong>${tag}</strong> · ${text}`;
  traceList.prepend(li);
  while (traceList.children.length > 8) traceList.lastChild.remove();
}

function setToast(title, body) {
  orbToast.innerHTML = `<strong>${title}</strong>${body}`;
}

function setMode(mode) {
  currentMode = mode;
  const connected = mode !== 'idle';
  orbWrap.classList.toggle('is-idle', !connected);
  orbDot.classList.toggle('is-live', connected);
  document.querySelectorAll('[data-mode]').forEach(btn => {
    btn.setAttribute('aria-pressed', String(btn.dataset.mode === mode));
  });

  if (mode === 'idle') {
    orbStateLabel.textContent = 'Idle · tap orb to connect';
    orb.setState({ connected: false, targetMode: 0, micEnergy: 0, aiEnergy: 0 });
    setToast('Session disconnected', 'Tap the liquid-silver sphere to open a direct WebRTC stream.');
    pushTrace('WebRTC', 'Session closed cleanly; wake lock released.');
  } else if (mode === 'listening') {
    orbStateLabel.textContent = 'Listening · hardware AEC on';
    orb.setState({ connected: true, targetMode: 0 });
    setToast(`Listening · ${APP_BRIEFS[currentApp].label}`, APP_BRIEFS[currentApp].greeting);
    pushTrace('WebRTC', `Connected (${APP_BRIEFS[currentApp].label} specialist preloaded; hardware AEC active).`);
  } else if (mode === 'speaking') {
    orbStateLabel.textContent = 'Speaking · barge-in armed';
    orb.setState({ connected: true, targetMode: 1 });
    setToast('Speaking (ElevenLabs WebRTC)', 'Interrupt at any moment — hardware AEC cuts output immediately.');
    pushTrace('Voice', 'Streaming low-latency spoken reply; barge-in listener armed.');
  } else if (mode === 'thinking') {
    orbStateLabel.textContent = 'Warm worker running tool';
    orb.setState({ connected: true, targetMode: 2 });
    setToast('Standing warm worker active', 'Querying 84-connector hub; quiet-moment delivery queued.');
    pushTrace('Worker', 'Dispatched to resident warm worker (0 ms cold start).');
  }
}

// Smooth reactive energy simulation for the interactive prototype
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

orbWrap.addEventListener('click', () => {
  setMode(currentMode === 'idle' ? 'listening' : 'idle');
});
orbWrap.addEventListener('keydown', e => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    setMode(currentMode === 'idle' ? 'listening' : 'idle');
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
    setToast(`Switched specialist -> ${APP_BRIEFS[currentApp].label}`, APP_BRIEFS[currentApp].greeting);
    pushTrace('Specialist', `Preloaded ${APP_BRIEFS[currentApp].label} context packet (<1 s) without covering workspace.`);
    if (currentMode === 'idle') setMode('listening');
  });
});

document.getElementById('btn-barge-in').addEventListener('click', () => {
  if (currentMode !== 'speaking') setMode('speaking');
  setTimeout(() => {
    setMode('listening');
    setToast('Instant barge-in triggered', 'AI output cleared in <120 ms; microphone immediately captured new instruction.');
    pushTrace('Barge-in', 'Hardware AEC detected user speech; interrupted active audio event cleanly.');
  }, 380);
});

document.getElementById('btn-late-result').addEventListener('click', () => {
  if (currentMode === 'idle') setMode('listening');
  setMode('speaking');
  setToast('Quiet-moment late result delivered', '"Your background build finished and passed all checks."');
  pushTrace('Late result', 'Poll picked up completed warm-worker output and injected during quiet window.');
});

// Tab switching matching Input Engine showcase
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

pushTrace('Ready', 'Liquid-silver WebGL2 orb initialized. Tap the sphere to start.');
