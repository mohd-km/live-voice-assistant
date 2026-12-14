# Live Voice Assistant

A zero-dependency, browser-native WebRTC voice assistant interface featuring a borderless glowing liquid-silver WebGL2 orb, Three-Bar Pulse signature icon, hardware acoustic echo cancellation, instant barge-in, standing warm workers, and quiet-moment late-result delivery.

**Live interactive showcase:** [talk.mohammed-km.in](https://talk.mohammed-km.in)

## Why this exists

Telephony voice agents carry PSTN audio compression and setup lag, while browser voice widgets often cover the screen or freeze while waiting on tools. This repository is the standalone MIT open-source edition extracted from the direct WebRTC Voice PWA Mohammed KM uses daily across his personal workspace apps ([Memory Hub](https://hub.mohammed-km.in), [Research Desk](https://desk.mohammed-km.in), [Build Pipeline](https://builder.mohammed-km.in), [People Network](https://people.mohammed-km.in), and [Input Engine](https://input.mohammed-km.in)).

Private credentials and internal bridges are stripped out so any developer can mount the liquid-silver WebGL2 orb and WebRTC session adapter in minutes with zero build step.

## Architecture highlights

1. **Direct WebRTC + hardware AEC** — Browser opens a direct WebRTC stream to ElevenLabs Conversational AI via short-lived signed tokens, enabling full-duplex barge-in without headphones.
2. **Standing WebRTC token pool + page-load prefetch** — `createTokenPool()` keeps one warm short-lived token in RAM (zero minutes billed until a client connects) and `session.prefetch()` preloads the active workspace context on page load, cutting activation latency from ~300 ms to under 5 ms.
3. **Standing warm workers** — Pre-spawned resident workers execute tool calls with zero cold-start latency.
4. **80+ connector hub-and-spoke tools** — Read-only connectors execute inline; outward sends and spend stay behind explicit approval gates.
5. **Spoken specialist mode switching** — Launching from the Input Engine dock morphs the Three-Bar Pulse icon in-place into the pulsing orb with active screen context preloaded in under a second.
6. **Quiet-moment late-result delivery** — Background runs inject finished results during quiet pauses while connected, or land in Memory Hub after hang-up.

## Files

- `src/orb.js` — Zero-dependency WebGL2 liquid-silver sphere renderer (with Canvas 2D fallback)
- `src/voice-session.js` — Sanitized ElevenLabs Conversational AI WebRTC adapter with `prefetch()`, `createTokenPool()`, and late-result polling
- `test/voice-session.test.mjs` — Zero-dependency Node.js unit tests (`npm test`)
- `favicon.svg` / `favicon.png` — Transparent pure-black Three-Bar Pulse signature mark
- `index.html`, `app.js`, `showcase.css`, `styles.css`, `secnav.js` — Interactive portfolio prototype

## Quickstart

```js
import { Conversation } from '@elevenlabs/client';
import { mountLiquidSilverOrb } from './src/orb.js';
import { LiveVoiceSession } from './src/voice-session.js';

const orb = mountLiquidSilverOrb(document.getElementById('orb-canvas'));
const session = new LiveVoiceSession({
  sessionEndpoint: '/api/voice-session',
  onMode: (mode) => orb.setState({ targetMode: mode === 'speaking' ? 1 : 0 }),
  onUpdate: (u) => console.log('Late result:', u.text),
});

// Prefetch on page load so tapping the orb connects immediately
await session.prefetch({ app: 'build', title: 'Active Workspace' });

await session.start({ Conversation, app: 'build', title: 'Active Workspace' });
orb.setState({ connected: true });
```

## Local preview & tests

```bash
npm test
python3 -m http.server 8000
```

## License

MIT
