# Live Voice Assistant

Open-source WebRTC voice assistant interface and interactive portfolio showcase featuring a borderless glowing liquid-silver WebGL2 orb, Three-Bar Pulse signature icon, and direct browser-to-ElevenLabs Conversational AI WebRTC integration.

Live showcase: [talk.mohammed-km.in](https://talk.mohammed-km.in)

## Architecture Highlights

- **Direct WebRTC + Hardware AEC**: Browser connects directly to ElevenLabs Conversational AI over WebRTC with short-lived session tokens, giving full-duplex audio and instant barge-in without headphones.
- **Standing Warm Workers**: Pre-spawned resident workers execute tool requests with zero cold-start latency.
- **84-Connector Hub-and-Spoke Tools**: Read-only tools run inline during conversation; outward messages and spend remain behind explicit approval gates.
- **Spoken Specialist Mode Switching**: Launching from any app preloads that workspace's compact specialist briefing in under a second without covering the screen.
- **Quiet-Moment Late-Result Delivery**: Background tasks queue finished results and inject them cleanly during quiet pauses, falling back to Memory Hub if the session ended.
- **Zero-Button Liquid-Silver UI**: Custom WebGL2 fBm sphere (`src/orb.js`) paired with the Three-Bar Pulse SVG icon (`favicon.svg`).

## Files

- `src/orb.js` — Zero-dependency WebGL2 liquid-silver sphere renderer (with Canvas 2D fallback)
- `src/voice-session.js` — Sanitized ElevenLabs Conversational AI WebRTC + late-result polling adapter
- `favicon.svg` — Three-Bar Pulse signature icon
- `index.html`, `app.js`, `showcase.css` — Interactive portfolio prototype

## Local Preview

Serve with any static server:

```bash
npx serve .
```

## License

MIT
