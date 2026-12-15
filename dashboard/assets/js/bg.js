/* ============================================================================
   Crimson halftone wave background.
   Based on the supplied "Red Halftone Background" canvas, re-tinted from
   orange-red to crimson. Drawn once per size (static), fixed behind the UI.
   ========================================================================== */
"use strict";
(function () {
  const cv = document.getElementById("bg");
  if (!cv) return;
  const ctx = cv.getContext("2d");

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const smoothstep = (e0, e1, x) => {
    const t = clamp((x - e0) / (e1 - e0), 0, 1);
    return t * t * (3 - 2 * t);
  };

  function draw() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = window.innerWidth;
    const H = window.innerHeight;
    if (!W || !H) return;

    cv.width = Math.round(W * dpr);
    cv.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const portrait = W / H < 1;

    // 1. deep black base
    ctx.fillStyle = "#050508";
    ctx.fillRect(0, 0, W, H);

    // 2. distant crimson atmosphere, bottom centre
    const gcx = W * 0.48;
    const gcy = H * (portrait ? 0.93 : 0.95);
    const grx = W * (portrait ? 0.65 : 0.46);
    const gry = H * (portrait ? 0.30 : 0.40);
    ctx.save();
    ctx.translate(gcx, gcy);
    ctx.scale(1, gry / grx);
    const bg = ctx.createRadialGradient(0, 0, 0, 0, 0, grx);
    bg.addColorStop(0.0, "rgba(110, 8, 34, 0.50)");
    bg.addColorStop(0.38, "rgba(64, 5, 22, 0.25)");
    bg.addColorStop(0.72, "rgba(24, 3, 11, 0.08)");
    bg.addColorStop(1.0, "rgba(5, 5, 8, 0)");
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.arc(0, 0, grx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // 3. 3D halftone wave mesh
    const cols = portrait
      ? Math.round(clamp(W / 8.2, 42, 62))
      : Math.round(clamp(W / 12.8, 72, 120));
    const rows = portrait ? 40 : 42;
    const unit = portrait
      ? clamp(W / 390, 0.85, 1.25)
      : clamp(Math.min(W / 1280, H / 760), 0.78, 1.32);

    const dots = [];
    const span = portrait ? 0.54 : 0.72;
    const anchor = portrait ? 1.06 : 1.08;

    for (let j = 0; j < rows; j++) {
      const rawT = j / (rows - 1);
      const t = -0.16 + rawT * 1.16;
      const tPos = clamp(t, 0, 1);
      for (let i = 0; i < cols; i++) {
        const u = i / (cols - 1);
        const persp = 1.0 - 0.14 * tPos;
        const waveX = Math.sin(u * 4.4 + t * 3.1) * 0.015 * (0.4 + 0.6 * tPos) +
                      Math.cos(t * 5.2 - u * 2.5) * 0.007;
        const nx = 0.5 + (u - 0.5) * (1.14 * persp) + waveX;

        const leftLift = Math.pow(clamp(1.0 - u * 1.35, 0, 1), 2.15) * (portrait ? 0.34 : 0.42);
        const rightCrest = Math.exp(-Math.pow((u - 0.84) / 0.19, 2)) * (portrait ? 0.17 : 0.22);
        const centerDip = Math.exp(-Math.pow((u - 0.44) / 0.24, 2)) * 0.075;
        const ripple = Math.sin(u * 5.5 + t * 2.2) * 0.026 * Math.sin(tPos * Math.PI) +
                       Math.cos(u * 8.2 - t * 3.8) * 0.011 * tPos;

        const depth = t * span * (0.64 + 0.36 * (1 - centerDip));
        const ny = anchor - depth - leftLift * (0.12 + 0.88 * tPos) -
                   rightCrest * (0.10 + 0.90 * tPos) + centerDip * (1 - tPos * 0.5) - ripple;

        const px = nx * W;
        const py = ny * H;
        if (px < -20 || px > W + 20 || py < -20 || py > H + 20) continue;

        const frontFade = 1.0 - smoothstep(0.16, 0.98, tPos);
        const centerBoost = Math.exp(-Math.pow((u - 0.48) / 0.34, 2)) * 0.38 * (1 - tPos * 0.62);
        const leftTail = Math.exp(-Math.pow((u - 0.06) / 0.14, 2)) * 0.22 * (1 - tPos * 0.72);
        const rightTail = Math.exp(-Math.pow((u - 0.86) / 0.16, 2)) * 0.26 * (1 - tPos * 0.70);
        const mod = 0.82 + 0.18 * Math.sin(u * 9.0 + t * 6.0);
        let s = clamp((frontFade * 0.78 + centerBoost + leftTail + rightTail) * mod, 0, 1);
        s *= smoothstep(0.02, 0.18, ny);
        if (s < 0.045) continue;
        dots.push({ x: px, y: py, r: unit * (0.6 + 2.25 * Math.pow(s, 1.25)), s });
      }
    }

    // 4. glow pass
    for (const d of dots) {
      if (d.s < 0.12) continue;
      const sr = d.r * (3.0 + 1.6 * d.s);
      const sa = 0.06 + 0.17 * Math.pow(d.s, 1.35);
      const g = ctx.createRadialGradient(d.x, d.y + d.r * 0.2, 0, d.x, d.y + d.r * 0.2, sr);
      g.addColorStop(0, "rgba(220, 20, 60, " + sa.toFixed(3) + ")");
      g.addColorStop(0.5, "rgba(150, 12, 44, " + (sa * 0.45).toFixed(3) + ")");
      g.addColorStop(1, "rgba(76, 5, 22, 0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(d.x, d.y + d.r * 0.2, sr, 0, Math.PI * 2);
      ctx.fill();
    }

    // 5. crisp dots (crimson)
    for (const p of dots) {
      const s = p.s;
      const R = Math.round(140 + 80 * s);
      const G = Math.round(10 + 14 * Math.pow(s, 1.5));
      const B = Math.round(30 + 34 * Math.pow(s, 1.5));
      const a = clamp(0.18 + 0.80 * Math.pow(s, 1.15), 0.12, 0.98).toFixed(3);
      ctx.fillStyle = "rgba(" + R + "," + G + "," + B + "," + a + ")";
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  let timer = 0;
  let lastW = 0;
  let lastH = 0;
  function schedule() {
    // ignore pure height jitter from mobile URL bars (< 90px) to avoid redraw storms
    const w = window.innerWidth, h = window.innerHeight;
    if (w === lastW && Math.abs(h - lastH) < 90) return;
    clearTimeout(timer);
    timer = setTimeout(() => { lastW = w; lastH = h; draw(); }, 90);
  }
  lastW = window.innerWidth; lastH = window.innerHeight;
  draw();
  window.addEventListener("resize", schedule);
  window.addEventListener("orientationchange", () => { lastW = 0; schedule(); });
})();
