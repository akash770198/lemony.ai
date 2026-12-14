// 2D canvas orb: a dark glass sphere with a glowing rim and light streaks
// sweeping across it. Each state changes how it moves:
//   idle       slow drift, dimmed so the mic icon on top stays readable
//   listening  ripples + a mic-driven waveform ring, surface reacts to your voice
//   thinking   streaks spin fast, comet spinner orbits the sphere
//   speaking   rim wobbles and a waveform ring pulses with the AI's voice

const PRESETS = {
  idle:      { spin: 0.25, glow: 0.75, arcs: 0.65, rim: 0.85, ripple: 0, spinner: 0, wave: 0,    wobble: 0,   size: 1,    col: [47, 140, 255], light: [150, 210, 255] },
  listening: { spin: 0.6,  glow: 1.0,  arcs: 0.95, rim: 1.0,  ripple: 1, spinner: 0, wave: 0.45, wobble: 0.6, size: 1.03, col: [40, 150, 255], light: [165, 225, 255] },
  thinking:  { spin: 2.4,  glow: 0.9,  arcs: 0.85, rim: 0.9,  ripple: 0, spinner: 1, wave: 0,    wobble: 0,   size: 0.94, col: [62, 125, 255], light: [175, 205, 255] },
  speaking:  { spin: 0.9,  glow: 1.1,  arcs: 1.0,  rim: 1.1,  ripple: 0, spinner: 0, wave: 1,    wobble: 1,   size: 1.02, col: [47, 140, 255], light: [185, 232, 255] },
  offline:   { spin: 0.06, glow: 0.3,  arcs: 0.25, rim: 0.4,  ripple: 0, spinner: 0, wave: 0,    wobble: 0,   size: 0.96, col: [80, 95, 125],  light: [130, 145, 170] },
};
const NUMERIC = ["spin", "glow", "arcs", "rim", "ripple", "spinner", "wave", "wobble", "size"];

// Light streaks: latitude range [from, to] and a twist that turns a
// meridian into a swoosh as the sphere rotates.
const ARCS = [
  { phase: 0.0, twist: 0.9,  from: -1.35, to: 1.2,  w: 1.0 },
  { phase: 1.1, twist: 1.4,  from: -1.1,  to: 1.45, w: 0.8 },
  { phase: 2.3, twist: 0.5,  from: -1.5,  to: 0.9,  w: 1.2 },
  { phase: 3.4, twist: 1.1,  from: -0.9,  to: 1.5,  w: 0.7 },
  { phase: 4.5, twist: -0.6, from: -1.45, to: 1.3,  w: 0.9 },
  { phase: 5.4, twist: 1.8,  from: -1.2,  to: 1.0,  w: 0.6 },
];
const ARC_STEPS = 56;
const BARS = 72;

const rgba = (c, a) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${Math.max(0, Math.min(1, a))})`;

function project(lat, lon, tilt, roll) {
  const x = Math.cos(lat) * Math.sin(lon);
  const y = Math.sin(lat);
  const z = Math.cos(lat) * Math.cos(lon);
  const y1 = y * Math.cos(tilt) - z * Math.sin(tilt);
  const z1 = y * Math.sin(tilt) + z * Math.cos(tilt);
  return [x * Math.cos(roll) - y1 * Math.sin(roll), x * Math.sin(roll) + y1 * Math.cos(roll), z1];
}

export function createOrb(canvas, { getLevel = () => 0, getSpectrum = () => null } = {}) {
  const ctx = canvas.getContext("2d");
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let dpr = 1, W = 0, H = 0;

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = Math.round(canvas.clientWidth * dpr);
    H = Math.round(canvas.clientHeight * dpr);
    canvas.width = W;
    canvas.height = H;
  }
  new ResizeObserver(resize).observe(canvas);
  resize();

  const pointer = { x: 0, y: 0, tx: 0, ty: 0, hover: 0, inside: false };
  window.addEventListener("pointermove", (e) => {
    const r = canvas.getBoundingClientRect();
    const radius = Math.min(r.width, r.height) * 0.27;
    const dx = e.clientX - (r.left + r.width / 2);
    const dy = e.clientY - (r.top + r.height / 2);
    pointer.tx = Math.max(-1, Math.min(1, dx / (radius * 3)));
    pointer.ty = Math.max(-1, Math.min(1, dy / (radius * 3)));
    pointer.inside = Math.hypot(dx, dy) < radius;
  });

  let state = "idle";
  const cur = { ...PRESETS.idle, col: [...PRESETS.idle.col], light: [...PRESETS.idle.light], glow: 0 };
  const bars = new Float32Array(BARS);
  const ripples = [];
  let lastRipple = 0;
  let time = 0, spin = 0, rimAngle = 0;
  let squash = 1, squashVel = 0;
  let last = performance.now();

  function bodyPath(cx, cy, R, level) {
    ctx.beginPath();
    const steps = 120;
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      const wob = cur.wobble * level * (0.05 * Math.sin(3 * a + time * 3.1) + 0.035 * Math.sin(5 * a - time * 4.3))
        + 0.006 * Math.sin(4 * a + time * 1.3);
      const r = R * (1 + wob);
      const x = cx + Math.cos(a) * r, y = cy + Math.sin(a) * r;
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    ctx.closePath();
  }

  function drawArcs(cx, cy, R) {
    const tilt = 0.35 + pointer.y * 0.35;
    const roll = -0.45 + pointer.x * 0.35;
    const scale = R / 200;
    const passes = [
      { w: 10 * scale, a: 0.1, c: cur.col },
      { w: 4 * scale, a: 0.4, c: cur.col },
      { w: 1.8 * scale, a: 1, c: cur.light },
    ];
    ctx.lineCap = "butt"; // round caps overlap between segments and look dotted
    for (const arc of ARCS) {
      const breathe = Math.sin(time * 0.5 + arc.phase) * 0.2;
      const from = arc.from + breathe, to = arc.to - breathe * 0.5;
      const lon0 = arc.phase + spin;
      const pts = [];
      for (let i = 0; i <= ARC_STEPS; i++) {
        const u = i / ARC_STEPS;
        const lat = from + (to - from) * u;
        const [x, y, z] = project(lat, lon0 + arc.twist * lat, tilt, roll);
        // Brighter near the limb (fresnel-ish), faint on the back side, tapered ends
        const front = Math.min(1, Math.max(0, (z + 0.1) / 0.2));
        const a = (front * (0.35 + 0.65 * (1 - Math.abs(z))) + (1 - front) * 0.07) * Math.sin(Math.PI * u);
        pts.push([cx + x * R * 0.97, cy + y * R * 0.97, a]);
      }
      for (const p of passes) {
        ctx.strokeStyle = rgba(p.c, 1);
        ctx.lineWidth = p.w * arc.w;
        for (let i = 1; i < pts.length; i++) {
          ctx.globalAlpha = Math.min(1, p.a * pts[i][2] * cur.arcs * cur.glow);
          ctx.beginPath();
          ctx.moveTo(pts[i - 1][0], pts[i - 1][1]);
          ctx.lineTo(pts[i][0], pts[i][1]);
          ctx.stroke();
        }
      }
    }
    ctx.globalAlpha = 1;
  }

  function drawSpinner(cx, cy, R) {
    if (cur.spinner < 0.01) return;
    const comets = [
      { r: R * 1.17, a: time * 3.2, len: 1.7, w: 2.4 },
      { r: R * 1.29, a: -time * 2.1 + 2, len: 1.0, w: 1.6 },
    ];
    ctx.lineCap = "butt";
    for (const c of comets) {
      const segs = 24;
      for (let i = 0; i < segs; i++) {
        const t = i / segs;
        const a0 = c.a - c.len * (1 - t), a1 = c.a - c.len * (1 - (i + 1) / segs);
        for (const [w, alpha, col] of [[c.w * 4, 0.1, cur.col], [c.w, 0.9, cur.light]]) {
          ctx.strokeStyle = rgba(col, alpha * t * t * cur.spinner);
          ctx.lineWidth = w * dpr;
          ctx.beginPath();
          ctx.arc(cx, cy, c.r, a0, a1);
          ctx.stroke();
        }
      }
    }
  }

  function drawWave(cx, cy, R, spectrum) {
    if (cur.wave < 0.01) return;
    const r0 = R * 1.13;
    ctx.lineCap = "round";
    ctx.lineWidth = 2.2 * dpr;
    for (let i = 0; i < BARS; i++) {
      let v = 0;
      if (spectrum) {
        // Mirror the low/mid bins so the ring is symmetric left-right
        const m = Math.abs((i / BARS) * 2 - 1);
        v = spectrum[2 + Math.floor(m * 54)] / 255;
      }
      bars[i] += (v - bars[i]) * (v > bars[i] ? 0.5 : 0.12);
      const len = R * (0.02 + bars[i] * 0.34) * cur.wave;
      const a = (i / BARS) * Math.PI * 2 - Math.PI / 2;
      ctx.strokeStyle = rgba(cur.light, (0.25 + bars[i] * 0.7) * cur.wave);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      ctx.lineTo(cx + Math.cos(a) * (r0 + len), cy + Math.sin(a) * (r0 + len));
      ctx.stroke();
    }
  }

  function drawRipples(cx, cy, R, dt, level) {
    if (cur.ripple > 0.5 && time - lastRipple > 1.1 - level * 0.8) {
      lastRipple = time;
      ripples.push({ r: R * 1.02, a: 0.35 + level * 0.6 });
    }
    for (let i = ripples.length - 1; i >= 0; i--) {
      const rp = ripples[i];
      rp.r += dt * R * (0.45 + level * 0.8);
      rp.a -= dt * 0.45;
      if (rp.a <= 0) { ripples.splice(i, 1); continue; }
      ctx.strokeStyle = rgba(cur.col, rp.a);
      ctx.lineWidth = 1.5 * dpr;
      ctx.beginPath();
      ctx.arc(cx, cy, rp.r, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  function frame(now) {
    const dt = Math.min((now - last) / 1000, 0.05);
    last = now;
    time += dt;

    const P = PRESETS[state] || PRESETS.idle;
    const k = 1 - Math.exp(-dt * 3);
    for (const key of NUMERIC) cur[key] += (P[key] - cur[key]) * k;
    for (let i = 0; i < 3; i++) {
      cur.col[i] += (P.col[i] - cur.col[i]) * k;
      cur.light[i] += (P.light[i] - cur.light[i]) * k;
    }
    pointer.x += (pointer.tx - pointer.x) * 0.06;
    pointer.y += (pointer.ty - pointer.y) * 0.06;
    pointer.hover += ((pointer.inside ? 1 : 0) - pointer.hover) * 0.1;

    squashVel += (-140 * (squash - 1) - 11 * squashVel) * dt;
    squash += squashVel * dt;

    const level = Math.max(0, Math.min(1, getLevel()));
    const motion = reduceMotion ? 0.3 : 1;
    spin += dt * cur.spin * motion;
    rimAngle += dt * (0.3 + cur.spin * 0.4) * motion;

    const cx = W / 2, cy = H / 2;
    const breathe = 1 + Math.sin(time * 1.4) * 0.012;
    const R = Math.min(W, H) * 0.27 * cur.size * breathe * squash
      * (1 + level * 0.06 * (cur.wobble + cur.ripple) * 0.6 + pointer.hover * 0.02);
    const glow = cur.glow * (1 + pointer.hover * 0.15 + level * 0.25 * cur.wobble);

    ctx.clearRect(0, 0, W, H);

    // Outer glow
    ctx.globalCompositeOperation = "lighter";
    const g = ctx.createRadialGradient(cx, cy, R * 0.85, cx, cy, R * 2.1);
    g.addColorStop(0, rgba(cur.col, 0.42 * glow));
    g.addColorStop(0.35, rgba(cur.col, 0.13 * glow));
    g.addColorStop(1, rgba(cur.col, 0));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    drawRipples(cx, cy, R, dt, level);
    drawWave(cx, cy, R, cur.wave > 0.01 ? getSpectrum() : null);
    drawSpinner(cx, cy, R);

    // Dark glass body
    ctx.globalCompositeOperation = "source-over";
    bodyPath(cx, cy, R, level);
    const body = ctx.createRadialGradient(
      cx - R * 0.12 + pointer.x * R * 0.1, cy - R * 0.15 + pointer.y * R * 0.1, 0, cx, cy, R * 1.02
    );
    body.addColorStop(0, "#01030a");
    body.addColorStop(0.62, "#020a1e");
    body.addColorStop(0.88, rgba(cur.col.map((c) => c * 0.22), 1));
    body.addColorStop(1, rgba(cur.col.map((c) => c * 0.5), 1));
    ctx.fillStyle = body;
    ctx.fill();

    // Inner rim glow + streaks, clipped to the sphere
    ctx.save();
    ctx.clip();
    ctx.globalCompositeOperation = "lighter";
    ctx.strokeStyle = rgba(cur.col, 0.22 * glow);
    ctx.lineWidth = R * 0.22;
    ctx.stroke();
    drawArcs(cx, cy, R);
    const spec = ctx.createRadialGradient(
      cx - R * 0.4 + pointer.x * R * 0.2, cy - R * 0.45 + pointer.y * R * 0.2, 0,
      cx - R * 0.4, cy - R * 0.45, R * 0.6
    );
    spec.addColorStop(0, `rgba(200,230,255,${0.07 * glow})`);
    spec.addColorStop(1, "rgba(200,230,255,0)");
    ctx.fillStyle = spec;
    ctx.fillRect(cx - R, cy - R, R * 2, R * 2);
    ctx.restore();

    // Rim: a rotating conic gradient makes the bright edge sweep around
    ctx.globalCompositeOperation = "lighter";
    let rimStyle = rgba(cur.light, 0.8);
    if (ctx.createConicGradient) {
      const cg = ctx.createConicGradient(rimAngle, cx, cy);
      cg.addColorStop(0, rgba(cur.light, 1));
      cg.addColorStop(0.22, rgba(cur.col, 0.18));
      cg.addColorStop(0.5, rgba(cur.light, 0.85));
      cg.addColorStop(0.72, rgba(cur.col, 0.12));
      cg.addColorStop(1, rgba(cur.light, 1));
      rimStyle = cg;
    }
    bodyPath(cx, cy, R, level);
    ctx.strokeStyle = rimStyle;
    for (const [w, a] of [[12, 0.1], [5, 0.3], [1.8, 0.95]]) {
      ctx.globalAlpha = Math.min(1, a * cur.rim * glow);
      ctx.lineWidth = w * dpr * (R / (200 * dpr));
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";

    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  return {
    setState(next) {
      if (PRESETS[next]) state = next;
    },
    bump() {
      squashVel -= 2.2;
    },
  };
}
