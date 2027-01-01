# Live Voice Assistant

A zero-dependency, browser-native voice assistant interface featuring a pluggable Gemini Live 16kHz/24kHz PCM WebSocket + `AudioWorkletNode` primary adapter, ElevenLabs WebRTC automatic fallback, a standing 2-token ephemeral pool, `pointerdown` context-keyed prefetch, live mid-call context/mode switching, and a borderless glowing liquid-silver WebGL2 orb.

**Live interactive showcase:** [talk.mohammed-km.in](https://talk.mohammed-km.in)

## Why this exists

Telephony voice agents carry PSTN audio compression and setup lag, while browser voice widgets often cover the screen, stall on cold token fetches, or drop the session whenever the user switches workspaces. This repository is the standalone MIT open-source edition extracted from the voice interface used across [Memory Hub](https://hub.mohammed-km.in), [Input Engine](https://input.mohammed-km.in), and [MCP Connector Hub](https://mcp.mohammed-km.in).

Private credentials and internal bridges are stripped out so any developer can drop the liquid-silver WebGL2 orb, Gemini Live PCM adapter, and ElevenLabs WebRTC fallback into any web app with zero build step.

## Adapter architecture

1. **Gemini Live primary (16kHz input / 24kHz output PCM WebSocket)**: `GeminiLiveSession` opens a direct `BidiGenerateContent` WebSocket with configurable endpoint, model, and setup payload. Microphone audio is resampled to signed 16-bit 16kHz PCM (`audio/pcm;rate=16000`) and model audio streams back as 24kHz PCM (`audio/pcm;rate=24000`).
2. **`AudioWorkletNode` pipeline with clean browser fallback**: `createAudioPipeline()` runs capture through an `AudioWorkletNode` processor (inline Blob module or custom URL) and schedules 24kHz playback with instant `flushPlayback()` on barge-in, automatically falling back to `ScriptProcessorNode` when `AudioWorkletNode` is unavailable.
3. **2-token standing ephemeral pool**: `createEphemeralTokenPool({ size: 2 })` keeps 2 warm short-lived tokens in RAM, rotates on consumption, replenishes in the background, and refreshes tokens before expiry so tap-to-talk avoids cold mint latency.
4. **ElevenLabs WebRTC automatic fallback**: `LiveVoiceSession` accepts `provider: 'gemini-live' | 'elevenlabs'` with `autoFallback: true`. If Gemini Live fails to connect, it fails over cleanly to ElevenLabs Conversational AI over WebRTC with hardware acoustic echo cancellation and quiet-moment late-result polling.
5. **`pointerdown` context-keyed prefetch**: `bindPointerdownPrefetch(element, getContext)` warms the token pool and caches the active context snapshot keyed by `contextKey` on `pointerdown` before `click` fires.
6. **Live mid-call context and mode switching**: `switchContext(contextKey, mode)` updates the active workspace context and routing mode mid-session over the open WebSocket (`clientContent`, `turnComplete: false`) or ElevenLabs contextual update channel without dropping the call.

## Files

- `src/gemini-live-session.js`: `GeminiLiveSession`, 16kHz/24kHz PCM framing & resampling helpers, `AudioWorkletNode` + fallback pipeline, and 2-token ephemeral pool
- `src/voice-session.js`: `LiveVoiceSession` orchestrator (`gemini-live` primary -> `elevenlabs` WebRTC fallback), `pointerdown` context-keyed prefetch, mid-call `switchContext()`, and `createTokenPool()`
- `src/orb.js`: Zero-dependency WebGL2 liquid-silver sphere renderer (with Canvas 2D fallback)
- `src/operator-tools.js` and `src/project-scope.js`: voice operator tools, project scoping and the background wait cap
- `test/*.test.mjs`: Zero-dependency Node.js unit tests (`npm test`)
- `favicon.svg` / `favicon.png`: Transparent pure-black Three-Bar Pulse signature mark
- `index.html`, `app.js`, `showcase.css`, `styles.css`, `secnav.js`: Interactive showcase (`talk.mohammed-km.in`)

## Quickstart

```bash
git clone https://github.com/mohd-km/live-voice-assistant.git
cd live-voice-assistant
```

For browser apps without a bundler, map `@elevenlabs/client` with an `<script type="importmap">` pointing at an ESM CDN (for example, `https://esm.sh/@elevenlabs/client`), or install it locally with `npm install @elevenlabs/client` when using a bundler.

```js
import { Conversation } from '@elevenlabs/client';
import { mountLiquidSilverOrb } from './src/orb.js';
import { LiveVoiceSession, createAudioPipeline } from './src/voice-session.js';

const orb = mountLiquidSilverOrb(document.getElementById('orb-canvas'));
const orbButton = document.getElementById('orb-wrap');

const pipeline = createAudioPipeline({
  onPcmFrame: (pcm16) => session.geminiSession?.sendAudioFrame(pcm16),
});

const session = new LiveVoiceSession({
  provider: 'gemini-live',
  autoFallback: true,
  sessionEndpoint: '/api/voice-session',
  gemini: {
    tokenEndpoint: '/api/gemini-live-token',
    audioPipeline: pipeline,
  },
  onMode: (mode) => orb.setState({ targetMode: mode === 'speaking' ? 1 : 0 }),
  onProviderFailover: ({ from, to, reason }) => console.warn(`Failover ${from} -> ${to}: ${reason}`),
  onUpdate: (u) => console.log('Late result:', u.text),
});

// Prefetch token + context snapshot on pointerdown before click
session.bindPointerdownPrefetch(orbButton, () => ({
  contextKey: 'build:workspace',
  app: 'build',
  title: 'Active Workspace',
}));

// Connect (tries Gemini Live primary, falls back to ElevenLabs WebRTC if needed)
await session.start({
  Conversation,
  contextKey: 'build:workspace',
  mode: 'specialist',
  startAudio: true,
});
orb.setState({ connected: true });

// Switch workspace context & routing mode mid-call without dropping the connection
await session.switchContext('research:brief', 'deep');
```

### Expected `/api/*` endpoint JSON shapes

- **`POST /api/gemini-live-token`** (`gemini.tokenEndpoint`), receives `{ provider, model, contextKey, context }` and returns:

```json
{
  "token": "<ephemeral-gemini-token>",
  "wsUrl": "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1alpha.BidiGenerateContent",
  "expiresAt": 1735344000000
}
```

  (`token` may also be returned as `ephemeralToken` or `accessToken`; `wsUrl` and epoch-ms `expiresAt` are optional.)

- **`POST /api/voice-session`** (`sessionEndpoint` for ElevenLabs fallback), receives `{ app, title, tab, entityType, entityId, contextKey }` and returns:

```json
{
  "conversationToken": "<elevenlabs-webrtc-token>",
  "callRef": "<call-reference-id>",
  "dynamicVariables": { "app": "build" }
}
```

  While connected, `GET /api/voice-session?action=poll&callRef=<callRef>` returns `{ "updates": [{ "text": "..." }] }` for late-result polling.

## Voice operator tools

Six tools you can declare on a Gemini Live session (`operatorToolDeclarations()` in `src/operator-tools.js`). Every backend is injected, so they run against your own bridge, store and alerts:

- **`brief_me`**: builds a decision deck that reads out in 90 seconds or less with no model call. Each fullscreen stage card has Retry, Approve and Open taps.
- **`dispatch_parallel`**: starts up to five tasks at once and binds a completion alert to each run.
- **`configure_project_view`**: changes dashboard settings by voice. Only `title`, `pinned`, `hidden`, `order` and `layout` can change.
- **`handoff_to_ide`**, **`log_friction`** and **`switch_machine`**: hand the project to your IDE, record what slowed you down, and choose which machine runs the work.

`src/project-scope.js` keeps the active project and function across turns (`createProjectScope()`) and refuses calls that name another project. `createBackgroundRunner()` waits 5500 ms for a result, then returns a running reference so the call keeps moving, and speaks the finished result once the session is idle.

In `app.js`, `createRuntimeToolDispatcher()` wires all six operator tools behind `createProjectScope()` and `createBackgroundRunner()`. It is opt-in and disabled by default (`enabled: false`), returning `operator_tools_disabled` and an empty `declarations` list until enabled explicitly. `readOperatorConfig(env)` parses the settings below without touching globals, and the showcase entrypoint updates the active scope on app/mode switches and flushes queued spoken updates when playback returns to idle or listening.

```js
import { createRuntimeToolDispatcher, readOperatorConfig } from './app.js';

const config = readOperatorConfig({
  OPERATOR_TOOLS_ENABLED: 'true',
  BRIDGE_URL: 'https://bridge.example.com',
  BRIDGE_TOKEN: 'your-token',
  BACKGROUND_WAIT_CAP_MS: '5500',
  MACHINES: 'laptop,server',
});

const dispatcher = createRuntimeToolDispatcher({
  ...config,
  project: 'build',
  fn: 'specialist',
  isIdle: () => true,
  speak: (line) => console.log(line),
});

const result = await dispatcher.dispatch('switch_machine', { machine: 'server' });
```

## Configuration

Copy `.env.example` to `.env` (or set the same names in your host). The browser code itself has no secrets; these values belong to the small backend that mints tokens.

| Variable | Purpose |
|---|---|
| `GEMINI_API_KEY`, `GEMINI_LIVE_MODEL` | Gemini Live primary session and the model to use |
| `ELEVENLABS_API_KEY`, `ELEVENLABS_AGENT_ID` | ElevenLabs WebRTC fallback |
| `TOKEN_POOL_SIZE`, `TOKEN_TTL_MS` | Standing ephemeral token pool size and lifetime |
| `OPERATOR_TOOLS_ENABLED` | Opt-in flag (`true` or `false`) for the runtime operator tool dispatcher (default `false`) |
| `BRIDGE_URL`, `BRIDGE_TOKEN` | Bridge used by the operator tools |
| `MCP_GATEWAY_URL`, `MCP_GATEWAY_TOKEN` | Optional tool gateway for spoken tool calls |
| `BACKGROUND_WAIT_CAP_MS` | How long a tool may block the call before it runs in the background |
| `MACHINES` | Comma-separated machine names for `switch_machine` |

## Interconnections

`live-voice-assistant` works standalone or wired into the surrounding open-source workspace stack:

- **[Input Engine](https://input.mohammed-km.in)** (`mohd-km/input-engine`), Shared composer dock where the Three-Bar Pulse button binds `bindPointerdownPrefetch()` and morphs in-place into the live orb with the active screen's `contextKey` preloaded.
- **[Memory Hub](https://hub.mohammed-km.in)** (`mohd-km/memory-hub`), Serves workspace context snapshots for `contextKey` prefetches, receives late-result updates after hang-up, and holds approval gates for outward actions.
- **[MCP Connector Hub](https://mcp.mohammed-km.in)** (`mohd-km/mcp-connector-hub`), Executes read-only tool calls triggered mid-call across 80+ connectors while keeping outward sends and spend behind explicit confirmation.

### Connecting them in your own stack

1. Point `gemini.tokenEndpoint` (and fallback `sessionEndpoint`) at your backend token minter.
2. Have your token minter pull the compact context packet for `contextKey` from your `memory-hub` instance (or any JSON context store).
3. Mount the orb inside your `input-engine` dock and pass the active route/app as `contextKey` to `bindPointerdownPrefetch()` and `switchContext()`.
4. Wire tool declarations in `gemini.setup.tools` to your `mcp-connector-hub` HTTP/MCP gateway so spoken tool calls execute cleanly and return results during quiet moments.

## Local preview & tests

```bash
npm test
npm run preview
```

## License

MIT
