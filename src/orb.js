/**
 * Borderless Liquid-Silver WebGL2 Orb
 * Pure circular obsidian-chrome fluid sphere with zero outline and seamless radial feather.
 * Drives reactive ribbon flow from mic energy, AI output energy, active state, and mode mix.
 */
export function mountLiquidSilverOrb(canvas) {
  const gl = canvas.getContext('webgl2', {
    alpha: true,
    antialias: true,
    powerPreference: 'high-performance',
  });

  const state = {
    micEnergy: 0,
    aiEnergy: 0,
    targetMode: 0, // 0 = listening, 1 = speaking, 2 = tool running
    modeMix: 0,
    activeMix: 0,
    connected: false,
    destroyed: false,
  };

  if (!gl) {
    // Graceful Canvas 2D fallback if WebGL2 is unavailable
    const ctx = canvas.getContext('2d');
    const drawFallback = () => {
      if (state.destroyed) return;
      const w = (canvas.width = Math.max(320, canvas.clientWidth * 2));
      const h = (canvas.height = Math.max(320, canvas.clientHeight * 2));
      const r = w * (0.34 + (state.connected ? 0.04 : 0) + Math.max(state.micEnergy, state.aiEnergy) * 0.04);
      ctx.clearRect(0, 0, w, h);
      const grad = ctx.createRadialGradient(w * 0.44, h * 0.38, r * 0.08, w * 0.5, h * 0.5, r);
      grad.addColorStop(0, '#f8fafc');
      grad.addColorStop(0.45, '#94a3b8');
      grad.addColorStop(0.85, '#1e293b');
      grad.addColorStop(1, 'rgba(5,6,8,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, r, 0, Math.PI * 2);
      ctx.fill();
      requestAnimationFrame(drawFallback);
    };
    requestAnimationFrame(drawFallback);
    return {
      setState(patch) { Object.assign(state, patch); },
      destroy() { state.destroyed = true; },
    };
  }

  const vs = `#version 300 es
  in vec2 a_pos; out vec2 v_uv;
  void main(){ v_uv = a_pos * 0.5 + 0.5; gl_Position = vec4(a_pos, 0.0, 1.0); }`;

  const fs = `#version 300 es
  precision highp float;
  in vec2 v_uv; out vec4 outColor;
  uniform float u_time, u_mic, u_ai, u_mode, u_active;

  float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }
  float noise(vec2 p){
    vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
    return mix(mix(hash(i),hash(i+vec2(1,0)),f.x), mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x), f.y);
  }
  float fbm(vec2 p){
    float v=0.0, a=0.5; mat2 m=mat2(0.80,0.60,-0.60,0.80);
    for(int i=0;i<4;i++){ v+=a*noise(p); p=m*p*2.02; a*=0.5; } return v;
  }
  float field(vec2 p, float t, float e){
    vec2 q=vec2(fbm(p*1.35+vec2(t*.20,-t*.15)), fbm(p*1.35+vec2(-t*.17,t*.22)+3.1));
    vec2 r=vec2(fbm(p*1.75+2.2*q+vec2(t*(.25+e*.50),1.7)), fbm(p*1.75+2.2*q+vec2(-1.4,t*.23)));
    return fbm(p*1.55+(1.65+e*1.25)*r);
  }

  void main(){
    vec2 p = v_uv * 2.0 - 1.0;
    float e = max(u_mic, u_ai);
    float t = u_time;

    float baseR = 0.80 + u_active * 0.04 + e * 0.07;
    float normR = length(p) / max(0.2, baseR);
    if (normR > 1.0) discard;

    float z = sqrt(max(0.0001, 1.0 - normR * normR));
    vec3 sN = normalize(vec3(p / max(0.2, baseR), z));
    vec2 sp = (p / max(0.2, baseR)) / (0.60 + 0.40 * z);
    float eps = 0.014;
    float h  = field(sp, t, e);
    float hx = field(sp + vec2(eps, 0.0), t, e);
    float hy = field(sp + vec2(0.0, eps), t, e);
    vec3 wN = normalize(vec3((h - hx) * (2.1 + e * 1.6), (h - hy) * (2.1 + e * 1.6), 1.0));
    vec3 N = normalize(mix(sN, wN, 0.62 + e * 0.18));
    vec3 V = vec3(0.0, 0.0, 1.0);
    vec3 R = reflect(-V, N);

    float r1 = smoothstep(0.64, 0.96, dot(R, normalize(vec3(-0.45, 0.75, 0.48))));
    float r2 = smoothstep(0.74, 0.98, dot(R, normalize(vec3(0.66, -0.34, 0.67))));
    float c1 = pow(max(0.0, dot(R, normalize(vec3(0.14, 0.86, 0.49)))), 20.0);

    vec3 obsidian = vec3(0.020, 0.023, 0.028);
    vec3 silver   = vec3(0.88, 0.91, 0.96);
    vec3 listenC  = vec3(0.72, 0.84, 0.98);
    vec3 speakC   = vec3(0.96, 0.97, 1.00);
    vec3 thinkC   = vec3(0.74, 0.78, 0.92);

    vec3 accent = mix(listenC, speakC, clamp(u_mode, 0.0, 1.0));
    if (u_mode > 1.0) accent = mix(speakC, thinkC, clamp(u_mode - 1.0, 0.0, 1.0));

    vec3 col = mix(obsidian, silver * 0.42, smoothstep(0.28, 0.80, h));
    col += accent * (0.08 + u_active * 0.12 + e * 0.44) * smoothstep(0.32, 0.86, h);
    col += silver * r1 * (0.94 + e * 0.30);
    col += mix(silver, accent, 0.30) * r2 * 0.72;
    col += vec3(0.99, 0.995, 1.0) * c1 * 0.92;

    float edgeFade = smoothstep(1.0, 0.72, normR);
    outColor = vec4(col * edgeFade, edgeFade);
  }`;

  const mk = (type, src) => {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    return sh;
  };
  const pr = gl.createProgram();
  gl.attachShader(pr, mk(gl.VERTEX_SHADER, vs));
  gl.attachShader(pr, mk(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(pr);
  gl.useProgram(pr);

  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(pr, 'a_pos');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  const uT = gl.getUniformLocation(pr, 'u_time');
  const uM = gl.getUniformLocation(pr, 'u_mic');
  const uA = gl.getUniformLocation(pr, 'u_ai');
  const uMd = gl.getUniformLocation(pr, 'u_mode');
  const uAc = gl.getUniformLocation(pr, 'u_active');

  const resize = () => {
    const dpr = Math.max(2, window.devicePixelRatio || 1);
    const sz = Math.max(360, Math.round(canvas.clientWidth * dpr));
    if (canvas.width !== sz) {
      canvas.width = sz;
      canvas.height = sz;
      gl.viewport(0, 0, sz, sz);
    }
  };
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  resize();

  const t0 = performance.now();
  let rafId = 0;
  function loop() {
    if (state.destroyed) return;
    state.modeMix += (state.targetMode - state.modeMix) * 0.08;
    state.activeMix += ((state.connected ? 1.0 : 0.0) - state.activeMix) * 0.07;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1f(uT, (performance.now() - t0) / 1000);
    gl.uniform1f(uM, state.micEnergy);
    gl.uniform1f(uA, state.aiEnergy);
    gl.uniform1f(uMd, state.modeMix);
    gl.uniform1f(uAc, state.activeMix);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    rafId = requestAnimationFrame(loop);
  }
  rafId = requestAnimationFrame(loop);

  return {
    setState(patch) { Object.assign(state, patch); },
    getState() { return { ...state }; },
    destroy() {
      state.destroyed = true;
      cancelAnimationFrame(rafId);
      ro.disconnect();
    },
  };
}
