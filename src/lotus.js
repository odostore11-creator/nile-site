'use strict';
// The lotus made of light behind the home hero. Each grain of light remembers its place in the logo: swipe or move the
// mouse through it and it scatters like water, let go and it flows back home. A tap drops a ripple.
// Built to be light: 16k grains on phones (up to ~37k on computers), a small water grid, no bloom. It runs only while
// the hero is on screen and the tab is open, steps down by itself on a slow phone (and switches off if still slow), and
// isn't started at all with "reduce motion", without WebGL2, or before the page has finished loading. Loaded by site.js.
(() => {
  const cv = document.querySelector('canvas.hero-lotus');
  if (!cv || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const panel = cv.parentElement;
  const gl = cv.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' });
  if (!gl) return;
  const full = !!gl.getExtension('EXT_color_buffer_float');
  if (!full && !gl.getExtension('EXT_color_buffer_half_float')) return;

  const phone = matchMedia('(pointer: coarse)').matches || Math.min(screen.width, screen.height) < 600;
  let S = phone ? 128 : 192, N = S * S;                 // 16,384 or 36,864 grains
  const SIM = 48, ITERS = 8, CURL = 18, FORCE = 7000;

  // ---------- shaders ----------
  const VS = `#version 300 es
  precision highp float; in vec2 aPos; uniform vec2 texel; out vec2 vUv, vL, vR, vT, vB;
  void main(){ vUv=aPos*.5+.5; vL=vUv-vec2(texel.x,0.); vR=vUv+vec2(texel.x,0.); vT=vUv+vec2(0.,texel.y); vB=vUv-vec2(0.,texel.y); gl_Position=vec4(aPos,0.,1.); }`;
  const FH = `#version 300 es
  precision highp float; precision highp sampler2D; in vec2 vUv, vL, vR, vT, vB; out vec4 o;
  `;
  const FS = {
    splat: `uniform sampler2D uT; uniform float aspect, radius; uniform vec3 color; uniform vec2 point;
      void main(){ vec2 p=vUv-point; p.x*=aspect; o=vec4(texture(uT,vUv).xyz+exp(-dot(p,p)/radius)*color,1.); }`,
    advect: `uniform sampler2D uVel; uniform vec2 texel; uniform float dt, diss;
      void main(){ o=texture(uVel, vUv-dt*texture(uVel,vUv).xy*texel)/(1.+diss*dt); }`,
    divergence: `uniform sampler2D uVel;
      void main(){ float L=texture(uVel,vL).x, R=texture(uVel,vR).x, T=texture(uVel,vT).y, B=texture(uVel,vB).y; vec2 C=texture(uVel,vUv).xy;
        if(vL.x<0.)L=-C.x; if(vR.x>1.)R=-C.x; if(vT.y>1.)T=-C.y; if(vB.y<0.)B=-C.y; o=vec4(.5*(R-L+T-B),0.,0.,1.); }`,
    curl: `uniform sampler2D uVel;
      void main(){ o=vec4(.5*(texture(uVel,vR).y-texture(uVel,vL).y-texture(uVel,vT).x+texture(uVel,vB).x),0.,0.,1.); }`,
    vorticity: `uniform sampler2D uVel, uCurl; uniform float curl, dt;
      void main(){ float L=texture(uCurl,vL).x, R=texture(uCurl,vR).x, T=texture(uCurl,vT).x, B=texture(uCurl,vB).x, C=texture(uCurl,vUv).x;
        vec2 f=.5*vec2(abs(T)-abs(B),abs(R)-abs(L)); f/=length(f)+1e-4; f*=curl*C; f.y*=-1.;
        o=vec4(clamp(texture(uVel,vUv).xy+f*dt,-800.,800.),0.,1.); }`,
    pressure: `uniform sampler2D uP, uDiv;
      void main(){ o=vec4((texture(uP,vL).x+texture(uP,vR).x+texture(uP,vT).x+texture(uP,vB).x-texture(uDiv,vUv).x)*.25,0.,0.,1.); }`,
    gradient: `uniform sampler2D uP, uVel;
      void main(){ o=vec4(texture(uVel,vUv).xy-vec2(texture(uP,vR).x-texture(uP,vL).x, texture(uP,vT).x-texture(uP,vB).x),0.,1.); }`,
    // each grain: carried by the water, pulled home by memory (every grain remembers at its own moment, so it returns as a wave)
    update: `uniform sampler2D uState, uHome, uVel; uniform vec2 simTexel; uniform float dt, memory, T;
      float h1(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)))*43758.5453); }
      void main(){
        ivec2 c=ivec2(gl_FragCoord.xy); vec4 s=texelFetch(uState,c,0), h=texelFetch(uHome,c,0);
        vec2 p=s.xy, v=s.zw;
        float mem=smoothstep(h.z*.55, h.z*.55+.45, memory);
        v=mix(v, texture(uVel,p).xy*simTexel, 1.-exp(-dt*mix(9.,2.2,mem)));
        v+=(h.xy-p)*(30.*mem)*dt; v*=exp(-dt*mem*8.);
        v+=(vec2(h1(vec2(c)+fract(T*.37)*97.), h1(vec2(c).yx+fract(T*.71)*53.))-.5)*.0006*(.15+mem);
        p+=v*dt;
        if(p.x<0.){p.x=0.;v.x=abs(v.x)*.3;} if(p.x>1.){p.x=1.;v.x=-abs(v.x)*.3;}
        if(p.y<0.){p.y=0.;v.y=abs(v.y)*.3;} if(p.y>1.){p.y=1.;v.y=-abs(v.y)*.3;}
        o=vec4(p,v); }`,
    fade: `uniform float fade; void main(){ o=vec4(0.,0.,0.,fade); }`,
    // light → canvas: soft tone curve, alpha from brightness so the teal panel shows through
    comp: `uniform sampler2D uScene; uniform float level; void main(){ vec3 c=texture(uScene,vUv).rgb; c=(1.-exp(-c*1.5))*level; o=vec4(c, max(c.r,max(c.g,c.b))); }`,
  };
  const PVS = `#version 300 es
  precision highp float; uniform sampler2D uState, uCol; uniform int S; uniform float bright, psize; out vec3 col;
  void main(){ ivec2 c=ivec2(gl_VertexID%S, gl_VertexID/S); vec4 s=texelFetch(uState,c,0);
    gl_Position=vec4(s.xy*2.-1.,0.,1.); gl_PointSize=psize;
    float sp=length(s.zw); vec3 b=texelFetch(uCol,c,0).rgb;
    col=mix(b, vec3(1.,.62,.48), smoothstep(.12,.6,sp)*.55)*bright*(1.+sp*2.5); }`;   // fast grains glow coral
  const PFS = `#version 300 es
  precision highp float; in vec3 col; out vec4 o; void main(){ o=vec4(col,1.); }`;

  function sh(type, src) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; }
  function prog(vs, fs) {
    const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
    gl.bindAttribLocation(p, 0, 'aPos'); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {}; for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) { const n = gl.getActiveUniform(p, i).name; u[n] = gl.getUniformLocation(p, n); }
    return () => { gl.useProgram(p); return u; };
  }
  let P;
  try { P = Object.fromEntries(Object.entries(FS).map(([k, v]) => [k, prog(VS, FH + v)])); P.points = prog(PVS, PFS); } catch { return; }

  const quad = gl.createVertexArray(); gl.bindVertexArray(quad);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const empty = gl.createVertexArray();

  const F16 = [gl.RGBA16F, gl.HALF_FLOAT], F32 = full ? [gl.RGBA32F, gl.FLOAT] : F16;
  function tex(w, h, [ifmt, type], filter, data = null) {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, w, h, 0, gl.RGBA, type, data); return t;
  }
  function fbo(w, h, fmt = F16, filter = gl.LINEAR, data = null) {
    const t = tex(w, h, fmt, filter, data), f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, f); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    if (!data) { gl.viewport(0, 0, w, h); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); }
    return { t, f, w, h, bind(i) { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, t); return i; }, free() { gl.deleteTexture(t); gl.deleteFramebuffer(f); } };
  }
  function dbl(w, h, fmt, filter, data) { let a = fbo(w, h, fmt, filter, data), b = fbo(w, h, fmt, filter, data);
    return { w, h, get read() { return a; }, get write() { return b; }, swap() { [a, b] = [b, a]; }, free() { a.free(); b.free(); } }; }
  function blit(t) { if (t) { gl.bindFramebuffer(gl.FRAMEBUFFER, t.f); gl.viewport(0, 0, t.w, t.h); } else { gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, cv.width, cv.height); }
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); }

  // ---------- where the logo sits, and each grain's home in it ----------
  // The logo's own shapes (assets/logo/mark.svg, 100×100), recoloured to read as light on the teal panel.
  const SHAPES = [
    ['M50 12 C61.5 25 65 43 50 63 C35 43 38.5 25 50 12 Z', 'fill', '#bff0e4'],
    ['M46.5 66 C32 64.5 18.5 54 15 35 C30.5 37.5 42.5 48 46.5 66 Z', 'fill', '#7fe3cf'],
    ['M53.5 66 C68 64.5 81.5 54 85 35 C69.5 37.5 57.5 48 53.5 66 Z', 'fill', '#7fe3cf'],
    ['M16 79 C26.5 71.5 37.5 86.5 50 79 S 73.5 71.5 84 79', 6.5, '#c4f4ea'],
    ['M30 90.5 C37 86 43.5 95 50 90.5 S 63 86 70 90.5', 4.5, '#5cc9b5'],
  ];
  const LS = 320, lc = document.createElement('canvas'); lc.width = lc.height = LS;
  const lx = lc.getContext('2d', { willReadFrequently: true }); lx.scale(LS / 100, LS / 100); lx.lineCap = 'round';
  for (const [d, how, c] of SHAPES) { const p = new Path2D(d); if (how === 'fill') { lx.fillStyle = c; lx.fill(p); } else { lx.strokeStyle = c; lx.lineWidth = how; lx.stroke(p); } }
  const px = lx.getImageData(0, 0, LS, LS).data, filled = [];
  for (let i = 0; i < LS * LS; i++) if (px[i * 4 + 3] > 140) filled.push(i);

  let W = 0, H = 0, vel, pres, div, curlF, scene, state, homeTex, colTex, logoPx = 1;
  // The logo is centred on the headline block, sized to sit behind it.
  function place() {
    const r = panel.getBoundingClientRect(), txt = panel.querySelector('.hero-text')?.getBoundingClientRect() || r;
    const cx = (txt.left + txt.width / 2 - r.left) / r.width, cy = 1 - (txt.top + txt.height * .44 - r.top) / r.height;
    const size = Math.min(r.width * (phone ? 1.05 : .7), Math.max(txt.height * 1.35, 300), 720);
    return { cx, cy, sx: size / r.width, sy: size / r.height, size };
  }
  function bakeHomes() {
    const { cx, cy, sx, sy, size } = place(), home = new Float32Array(N * 4), col = new Uint8Array(N * 4);
    for (let k = 0; k < N; k++) {
      const idx = filled[(Math.random() * filled.length) | 0], x = idx % LS, y = (idx / LS) | 0;
      home[k * 4] = cx + ((x + Math.random()) / LS - .5) * sx; home[k * 4 + 1] = cy - ((y + Math.random()) / LS - .5) * sy; home[k * 4 + 2] = Math.random();
      col[k * 4] = px[idx * 4]; col[k * 4 + 1] = px[idx * 4 + 1]; col[k * 4 + 2] = px[idx * 4 + 2]; col[k * 4 + 3] = 255;
    }
    if (homeTex) { gl.deleteTexture(homeTex); gl.deleteTexture(colTex); }
    homeTex = tex(S, S, F32, gl.NEAREST, full ? home : toHalf(home)); colTex = tex(S, S, [gl.RGBA8, gl.UNSIGNED_BYTE], gl.NEAREST, col);
    logoPx = (filled.length / (LS * LS)) * (size * dpr) ** 2; // the logo's area in canvas pixels
  }
  function toHalf(f) { const u = new Uint16Array(f.length), b = new Float32Array(1), i = new Uint32Array(b.buffer);
    for (let k = 0; k < f.length; k++) { b[0] = f[k]; const x = i[0], e = ((x >> 23) & 255) - 112, m = x & 0x7fffff;
      u[k] = (x >> 16 & 0x8000) | (e <= 0 ? 0 : e >= 31 ? 0x7c00 : (e << 10) | (m >> 13)); } return u; }
  function initGrains() {
    const d = new Float32Array(N * 4);
    for (let i = 0; i < N; i++) { d[i * 4] = Math.random(); d[i * 4 + 1] = Math.random(); }
    if (state) state.free(); state = dbl(S, S, F32, gl.NEAREST, full ? d : toHalf(d));
  }
  let dpr = 1;
  function resize() {
    const r = panel.getBoundingClientRect(); dpr = Math.min(devicePixelRatio || 1, phone ? 1.25 : 1.5);
    const w = Math.max(2, Math.round(r.width * dpr)), h = Math.max(2, Math.round(r.height * dpr));
    if (w === W && h === H) return false;
    W = w; H = h; cv.width = w; cv.height = h;
    [vel, pres, div, curlF, scene].forEach(x => x && x.free());
    const a = W / H, sw = a >= 1 ? Math.round(SIM * a) : SIM, shh = a >= 1 ? SIM : Math.round(SIM / a);
    vel = dbl(sw, shh); pres = dbl(sw, shh); div = fbo(sw, shh); curlF = fbo(sw, shh); scene = fbo(W, H);
    return true;
  }

  // ---------- water ----------
  function splat(x, y, dx, dy, rs = 1) {
    const u = P.splat(), a = W / H; gl.uniform2f(u.texel, 1 / vel.w, 1 / vel.h);
    gl.uniform1i(u.uT, vel.read.bind(0)); gl.uniform1f(u.aspect, a); gl.uniform2f(u.point, x, y); gl.uniform3f(u.color, dx, dy, 0);
    gl.uniform1f(u.radius, .004 * rs * (a > 1 ? a : 1)); blit(vel.write); vel.swap();
  }
  function water(dt) {
    const tx = [1 / vel.w, 1 / vel.h];
    let u = P.curl(); gl.uniform2f(u.texel, ...tx); gl.uniform1i(u.uVel, vel.read.bind(0)); blit(curlF);
    u = P.vorticity(); gl.uniform2f(u.texel, ...tx); gl.uniform1i(u.uVel, vel.read.bind(0)); gl.uniform1i(u.uCurl, curlF.bind(1));
    gl.uniform1f(u.curl, CURL); gl.uniform1f(u.dt, dt); blit(vel.write); vel.swap();
    u = P.divergence(); gl.uniform2f(u.texel, ...tx); gl.uniform1i(u.uVel, vel.read.bind(0)); blit(div);
    u = P.pressure(); gl.uniform2f(u.texel, ...tx); gl.uniform1i(u.uDiv, div.bind(0));
    for (let i = 0; i < ITERS; i++) { gl.uniform1i(u.uP, pres.read.bind(1)); blit(pres.write); pres.swap(); }
    u = P.gradient(); gl.uniform2f(u.texel, ...tx); gl.uniform1i(u.uP, pres.read.bind(0)); gl.uniform1i(u.uVel, vel.read.bind(1)); blit(vel.write); vel.swap();
    u = P.advect(); gl.uniform2f(u.texel, ...tx); gl.uniform1f(u.dt, dt); gl.uniform1f(u.diss, .3); gl.uniform1i(u.uVel, vel.read.bind(0)); blit(vel.write); vel.swap();
  }

  // ---------- touch / mouse (the page still scrolls: touch listeners are passive) ----------
  let memory = 0, lastStir = -1e9, holdUntil = 0;
  const ptrs = new Map();
  const uv = (x, y) => { const r = panel.getBoundingClientRect(); return [(x - r.left) / r.width, 1 - (y - r.top) / r.height]; };
  function move(id, x, y, down) {
    const [u, v] = uv(x, y); let p = ptrs.get(id);
    if (!p) { p = { x: u, y: v, px: u, py: v, down, travel: 0 }; ptrs.set(id, p); return; }
    p.px = p.x; p.py = p.y; p.x = u; p.y = v; p.moved = true; p.down = down; p.travel += Math.hypot(u - p.px, v - p.py);
  }
  function ripple(x, y) { for (let i = 0; i < 10; i++) { const a = i / 10 * 6.283; splat(x + Math.cos(a) * .004, y + Math.sin(a) * .004, Math.cos(a) * 700, Math.sin(a) * 700, .7); } memory = Math.min(memory, .08); }
  panel.addEventListener('pointermove', e => { if (e.pointerType === 'mouse') move('m', e.clientX, e.clientY, e.buttons > 0); });
  panel.addEventListener('pointerdown', e => { if (e.pointerType === 'mouse') { ptrs.delete('m'); move('m', e.clientX, e.clientY, true); ptrs.get('m').travel = 0; } });
  panel.addEventListener('pointerup', e => { const p = ptrs.get('m'); if (e.pointerType === 'mouse' && p && p.travel < .006) ripple(p.x, p.y); });
  panel.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') ptrs.delete('m'); });
  panel.addEventListener('touchstart', e => { for (const t of e.changedTouches) { move(t.identifier, t.clientX, t.clientY, true); } }, { passive: true });
  panel.addEventListener('touchmove', e => { for (const t of e.changedTouches) move(t.identifier, t.clientX, t.clientY, true); }, { passive: true });
  const tend = e => { for (const t of e.changedTouches) { const p = ptrs.get(t.identifier); if (p && p.travel < .01 && e.type === 'touchend') ripple(p.x, p.y); ptrs.delete(t.identifier); } };
  panel.addEventListener('touchend', tend, { passive: true }); panel.addEventListener('touchcancel', tend, { passive: true });
  function stir(now) {
    const a = W / H;
    for (const p of ptrs.values()) { if (!p.moved) continue; p.moved = false;
      let dx = p.x - p.px, dy = p.y - p.py; const sp = Math.hypot(dx, dy);
      if (a < 1) dx *= a; else dy /= a;
      const k = p.down ? 1 : .35; splat(p.x, p.y, dx * FORCE * k, dy * FORCE * k, p.down ? 1 : .7);
      if (sp > .0008 && (p.down || sp > .004)) lastStir = now; }
  }

  // ---------- loop: only while the hero is on screen ----------
  let running = false, visible = false, raf = 0, last = 0, ambientT = 0, started = 0, frames = 0, slowT = 0, steps = 0;
  function frame(now) {
    raf = 0; if (!running) return;
    const gap = (now - last) / 1000, dt = Math.min(gap, 1 / 30); last = now;
    if (gl.isContextLost()) return;
    if (resize()) bakeHomes();
    const still = now - lastStir < 220 || now < holdUntil;
    memory += ((still ? 0 : 1) - memory) * (1 - Math.exp(-dt * (still ? 10 : .9)));
    if (now - ambientT > 2800) { ambientT = now; splat(.15 + Math.random() * .7, .15 + Math.random() * .7, (Math.random() - .5) * 200, (Math.random() - .5) * 200, 1.2); }
    stir(now);
    gl.disable(gl.BLEND); gl.bindVertexArray(quad); water(dt);
    let u = P.update(); gl.uniform2f(u.texel, 1 / S, 1 / S);
    gl.uniform1i(u.uState, state.read.bind(0)); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, homeTex); gl.uniform1i(u.uHome, 1);
    gl.uniform1i(u.uVel, vel.read.bind(2)); gl.uniform2f(u.simTexel, 1 / vel.w, 1 / vel.h);
    gl.uniform1f(u.dt, dt); gl.uniform1f(u.memory, memory); gl.uniform1f(u.T, now / 1000); blit(state.write); state.swap();
    // long-exposure: dim what was there, then add this moment's light
    const fade = .62 + .3 * (1 - memory), ps = phone ? 1.6 : 1.4;
    gl.enable(gl.BLEND); gl.blendFunc(gl.ZERO, gl.SRC_ALPHA); u = P.fade(); gl.uniform1f(u.fade, fade); blit(scene);
    gl.blendFunc(gl.ONE, gl.ONE); gl.bindVertexArray(empty); u = P.points();
    gl.uniform1i(u.uState, state.read.bind(0)); gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, colTex); gl.uniform1i(u.uCol, 1);
    gl.uniform1i(u.S, S); gl.uniform1f(u.psize, ps * dpr);
    gl.uniform1f(u.bright, Math.min(1.2, .55 * (1 - fade) * logoPx / (N * (ps * dpr) ** 2)));
    gl.bindFramebuffer(gl.FRAMEBUFFER, scene.f); gl.viewport(0, 0, W, H); gl.drawArrays(gl.POINTS, 0, N);
    gl.bindVertexArray(quad); gl.disable(gl.BLEND);
    u = P.comp(); gl.uniform2f(u.texel, 1 / W, 1 / H); gl.uniform1i(u.uScene, scene.bind(0)); gl.uniform1f(u.level, .42 + .4 * (1 - memory)); blit(null);
    guard(now, gap);
    raf = requestAnimationFrame(frame);
  }
  // A slow phone: fewer grains; still slow: switch off quietly (the hero is fine without it).
  function guard(now, gap) {
    if (now - started < 1500) return;
    if (gap > .25) { frames = 0; slowT = 0; return; } // a paused/background tab, not a slow phone
    frames++; slowT += gap;
    if (frames < 60) return;
    const fps = frames / slowT; frames = 0; slowT = 0;
    if (fps >= 40) return;
    if (++steps <= 2 && S > 64) { S = S > 128 ? 128 : S === 128 ? 90 : 64; N = S * S; initGrains(); bakeHomes(); memory = .4; return; }
    stop(); cv.classList.remove('on'); setTimeout(() => cv.remove(), 1500);
  }
  function go() { if (running || !visible || document.hidden) return; running = true; last = performance.now(); started = started || last; raf = requestAnimationFrame(frame); }
  function stop() { running = false; if (raf) cancelAnimationFrame(raf); raf = 0; }
  const sync = () => (visible && !document.hidden ? go() : stop());
  new IntersectionObserver(es => { visible = es[0].isIntersecting; sync(); }, { rootMargin: '80px' }).observe(panel);
  document.addEventListener('visibilitychange', sync);
  cv.addEventListener('webglcontextlost', e => { e.preventDefault(); stop(); cv.remove(); });

  resize(); initGrains(); bakeHomes();
  // ?lotus-debug: step frames by hand (for testing when the tab is in the background) and time them.
  if (/[?&]lotus-debug/.test(location.search)) window.__lotus = {
    step(n = 60, ms = 16.7) { stop(); running = true; let t = last; const t0 = performance.now();
      for (let i = 0; i < n; i++) { t += ms; frame(t); if (raf) cancelAnimationFrame(raf); raf = 0; }
      const px = new Uint8Array(4); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); // waits for the GPU
      running = false; return { msPerFrame: +((performance.now() - t0) / n).toFixed(2), memory: +memory.toFixed(3), S }; },
    get memory() { return memory; },
    spread() { if (!full) return null; const a = new Float32Array(N * 4); gl.bindFramebuffer(gl.FRAMEBUFFER, state.read.f); gl.readPixels(0, 0, S, S, gl.RGBA, gl.FLOAT, a);
      let far = 0, sp = 0; for (let i = 0; i < N; i++) { const v = Math.hypot(a[i * 4 + 2], a[i * 4 + 3]); sp = Math.max(sp, v); }
      return { maxSpeed: +sp.toFixed(3), sample: [...a.slice(0, 8)].map(x => +x.toFixed(3)) }; } };
  requestAnimationFrame(() => cv.classList.add('on')); // the grains start scattered and gather into the lotus
})();
