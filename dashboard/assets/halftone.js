/* ============================================================================
   HALFTONE LAYER — ported from the user's uploaded design reference
   ("Red Halftone Background.html"): deep-black field, bottom-center crimson
   glow, dot grid displaced by a travelling sine/cosine wave with a soft
   perspective (left lift / right crest), dots brightened inside the glow.

   Integration rules (master prompt):
     * sits behind ALL content (z-index: 0), content is z-index: 1
     * pointer-events: none — never blocks text, charts or clicks
     * DPR-aware (capped at 2), debounced resize, re-render on resize
   ========================================================================== */
(function () {
  "use strict";

  const GAP = 26;          // grid spacing (px, CSS)
  const GLOW_X = 0.5;      // glow center (fraction of width)
  const GLOW_Y = 0.92;     // glow center y
  const GLOW_R = 0.46;     // glow radius (fraction of width)

  function mulberry32(seed) {
    return function () {
      seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  class Halftone {
    constructor() {
      this.canvas = document.createElement("canvas");
      this.canvas.id = "halftone-canvas";
      Object.assign(this.canvas.style, {
        position: "fixed",
        inset: "0",
        width: "100%",
        height: "100%",
        zIndex: "0",
        pointerEvents: "none",        // NEVER intercept input
        display: "block",
      });
      document.body.prepend(this.canvas);
      this.ctx = this.canvas.getContext("2d");
      this.rand = mulberry32(0x5EED);
      this.t = 0;
      this.w = 0;
      this.h = 0;
      this._resize = this._resize.bind(this);
      this._frame = this._frame.bind(this);

      // static per-dot offsets (staggered look, stable across frames)
      this.offsets = new Map();

      window.addEventListener("resize", () => {
        clearTimeout(this._rt);
        this._rt = setTimeout(this._resize, 150);
      });
      this._resize();
      requestAnimationFrame(this._frame);
    }

    _resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      this.w = window.innerWidth;
      this.h = window.innerHeight;
      this.canvas.width = Math.floor(this.w * dpr);
      this.canvas.height = Math.floor(this.h * dpr);
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      this.offsets.clear();
      this.draw();
    }

    dotAlpha(nx, ny) {
      const perspective = 0.15 + 0.55 * (ny * ny);
      const phase = 0.5 + nx;
      const wave = 0.5 + 0.5 * Math.sin(this.t * 0.55 + phase * 2.1 + ny * 2.4);
      return Math.min(1, 0.06 + wave * perspective * 1.05);
    }

    draw() {
      const ctx = this.ctx;
      const W = this.w, H = this.h;
      if (!W || !H) return;

      // 1 — deep black field
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
      ctx.fillStyle = "#050508";
      ctx.fillRect(0, 0, W, H);

      // 2 — bottom-center crimson glow
      const gx = W * GLOW_X, gy = H * GLOW_Y, r = W * GLOW_R;
      const glow = ctx.createRadialGradient(gx, gy, 0, gx, gy, r);
      glow.addColorStop(0, "rgba(98, 7, 20, 0.5)");
      glow.addColorStop(0.5, "rgba(70, 5, 15, 0.3)");
      glow.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, W, H);

      // 3 — dot grid (two passes: glow-boosted, then solid)
      const cols = Math.ceil(W / GAP) + 1;
      const rows = Math.ceil(H / GAP) + 1;
      const cx = W * 0.5, cy = H * 0.5;

      const key = (c, r2) => c + ":" + r2;
      const px = (c, r2) => {
        const k = key(c, r2);
        let o = this.offsets.get(k);
        if (o === undefined) {
          o = { dx: (this.rand() - 0.5) * 8, dy: (this.rand() - 0.5) * 8 };
          this.offsets.set(k, o);
        }
        return o;
      };

      const passes = [
        { boost: true, base: [138, 30, 47], jitter: 26 },
        { boost: false, base: [248, 240, 242], jitter: 26 },
      ];

      for (const pass of passes) {
        const [br, bg, bb] = pass.base;
        for (let r2 = 0; r2 < rows; r2++) {
          for (let c = 0; c < cols; c++) {
            let x = c * GAP;
            const y = r2 * GAP;
            const nx = x / W, ny = y / H;
            const a = this.dotAlpha(nx, ny);
            if (pass.boost && a < 0.28) continue;
            const off = px(c, r2);
            x += off.dx * 0.6; // gentle jitter (±2.4px)
            const yy = y + off.dy * 0.6;

            // glow proximity boosts alpha
            const d = Math.hypot(x - gx, yy - gy);
            const glowT = Math.max(0, 1 - d / r);
            let alpha = a;
            if (pass.boost) {
              alpha = Math.min(1, a * (0.55 + glowT * 1.7));
            } else {
              alpha = a * (0.30 + glowT * 0.9);
            }
            if (alpha < 0.02) continue;

            const jitter = ((c * 13 + r2 * 7) % 10) / 10 * pass.jitter;
            const R = Math.max(0, Math.min(255, Math.round(br + jitter)));
            const G = Math.max(0, Math.min(255, Math.round(bg + jitter * 0.4)));
            const B = Math.max(0, Math.min(255, Math.round(bb + jitter * 0.4)));

            // perspective: bigger dots at the bottom
            const rad = 2.1 + ny * 1.9;
            ctx.globalAlpha = alpha;
            ctx.fillStyle = "rgb(" + R + "," + G + "," + B + ")";
            ctx.beginPath();
            ctx.arc(x, yy, rad, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
      ctx.globalAlpha = 1;
    }

    _frame() {
      this.t += 0.0045;             // slow, expensive-feeling drift
      this.draw();
      requestAnimationFrame(this._frame);
    }
  }

  window.Halftone = Halftone;
})();
