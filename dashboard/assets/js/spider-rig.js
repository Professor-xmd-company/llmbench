/* dashboard/assets/js/spider-rig.js — Obsidian Weaver agent-spider rig.
 * AUTO-GENERATED (do not hand-edit): compiled from
 *   spider-src/src/components/spider/{spiderRig.ts,palettes.ts}
 * with tsc 5.9.3 --strict --target ES2020, then wrapped as a classic script.
 * Spec §14: supplied body design reused as-is; see GLOBAL_SPIDER spec.
 * Exposes: window.PALETTES, window.resolvePalette, window.SpiderRig, window.STATE_TEXT
 */
(() => {
  "use strict";
/* ---- palettes.ts ---- */
const PALETTES = {
    crimson: {
        name: "crimson",
        glow: "#ff2d55",
        shell1: "#5c1c30",
        shell2: "#2c0f1b",
        shell3: "#12060c",
        leg: "#1f0b14",
        legHi: "#9a3552",
    },
    cyan: {
        name: "cyan",
        glow: "#22d3ee",
        shell1: "#17495c",
        shell2: "#0c2430",
        shell3: "#050f15",
        leg: "#0a1c25",
        legHi: "#3b8aa6",
    },
    amber: {
        name: "amber",
        glow: "#fbbf24",
        shell1: "#5a4313",
        shell2: "#2b1f09",
        shell3: "#110c04",
        leg: "#1d1507",
        legHi: "#a07a22",
    },
    violet: {
        name: "violet",
        glow: "#a78bfa",
        shell1: "#3f2f78",
        shell2: "#1d1538",
        shell3: "#0b0716",
        leg: "#150f29",
        legHi: "#7662c4",
    },
};
function resolvePalette(p) {
    return typeof p === "string" ? PALETTES[p] : p;
}

/* ---- spiderRig.ts ---- */
const STATE_TEXT = {
    idle: "IDLE",
    observe: "OBSERVING",
    think: "THINKING",
    risk: "RISK CHECK",
    buy: "BUY",
    sell: "SELL",
    hold: "HOLD",
    error: "ERROR",
    fill: "FILLED",
};
const TAU = Math.PI * 2;
const ZK = 0.72; // how strongly height lifts things up the screen (camera tilt)
const HIP_H = 0.17; // resting body height (in body-size units)
const BODY = 1.28; // body is drawn larger than the leg-unit so the silhouette is chunky
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (t) => t * t * (3 - 2 * t);
const approach = (cur, target, rate, dt) => cur + (target - cur) * (1 - Math.exp(-rate * dt));
const angDiff = (to, from) => {
    let d = (to - from) % TAU;
    if (d > Math.PI)
        d -= TAU;
    if (d < -Math.PI)
        d += TAU;
    return d;
};
function hexToRgb(hex) {
    const h = hex.replace("#", "");
    const n = parseInt(h.length === 3 ? h.split("").map((c) => c + c).join("") : h, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
const mixRgb = (a, b, t) => [
    lerp(a[0], b[0], t),
    lerp(a[1], b[1], t),
    lerp(a[2], b[2], t),
];
const rgba = (c, a) => `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${clamp(a, 0, 1)})`;
const AMBER = hexToRgb("#fbbf24");
const RED = hexToRgb("#ff3b30");
const WHITE = [255, 255, 255];
const BUY_RGB = hexToRgb("#34d399");
const SELL_RGB = hexToRgb("#fb4b5f");
// Leg formula 2-4-1-3 (II longest, III shortest) -> diamond footprint
const LEGS = [
    { hip: [0.19, 0.15], rest: [0.95, 0.6], len: 1.15 },
    { hip: [0.09, 0.2], rest: [0.4, 1.02], len: 1.2 },
    { hip: [-0.01, 0.21], rest: [-0.45, 0.95], len: 1.06 },
    { hip: [-0.09, 0.17], rest: [-1.05, 0.62], len: 1.3 },
];
const FEMUR = 0.4; // share of leg length
const SPLIT = 0.55; // where tibia ends inside the (tibia+metatarsus) bar
// 8 eyes (jumping-spider layout): AME x2, ALE x2, PME x2, PLE x2
const EYES = [
    { x: 0.3, y: -0.034, r: 0.038 },
    { x: 0.3, y: 0.034, r: 0.038 },
    { x: 0.268, y: -0.088, r: 0.029 },
    { x: 0.268, y: 0.088, r: 0.029 },
    { x: 0.2, y: -0.06, r: 0.017 },
    { x: 0.2, y: 0.06, r: 0.017 },
    { x: 0.185, y: -0.118, r: 0.026 },
    { x: 0.185, y: 0.118, r: 0.026 },
];
const EYE_RING = [0, 2, 6, 4, 5, 7, 3, 1]; // chase order around the face
// abdomen candle-spine (price pattern on the spider's back)
const CANDLES = [
    { x: -0.25, mid: 0.02, h: 0.1, up: true },
    { x: -0.35, mid: -0.05, h: 0.13, up: false },
    { x: -0.45, mid: 0.0, h: 0.08, up: true },
    { x: -0.55, mid: -0.06, h: 0.15, up: true },
    { x: -0.65, mid: -0.01, h: 0.09, up: false },
];
class SpiderRig {
    constructor(o) {
        this.vel = { x: 0, y: 0 };
        this.state = "idle";
        this.note = "";
        this.time = Math.random() * 10;
        this.stateT = 0;
        this.target = null;
        this.moveSpeed = 4;
        this.arrived = true;
        this.strikeT = 1;
        this.turnRate = 14;
        this.angVel = 0;
        this.yaw = 0;
        this.ang = 0;
        this.bobPhase = 0;
        this.bodyZ = HIP_H;
        this.abd = 0;
        this.flash = 0;
        this.shake = 0;
        this.blinkT = 0;
        this.nextBlink = 2 + Math.random() * 3;
        this.legs = [];
        this.geo = [];
        this.trail = [];
        this.sparks = [];
        this.pulses = [];
        this.speed = 0;
        this.bobNow = 0;
        this.id = o.id;
        this.tag = o.tag ?? o.id.slice(0, 1).toUpperCase();
        this.palette = o.palette;
        this.s = o.size ?? 28;
        this.pos = { x: o.x ?? 0, y: o.y ?? 0 };
        this.heading = o.heading ?? -Math.PI / 2;
        this.showLabel = o.showLabel ?? true;
        this.showTrail = o.showTrail ?? true;
        this.trailLife = o.trailLife ?? 3.2;
        this.calm = o.calm ?? false;
        this.treadmill = o.treadmill ?? 0;
        this.base = hexToRgb(o.palette.glow);
        this.acc = [...this.base];
        this.ang = this.heading;
        for (let i = 0; i < 4; i++) {
            for (const side of [-1, 1]) {
                const spec = LEGS[i];
                const group = ((i + (side === 1 ? 1 : 0)) % 2);
                this.legs.push({
                    i,
                    side,
                    group,
                    hip: { x: spec.hip[0] * BODY, y: spec.hip[1] * side * BODY },
                    rest: { x: spec.rest[0], y: spec.rest[1] * side },
                    a: spec.len * FEMUR,
                    bc: spec.len * (1 - FEMUR),
                    foot: { x: 0, y: 0 },
                    from: { x: 0, y: 0 },
                    toLocal: { x: 0, y: 0 },
                    stepping: false,
                    t: 0,
                    dur: 0.2,
                    footZ: 0,
                    raise: 0,
                    pose: { x: 0, y: 0, z: 0 },
                });
            }
        }
        this.planAllFeet();
        this.computeGeometry();
    }
    /* ------------------------------ public API ------------------------------ */
    setSize(s) {
        this.s = s;
        this.planAllFeet();
    }
    setPalette(p) {
        this.palette = p;
        this.base = hexToRgb(p.glow);
    }
    setState(state, note = "") {
        if (this.state !== state) {
            this.state = state;
            this.stateT = 0;
            if (state === "error") {
                this.shake = this.calm ? 0 : 0.7;
                this.burst(RED, 14);
            }
            if (state === "fill") {
                this.flash = 1;
                this.burst(this.base, 16);
                this.pulse(this.pos.x, this.pos.y, this.base, 2.4);
            }
            if (state === "buy" || state === "sell") {
                this.strikeT = this.arrived ? 0 : 1;
            }
        }
        this.note = note;
    }
    moveTo(x, y, opts = {}) {
        this.target = { x, y };
        this.moveSpeed = opts.speed ?? 4;
        this.onArrive = opts.onArrive;
        this.arrived = false;
    }
    stop() {
        this.target = null;
        this.arrived = true;
    }
    teleport(x, y, heading) {
        this.pos = { x, y };
        if (heading !== undefined)
            this.heading = heading;
        this.vel = { x: 0, y: 0 };
        this.trail = [];
        this.target = null;
        this.arrived = true;
        this.planAllFeet();
    }
    pulse(x, y, c, scale = 1.6) {
        const col = typeof c === "string" ? hexToRgb(c) : c;
        this.pulses.push({ x, y, t: 0, max: 0.9, c: col, r: this.s * scale });
    }
    get isMoving() {
        return this.speed > this.s * 0.25;
    }
    get position() {
        return this.pos;
    }
    /* ------------------------------- helpers -------------------------------- */
    toWorld(lx, ly) {
        const c = Math.cos(this.ang);
        const sn = Math.sin(this.ang);
        return {
            x: this.pos.x + (lx * c - ly * sn) * this.s,
            y: this.pos.y + (lx * sn + ly * c) * this.s,
        };
    }
    planAllFeet() {
        this.ang = this.heading;
        for (const l of this.legs) {
            l.foot = this.toWorld(l.rest.x, l.rest.y);
            l.stepping = false;
            l.footZ = 0;
            l.raise = 0;
        }
    }
    burst(c, n) {
        if (this.calm)
            return;
        for (let k = 0; k < n; k++) {
            const a = Math.random() * TAU;
            const sp = this.s * (1.2 + Math.random() * 2.4);
            this.sparks.push({
                x: this.pos.x,
                y: this.pos.y - this.s * 0.3,
                vx: Math.cos(a) * sp,
                vy: Math.sin(a) * sp - this.s * 1.2,
                life: 0,
                max: 0.5 + Math.random() * 0.5,
                c,
            });
        }
    }
    /* -------------------------------- update -------------------------------- */
    update(dtRaw) {
        const dt = Math.min(Math.max(dtRaw, 0), 0.05);
        this.time += dt;
        this.stateT += dt;
        // accent colour follows state (risk = amber, error = red)
        const accTarget = this.state === "risk" ? AMBER : this.state === "error" ? RED : this.base;
        const k = 1 - Math.exp(-10 * dt);
        this.acc = mixRgb(this.acc, accTarget, k);
        this.updateMotion(dt);
        this.updateGait(dt);
        this.updatePoses(dt);
        this.computeGeometry();
        this.updateFx(dt);
    }
    updateMotion(dt) {
        const s = this.s;
        let dx = 0;
        let dy = 0;
        let want = 0;
        let turnNow = 0;
        if (this.treadmill > 0) {
            dx = Math.cos(this.heading) * this.treadmill * s;
            dy = Math.sin(this.heading) * this.treadmill * s;
        }
        else if (this.target) {
            const tx = this.target.x - this.pos.x;
            const ty = this.target.y - this.pos.y;
            const dist = Math.hypot(tx, ty);
            if (dist < 0.14 * s) {
                this.target = null;
                this.arrived = true;
                const cb = this.onArrive;
                this.onArrive = undefined;
                if (this.state === "buy" || this.state === "sell")
                    this.strikeT = 0;
                cb?.();
            }
            else {
                want = Math.atan2(ty, tx);
                const da = angDiff(want, this.heading);
                const step = clamp(da, -this.turnRate * dt, this.turnRate * dt);
                this.heading += step;
                turnNow = step / Math.max(dt, 1e-4);
                const align = Math.max(0, Math.cos(da));
                const v = Math.min(this.moveSpeed * s, dist * 5.5 + 0.6 * s) * (0.12 + 0.88 * align * align);
                dx = Math.cos(this.heading) * v;
                dy = Math.sin(this.heading) * v;
            }
        }
        const kv = 1 - Math.exp(-10 * dt);
        this.vel.x += (dx - this.vel.x) * kv;
        this.vel.y += (dy - this.vel.y) * kv;
        if (this.treadmill <= 0) {
            this.pos.x += this.vel.x * dt;
            this.pos.y += this.vel.y * dt;
        }
        this.speed = Math.hypot(this.vel.x, this.vel.y);
        this.angVel = approach(this.angVel, turnNow, 10, dt);
        // body bob: twice per stride, amplitude with speed
        const sn = this.speed / s;
        const stepT = clamp(0.3 - 0.022 * sn, 0.085, 0.3);
        if (sn > 0.12)
            this.bobPhase += dt * ((TAU * 2) / (stepT * 2.5));
        const amp = clamp(sn / 3, 0, 1);
        const bob = Math.cos(this.bobPhase) * 0.014 * amp;
        this.yaw = Math.sin(this.bobPhase * 0.5) * 0.05 * amp;
        this.ang = this.heading + this.yaw;
        // abdomen lags behind turns
        this.abd = approach(this.abd, clamp(-this.angVel * 0.07, -0.45, 0.45), 8, dt);
        // posture per state
        let zOff = 0;
        switch (this.state) {
            case "think":
                zOff = 0.05;
                break;
            case "risk":
                zOff = -0.055;
                break;
            case "hold":
                zOff = -0.07;
                break;
            case "error":
                zOff = -0.04;
                break;
            case "buy":
            case "sell": {
                if (this.strikeT < 1) {
                    const u = this.strikeT;
                    zOff = u < 0.45 ? 0.04 * smooth(u / 0.45) : -0.07 * (1 - smooth(clamp((u - 0.45) / 0.35, 0, 1)));
                }
                break;
            }
            default:
                break;
        }
        this.bodyZ = approach(this.bodyZ, HIP_H + zOff, 9, dt) + bob * 0; // bob added at render time
        this.bobNow = bob;
        if (this.strikeT < 1)
            this.strikeT = Math.min(1, this.strikeT + dt / 0.85);
        if (this.strikeT >= 0.45 && this.strikeT - dt / 0.85 < 0.45 && (this.state === "buy" || this.state === "sell")) {
            // slam moment
            const c = this.state === "buy" ? BUY_RGB : SELL_RGB;
            this.pulse(this.pos.x, this.pos.y, c, 2.0);
            this.burst(c, 8);
        }
        // blinking
        this.nextBlink -= dt;
        if (this.nextBlink <= 0) {
            this.blinkT = 0.14;
            this.nextBlink = 2.2 + Math.random() * 3.8;
        }
        if (this.blinkT > 0)
            this.blinkT -= dt;
        if (this.flash > 0)
            this.flash = Math.max(0, this.flash - dt * 1.4);
        if (this.shake > 0)
            this.shake = Math.max(0, this.shake - dt);
    }
    updateGait(dt) {
        const s = this.s;
        const c = Math.cos(this.ang);
        const sn = Math.sin(this.ang);
        // velocity in the body frame (px/s)
        const vlx = this.vel.x * c + this.vel.y * sn;
        const vly = -this.vel.x * sn + this.vel.y * c;
        const spd = this.speed / s;
        const T = clamp(0.3 - 0.022 * spd, 0.085, 0.3);
        const th = 0.13;
        const lead = Math.min(0.4, (Math.hypot(vlx, vly) / s) * T * 0.75);
        const lift = 0.17 + 0.03 * Math.min(spd, 5);
        const swinging = [0, 0];
        for (const l of this.legs) {
            if (l.stepping) {
                l.t += dt / l.dur;
                const to = this.toWorld(l.toLocal.x, l.toLocal.y);
                if (l.t >= 1) {
                    l.t = 1;
                    l.foot = to;
                    l.stepping = false;
                    l.footZ = 0;
                }
                else {
                    const e = smooth(l.t); // extension is a smooth ramp
                    l.foot = { x: lerp(l.from.x, to.x, e), y: lerp(l.from.y, to.y, e) };
                    // flexion is quick: peak early (t^0.75), then a slow lowering
                    l.footZ = lift * Math.sin(Math.PI * Math.pow(l.t, 0.75));
                    swinging[l.group]++;
                }
            }
            else if (this.treadmill > 0) {
                l.foot.x -= this.vel.x * dt;
                l.foot.y -= this.vel.y * dt;
            }
        }
        // who needs a step?
        const cands = [];
        for (const l of this.legs) {
            if (l.stepping || l.raise > 0.05)
                continue;
            const rest = this.toWorld(l.rest.x, l.rest.y);
            const ex = (rest.x - l.foot.x) / s;
            const ey = (rest.y - l.foot.y) / s;
            const dev = Math.hypot(ex, ey);
            let need = false;
            if (this.speed < 0.15 * s) {
                need = dev > th;
            }
            else {
                const vx = this.vel.x / this.speed;
                const vy = this.vel.y / this.speed;
                const ea = ex * vx + ey * vy;
                const ep = Math.abs(-ex * vy + ey * vx);
                need = ea > lead + th * 0.9 || ep > th * 1.7 || dev > lead + th * 2.2;
            }
            const hip = this.toWorld(l.hip.x, l.hip.y);
            const reach = Math.hypot(l.foot.x - hip.x, l.foot.y - hip.y) / s;
            const maxH = Math.sqrt(Math.pow(l.a + l.bc, 2) - HIP_H * HIP_H) * 0.96;
            const forced = reach > maxH;
            if (need || forced)
                cands.push({ l, dev, forced });
        }
        cands.sort((a, b) => b.dev - a.dev);
        for (const { l, forced } of cands) {
            const other = l.group === 0 ? 1 : 0;
            if (!forced && swinging[other] > 0)
                continue;
            l.stepping = true;
            l.t = 0;
            l.dur = T * (0.92 + Math.random() * 0.16);
            l.from = { ...l.foot };
            l.toLocal = {
                x: l.rest.x + clamp(vlx / s, -1, 1) * T * 0.75 + (Math.random() - 0.5) * 0.03,
                y: l.rest.y + clamp(vly / s, -1, 1) * T * 0.75 + (Math.random() - 0.5) * 0.03,
            };
            swinging[l.group]++;
        }
    }
    updatePoses(dt) {
        const t = this.time;
        const still = this.speed < 0.5 * this.s;
        for (const l of this.legs) {
            let rt = 0;
            const sd = l.side;
            const p = l.pose;
            if (still && !l.stepping) {
                if (l.i === 0) {
                    switch (this.state) {
                        case "think": {
                            const w = t * 7 + (sd > 0 ? Math.PI : 0);
                            rt = 0.95;
                            p.x = 0.88 + 0.1 * Math.sin(w);
                            p.y = sd * (0.42 + 0.14 * Math.cos(w));
                            p.z = 0.55 + 0.1 * Math.sin(w);
                            break;
                        }
                        case "observe": {
                            const w = t * 1.7 + (sd > 0 ? 1.4 : 0);
                            rt = 0.55;
                            p.x = 0.95 + 0.05 * Math.cos(w);
                            p.y = sd * (0.55 + 0.2 * Math.sin(w));
                            p.z = 0.26 + 0.07 * Math.sin(w * 1.3);
                            break;
                        }
                        case "risk": {
                            rt = 1;
                            p.x = 0.86;
                            p.y = sd * (0.2 + 0.03 * Math.sin(t * 5));
                            p.z = 0.42;
                            break;
                        }
                        case "buy":
                        case "sell": {
                            if (this.strikeT < 1) {
                                const u = this.strikeT;
                                const up = u < 0.45 ? smooth(u / 0.45) : 1 - smooth(clamp((u - 0.45) / 0.12, 0, 1));
                                rt = 1;
                                p.x = 0.92;
                                p.y = sd * 0.42;
                                p.z = 0.16 + 0.78 * up;
                            }
                            break;
                        }
                        case "error": {
                            rt = 0.9;
                            p.x = 0.72;
                            p.y = sd * 0.72;
                            p.z = 0.32 + 0.14 * Math.sin(t * 38 + sd);
                            break;
                        }
                        case "fill": {
                            rt = 0.9;
                            p.x = 0.7;
                            p.y = sd * 0.58;
                            p.z = 0.62 + 0.08 * Math.sin(t * 9 + sd);
                            break;
                        }
                        case "idle": {
                            // occasional feeler twitch
                            const tw = Math.max(0, Math.sin(t * 0.9 + (sd > 0 ? 2.1 : 0)) - 0.93) / 0.07;
                            if (tw > 0) {
                                rt = tw * 0.5;
                                p.x = 0.98;
                                p.y = sd * 0.62;
                                p.z = 0.2 + 0.1 * tw;
                            }
                            break;
                        }
                        default:
                            break;
                    }
                }
            }
            l.raise = approach(l.raise, rt, 13, dt);
            if (l.raise > 0.02 && !l.stepping) {
                // while a leg is lifted its planted foot follows the body
                l.foot = this.toWorld(l.rest.x, l.rest.y);
            }
        }
    }
    computeGeometry() {
        const s = this.s;
        this.geo = this.legs.map((l) => {
            const hipW = this.toWorld(l.hip.x, l.hip.y);
            const hz = (this.bodyZ + this.bobNow) * s;
            let fx = l.foot.x;
            let fy = l.foot.y;
            let fz = l.footZ * s;
            if (l.raise > 0.01) {
                const e = smooth(clamp(l.raise, 0, 1));
                const pw = this.toWorld(l.pose.x, l.pose.y);
                fx = lerp(fx, pw.x, e);
                fy = lerp(fy, pw.y, e);
                fz = lerp(fz, l.pose.z * s, e);
            }
            return solveLeg([hipW.x, hipW.y, hz], [fx, fy, fz], l.a * s, l.bc * s);
        });
    }
    updateFx(dt) {
        // silk dragline from the spinnerets
        if (this.showTrail) {
            const sp = this.toWorld(-0.84 * BODY, 0);
            const last = this.trail[this.trail.length - 1];
            if (this.speed > 0.4 * this.s && (!last || Math.hypot(sp.x - last.x, sp.y - last.y) > 0.07 * this.s)) {
                this.trail.push({ x: sp.x, y: sp.y, t: this.time });
            }
            while (this.trail.length && this.time - this.trail[0].t > this.trailLife)
                this.trail.shift();
        }
        for (const sp of this.sparks) {
            sp.life += dt;
            sp.x += sp.vx * dt;
            sp.y += sp.vy * dt;
            sp.vy += this.s * 6 * dt;
        }
        this.sparks = this.sparks.filter((p) => p.life < p.max);
        for (const p of this.pulses)
            p.t += dt;
        this.pulses = this.pulses.filter((p) => p.t < p.max);
    }
    /* --------------------------------- draw --------------------------------- */
    draw(ctx) {
        const s = this.s;
        ctx.save();
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        this.drawTrail(ctx);
        this.drawGround(ctx);
        this.drawShadows(ctx);
        let jx = 0;
        let jy = 0;
        if (this.shake > 0) {
            jx = (Math.random() - 0.5) * s * 0.09 * (this.shake / 0.7);
            jy = (Math.random() - 0.5) * s * 0.05 * (this.shake / 0.7);
        }
        ctx.translate(jx, jy);
        const back = [];
        const front = [];
        this.legs.forEach((l, idx) => {
            (this.geo[idx].foot[1] < this.pos.y ? back : front).push(idx);
        });
        for (const i of back)
            this.drawLeg(ctx, i);
        this.drawBody(ctx);
        for (const i of front)
            this.drawLeg(ctx, i);
        this.drawOverhead(ctx);
        ctx.restore();
        this.drawSparks(ctx);
        if (this.showLabel)
            this.drawLabel(ctx);
    }
    proj(x, y, z) {
        return [x, y - z * ZK];
    }
    drawTrail(ctx) {
        if (!this.showTrail || this.trail.length < 2)
            return;
        const s = this.s;
        const sp = this.toWorld(-0.84 * BODY, 0);
        const pts = [...this.trail, { x: sp.x, y: sp.y, t: this.time }];
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        const zl = this.bodyZ * 0.55 * s;
        for (let i = 1; i < pts.length; i++) {
            const a = pts[i - 1];
            const b = pts[i];
            const age = clamp((this.time - b.t) / this.trailLife, 0, 1);
            const al = Math.pow(1 - age, 1.4);
            // soft glow + thin bright thread
            ctx.strokeStyle = rgba(this.base, 0.16 * al);
            ctx.lineWidth = Math.max(2, s * 0.1);
            ctx.beginPath();
            ctx.moveTo(a.x, a.y - zl * ZK);
            ctx.lineTo(b.x, b.y - zl * ZK);
            ctx.stroke();
            ctx.strokeStyle = rgba(mixRgb(this.base, WHITE, 0.45), 0.75 * al);
            ctx.lineWidth = Math.max(0.8, s * 0.028);
            ctx.beginPath();
            ctx.moveTo(a.x, a.y - zl * ZK);
            ctx.lineTo(b.x, b.y - zl * ZK);
            ctx.stroke();
            if (i % 7 === 0) {
                ctx.fillStyle = rgba(mixRgb(this.base, WHITE, 0.6), 0.9 * al);
                ctx.beginPath();
                ctx.arc(b.x, b.y - zl * ZK, Math.max(1, s * 0.035), 0, TAU);
                ctx.fill();
            }
        }
        ctx.restore();
    }
    drawGround(ctx) {
        const s = this.s;
        const { x, y } = this.pos;
        ctx.save();
        // aura on the ground: identity colour of the agent
        ctx.globalCompositeOperation = "lighter";
        const aura = ctx.createRadialGradient(x, y, 0, x, y, s * 1.7);
        const ai = this.state === "hold" ? 0.05 : this.state === "idle" ? 0.09 : 0.16;
        aura.addColorStop(0, rgba(this.acc, ai));
        aura.addColorStop(1, rgba(this.acc, 0));
        ctx.fillStyle = aura;
        ctx.beginPath();
        ctx.arc(x, y, s * 1.7, 0, TAU);
        ctx.fill();
        ctx.globalCompositeOperation = "source-over";
        if (this.state === "risk") {
            // checking: rotating dashed ring + sweeping scan wedge
            const R = s * 1.3;
            ctx.setLineDash([s * 0.12, s * 0.1]);
            ctx.lineDashOffset = -this.time * s * 0.9;
            ctx.strokeStyle = rgba(AMBER, 0.65);
            ctx.lineWidth = Math.max(1, s * 0.03);
            ctx.beginPath();
            ctx.arc(x, y, R, 0, TAU);
            ctx.stroke();
            ctx.setLineDash([]);
            const a0 = this.time * 3.2;
            const g = ctx.createRadialGradient(x, y, 0, x, y, R);
            g.addColorStop(0, rgba(AMBER, 0.0));
            g.addColorStop(1, rgba(AMBER, 0.32));
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.moveTo(x, y);
            ctx.arc(x, y, R, a0, a0 + 0.7);
            ctx.closePath();
            ctx.fill();
        }
        else if (this.state === "hold") {
            ctx.setLineDash([s * 0.06, s * 0.14]);
            ctx.strokeStyle = rgba(this.base, 0.35);
            ctx.lineWidth = Math.max(1, s * 0.025);
            ctx.beginPath();
            ctx.arc(x, y, s * 1.2, 0, TAU);
            ctx.stroke();
            ctx.setLineDash([]);
        }
        else if (this.state === "think") {
            const R = s * (1.15 + 0.06 * Math.sin(this.time * 5));
            ctx.strokeStyle = rgba(this.base, 0.28);
            ctx.lineWidth = Math.max(1, s * 0.025);
            ctx.beginPath();
            ctx.arc(x, y, R, 0, TAU);
            ctx.stroke();
        }
        for (const p of this.pulses) {
            const u = p.t / p.max;
            ctx.strokeStyle = rgba(p.c, (1 - u) * 0.9);
            ctx.lineWidth = Math.max(1, s * 0.06 * (1 - u) + 0.6);
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.r * smooth(u) + s * 0.2, 0, TAU);
            ctx.stroke();
        }
        ctx.restore();
    }
    drawShadows(ctx) {
        const s = this.s;
        ctx.save();
        // body
        const bx = this.pos.x + this.bodyZ * s * 0.3;
        const by = this.pos.y + this.bodyZ * s * 0.2;
        ctx.fillStyle = "rgba(0,0,0,0.38)";
        ctx.save();
        ctx.translate(bx, by);
        ctx.rotate(this.ang);
        ctx.beginPath();
        ctx.ellipse(-0.22 * s * BODY, 0, 0.62 * s * BODY, 0.3 * s * BODY, 0, 0, TAU);
        ctx.fill();
        ctx.restore();
        // legs
        ctx.strokeStyle = "rgba(0,0,0,0.3)";
        this.geo.forEach((g) => {
            const pts = [g.hip, g.knee, g.mid, g.foot];
            ctx.lineWidth = Math.max(1, s * 0.05);
            ctx.beginPath();
            pts.forEach((p, k) => {
                const px = p[0] + p[2] * 0.3;
                const py = p[1] + p[2] * 0.2;
                if (k === 0)
                    ctx.moveTo(px, py);
                else
                    ctx.lineTo(px, py);
            });
            ctx.stroke();
        });
        ctx.restore();
    }
    drawLeg(ctx, idx) {
        const s = this.s;
        const g = this.geo[idx];
        const P = this.palette;
        const pts = [g.hip, g.knee, g.mid, g.foot].map((p) => this.proj(p[0], p[1], p[2]));
        const widths = [0.1 * s, 0.072 * s, 0.05 * s, 0.014 * s].map((w) => Math.max(w, 1));
        const lifted = this.legs[idx].stepping ? 1 : 0;
        // soft glow at the knee (hydraulic joint)
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        const kn = pts[1];
        const kg = ctx.createRadialGradient(kn[0], kn[1], 0, kn[0], kn[1], s * 0.2);
        const ki = 0.2 + 0.25 * lifted + (this.state === "think" ? 0.25 : 0);
        kg.addColorStop(0, rgba(this.acc, ki));
        kg.addColorStop(1, rgba(this.acc, 0));
        ctx.fillStyle = kg;
        ctx.beginPath();
        ctx.arc(kn[0], kn[1], s * 0.2, 0, TAU);
        ctx.fill();
        ctx.restore();
        for (let k = 0; k < 3; k++) {
            const a = pts[k];
            const b = pts[k + 1];
            const dx = b[0] - a[0];
            const dy = b[1] - a[1];
            const len = Math.hypot(dx, dy) || 1;
            const nx = -dy / len;
            const ny = dx / len;
            const wa = widths[k] / 2;
            const wb = widths[k + 1] / 2;
            ctx.fillStyle = P.leg;
            ctx.beginPath();
            ctx.moveTo(a[0] + nx * wa, a[1] + ny * wa);
            ctx.lineTo(b[0] + nx * wb, b[1] + ny * wb);
            ctx.lineTo(b[0] - nx * wb, b[1] - ny * wb);
            ctx.lineTo(a[0] - nx * wa, a[1] - ny * wa);
            ctx.closePath();
            ctx.fill();
            // rim light (top edge)
            const up = ny < 0 ? 1 : -1; // pick the edge facing up-screen
            ctx.strokeStyle = rgba(hexToRgb(P.legHi), 0.7);
            ctx.lineWidth = Math.max(0.7, widths[k] * 0.2);
            ctx.beginPath();
            ctx.moveTo(a[0] + nx * wa * 0.55 * up, a[1] + ny * wa * 0.55 * up);
            ctx.lineTo(b[0] + nx * wb * 0.55 * up, b[1] + ny * wb * 0.55 * up);
            ctx.stroke();
            // setae (fine hairs) on tibia + metatarsus
            if (k > 0 && s > 22) {
                ctx.strokeStyle = rgba(hexToRgb(P.legHi), 0.4);
                ctx.lineWidth = 0.7;
                for (const f of [0.3, 0.55, 0.8]) {
                    const hx = lerp(a[0], b[0], f);
                    const hy = lerp(a[1], b[1], f);
                    const w = lerp(wa, wb, f);
                    for (const sg of [-1, 1]) {
                        ctx.beginPath();
                        ctx.moveTo(hx + nx * w * sg * 0.8, hy + ny * w * sg * 0.8);
                        ctx.lineTo(hx + nx * (w + s * 0.035) * sg + (dx / len) * s * 0.025, hy + ny * (w + s * 0.035) * sg + (dy / len) * s * 0.025);
                        ctx.stroke();
                    }
                }
            }
        }
        // joints: femur-patella knee glows, tibia-metatarsus is a small collar
        ctx.fillStyle = P.shell2;
        ctx.strokeStyle = rgba(this.acc, 0.9);
        ctx.lineWidth = Math.max(1, s * 0.022);
        ctx.beginPath();
        ctx.arc(pts[1][0], pts[1][1], widths[1] * 0.5, 0, TAU);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = P.leg;
        ctx.strokeStyle = rgba(hexToRgb(P.legHi), 0.8);
        ctx.lineWidth = Math.max(0.8, s * 0.014);
        ctx.beginPath();
        ctx.arc(pts[2][0], pts[2][1], widths[2] * 0.55, 0, TAU);
        ctx.fill();
        ctx.stroke();
        // tarsal claw
        const e = pts[3];
        const m = pts[2];
        const cl = Math.hypot(e[0] - m[0], e[1] - m[1]) || 1;
        ctx.strokeStyle = rgba(mixRgb(this.acc, WHITE, 0.3), 0.85);
        ctx.lineWidth = Math.max(0.8, s * 0.016);
        ctx.beginPath();
        ctx.moveTo(e[0], e[1]);
        ctx.lineTo(e[0] + ((e[0] - m[0]) / cl) * s * 0.06, e[1] + ((e[1] - m[1]) / cl) * s * 0.06);
        ctx.stroke();
    }
    eyeIntensity(k) {
        const t = this.time;
        const blink = this.blinkT > 0 && this.state !== "error" ? 0.08 : 1;
        let v = 0.8;
        let squint = 1;
        switch (this.state) {
            case "observe": {
                const pos = Math.sin(t * 2.4) * 0.13;
                v = 0.62 + 0.55 * Math.max(0, 1 - Math.abs(EYES[k].y - pos) * 9);
                break;
            }
            case "think": {
                const head = (t * 9) % 8;
                const ringIdx = EYE_RING.indexOf(k);
                let d = (head - ringIdx + 8) % 8;
                v = 0.22 + 0.95 * Math.max(0, 1 - d / 3.2);
                break;
            }
            case "risk":
                v = 1;
                squint = 0.48;
                break;
            case "hold":
                v = 0.3;
                squint = 0.55;
                break;
            case "error":
                v = Math.sin(t * 37 + k * 5.3) > -0.2 ? 0.95 : 0.12;
                break;
            case "buy":
            case "sell":
                v = 1;
                break;
            case "fill":
                v = 1.1;
                break;
            default:
                v = 0.78;
        }
        return { v: clamp(v * blink, 0, 1.2), squint };
    }
    drawBody(ctx) {
        const s = this.s;
        const P = this.palette;
        const t = this.time;
        const [sx, sy] = this.proj(this.pos.x, this.pos.y, (this.bodyZ + this.bobNow) * s);
        const act = this.state === "think" ? 1 : this.state === "observe" ? 0.75 : this.state === "hold" ? 0.25 : 0.5;
        ctx.save();
        ctx.translate(sx, sy);
        ctx.rotate(this.ang);
        ctx.scale(s * BODY, s * BODY);
        const shell = (cx, cy, r) => {
            const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
            g.addColorStop(0, P.shell1);
            g.addColorStop(0.55, P.shell2);
            g.addColorStop(1, P.shell3);
            return g;
        };
        /* ---- spinnerets (silk source) ---- */
        ctx.fillStyle = P.shell3;
        for (const sg of [-1, 1]) {
            ctx.beginPath();
            ctx.ellipse(-0.8, 0.032 * sg, 0.05, 0.026, 0, 0, TAU);
            ctx.fill();
        }
        /* ---- abdomen ---- */
        ctx.save();
        ctx.translate(-0.1, 0);
        ctx.rotate(this.abd);
        const breath = 1 + 0.018 * Math.sin(t * 1.7);
        ctx.scale(breath, breath);
        ctx.translate(0.1, 0);
        const abdPath = () => {
            ctx.beginPath();
            ctx.moveTo(-0.08, -0.1);
            ctx.bezierCurveTo(-0.2, -0.36, -0.68, -0.36, -0.84, 0);
            ctx.bezierCurveTo(-0.68, 0.36, -0.2, 0.36, -0.08, 0.1);
            ctx.closePath();
        };
        abdPath();
        ctx.fillStyle = shell(-0.36, -0.07, 0.55);
        ctx.fill();
        ctx.save();
        abdPath();
        ctx.clip();
        // armoured plates with glowing seams
        for (let k = 0; k < 6; k++) {
            const x = -0.2 - k * 0.11;
            ctx.beginPath();
            ctx.moveTo(x, -0.4);
            ctx.quadraticCurveTo(x - 0.07, 0, x, 0.4);
            ctx.strokeStyle = rgba(this.acc, 0.1 + 0.08 * act);
            ctx.lineWidth = 0.012;
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(x + 0.012, -0.4);
            ctx.quadraticCurveTo(x - 0.058, 0, x + 0.012, 0.4);
            ctx.strokeStyle = "rgba(255,255,255,0.05)";
            ctx.lineWidth = 0.008;
            ctx.stroke();
        }
        // specular sheen
        const sh = ctx.createLinearGradient(-0.2, -0.34, -0.5, 0.05);
        sh.addColorStop(0, "rgba(255,255,255,0.16)");
        sh.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = sh;
        ctx.fillRect(-0.9, -0.4, 0.9, 0.5);
        // candle-spine: the spider carries a price chart on its back
        const gl = 0.55 + 0.45 * act + this.flash * 0.6;
        ctx.globalCompositeOperation = "lighter";
        ctx.beginPath();
        CANDLES.forEach((c, i) => {
            const m = c.mid + Math.sin(t * (2 + act * 3) + i * 1.3) * 0.025 * act;
            if (i === 0)
                ctx.moveTo(c.x, m);
            else
                ctx.lineTo(c.x, m);
        });
        ctx.strokeStyle = rgba(this.acc, 0.55 * gl);
        ctx.lineWidth = 0.01;
        ctx.stroke();
        CANDLES.forEach((c, i) => {
            const pulse = 1 + 0.3 * act * Math.sin(t * (2.5 + act * 3) + i * 1.3);
            const h = c.h * pulse;
            const m = c.mid + Math.sin(t * (2 + act * 3) + i * 1.3) * 0.025 * act;
            // wick (runs along body-width axis = price axis)
            ctx.strokeStyle = rgba(this.acc, 0.85 * gl);
            ctx.lineWidth = 0.009;
            ctx.beginPath();
            ctx.moveTo(c.x, m - h / 2 - 0.045);
            ctx.lineTo(c.x, m + h / 2 + 0.045);
            ctx.stroke();
            if (c.up) {
                ctx.fillStyle = rgba(mixRgb(this.acc, WHITE, 0.25), 0.95 * gl);
                ctx.fillRect(c.x - 0.025, m - h / 2, 0.05, h);
            }
            else {
                ctx.strokeStyle = rgba(this.acc, 0.95 * gl);
                ctx.lineWidth = 0.011;
                ctx.strokeRect(c.x - 0.022, m - h / 2, 0.044, h);
            }
        });
        ctx.globalCompositeOperation = "source-over";
        ctx.restore(); // clip
        abdPath();
        ctx.strokeStyle = rgba(hexToRgb(P.legHi), 0.55);
        ctx.lineWidth = 0.014;
        ctx.stroke();
        ctx.restore(); // abdomen transform
        /* ---- pedicel (waist) ---- */
        ctx.fillStyle = P.shell3;
        ctx.beginPath();
        ctx.ellipse(-0.1, 0, 0.06, 0.07, 0, 0, TAU);
        ctx.fill();
        /* ---- chelicerae (fangs) ---- */
        const open = this.state === "error" ? 0.55 : this.strikeT < 0.6 && (this.state === "buy" || this.state === "sell") ? 0.5 : 0.12;
        for (const sg of [-1, 1]) {
            ctx.save();
            ctx.translate(0.33, 0.05 * sg);
            ctx.rotate(open * sg);
            ctx.fillStyle = P.shell2;
            ctx.beginPath();
            ctx.ellipse(0.03, 0, 0.055, 0.032, 0, 0, TAU);
            ctx.fill();
            ctx.strokeStyle = rgba(mixRgb(this.acc, WHITE, 0.4), 0.95);
            ctx.lineWidth = 0.014;
            ctx.beginPath();
            ctx.moveTo(0.06, 0);
            ctx.quadraticCurveTo(0.13, -0.01 * sg, 0.14, -0.045 * sg);
            ctx.stroke();
            ctx.restore();
        }
        /* ---- pedipalps (tasters) ---- */
        for (const sg of [-1, 1]) {
            const wob = Math.sin(t * (this.state === "think" ? 14 : 2.2) + sg) * (this.state === "think" ? 0.06 : 0.025);
            const bx = 0.3;
            const by = 0.085 * sg;
            const mx = 0.43 + wob;
            const my = 0.15 * sg;
            const ex = 0.52 + wob * 1.4;
            const ey = 0.13 * sg + wob * sg;
            ctx.strokeStyle = P.leg;
            ctx.lineWidth = 0.034;
            ctx.beginPath();
            ctx.moveTo(bx, by);
            ctx.lineTo(mx, my);
            ctx.lineTo(ex, ey);
            ctx.stroke();
            ctx.strokeStyle = rgba(hexToRgb(P.legHi), 0.55);
            ctx.lineWidth = 0.008;
            ctx.beginPath();
            ctx.moveTo(bx, by - 0.01 * sg);
            ctx.lineTo(mx, my - 0.01 * sg);
            ctx.stroke();
            ctx.fillStyle = P.shell2;
            ctx.strokeStyle = rgba(this.acc, 0.8);
            ctx.lineWidth = 0.01;
            ctx.beginPath();
            ctx.arc(ex, ey, 0.03, 0, TAU);
            ctx.fill();
            ctx.stroke();
        }
        /* ---- cephalothorax ---- */
        const cephPath = () => {
            ctx.beginPath();
            ctx.moveTo(0.37, 0);
            ctx.bezierCurveTo(0.36, -0.15, 0.24, -0.26, 0.06, -0.25);
            ctx.bezierCurveTo(-0.07, -0.24, -0.13, -0.14, -0.13, 0);
            ctx.bezierCurveTo(-0.13, 0.14, -0.07, 0.24, 0.06, 0.25);
            ctx.bezierCurveTo(0.24, 0.26, 0.36, 0.15, 0.37, 0);
            ctx.closePath();
        };
        cephPath();
        ctx.fillStyle = shell(0.12, -0.06, 0.42);
        ctx.fill();
        ctx.save();
        cephPath();
        ctx.clip();
        // facets
        ctx.strokeStyle = "rgba(255,255,255,0.06)";
        ctx.lineWidth = 0.008;
        ctx.beginPath();
        ctx.moveTo(0.3, 0);
        ctx.lineTo(0.02, -0.2);
        ctx.moveTo(0.3, 0);
        ctx.lineTo(0.02, 0.2);
        ctx.moveTo(0.02, -0.2);
        ctx.lineTo(-0.1, 0);
        ctx.lineTo(0.02, 0.2);
        ctx.stroke();
        // circuit traces: fovea -> eyes
        ctx.globalCompositeOperation = "lighter";
        ctx.strokeStyle = rgba(this.acc, 0.3 + 0.3 * act);
        ctx.lineWidth = 0.01;
        ctx.beginPath();
        ctx.moveTo(-0.02, 0);
        ctx.lineTo(0.12, 0);
        ctx.lineTo(0.17, -0.05);
        ctx.lineTo(0.2, -0.06);
        ctx.moveTo(0.12, 0);
        ctx.lineTo(0.17, 0.05);
        ctx.lineTo(0.2, 0.06);
        ctx.moveTo(0.05, 0);
        ctx.lineTo(0.1, -0.1);
        ctx.lineTo(0.17, -0.115);
        ctx.moveTo(0.05, 0);
        ctx.lineTo(0.1, 0.1);
        ctx.lineTo(0.17, 0.115);
        ctx.stroke();
        // fovea hexagon
        ctx.beginPath();
        for (let k = 0; k < 6; k++) {
            const a = (k / 6) * TAU;
            const px = -0.03 + Math.cos(a) * 0.035;
            const py = Math.sin(a) * 0.035;
            if (k === 0)
                ctx.moveTo(px, py);
            else
                ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fillStyle = rgba(this.acc, 0.35 + 0.4 * act);
        ctx.fill();
        ctx.globalCompositeOperation = "source-over";
        const sh2 = ctx.createLinearGradient(0.3, -0.25, 0, 0.1);
        sh2.addColorStop(0, "rgba(255,255,255,0.2)");
        sh2.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = sh2;
        ctx.fillRect(-0.15, -0.3, 0.55, 0.35);
        ctx.restore();
        cephPath();
        ctx.strokeStyle = rgba(hexToRgb(P.legHi), 0.7);
        ctx.lineWidth = 0.014;
        ctx.stroke();
        /* ---- eyes ---- */
        EYES.forEach((e, k) => {
            const { v, squint } = this.eyeIntensity(k);
            ctx.fillStyle = "#04020a";
            ctx.beginPath();
            ctx.ellipse(e.x, e.y, e.r * 1.35, e.r * 1.35 * Math.max(squint, 0.6), 0, 0, TAU);
            ctx.fill();
            if (v <= 0.02)
                return;
            const hot = mixRgb(this.acc, WHITE, 0.55);
            ctx.save();
            ctx.globalCompositeOperation = "lighter";
            const halo = ctx.createRadialGradient(e.x, e.y, 0, e.x, e.y, e.r * 3.4);
            halo.addColorStop(0, rgba(this.acc, 0.5 * v));
            halo.addColorStop(1, rgba(this.acc, 0));
            ctx.fillStyle = halo;
            ctx.beginPath();
            ctx.arc(e.x, e.y, e.r * 3.4, 0, TAU);
            ctx.fill();
            ctx.restore();
            const ig = ctx.createRadialGradient(e.x - e.r * 0.25, e.y - e.r * 0.25, 0, e.x, e.y, e.r);
            ig.addColorStop(0, rgba(hot, Math.min(1, v + 0.1)));
            ig.addColorStop(0.6, rgba(this.acc, 0.95 * Math.min(1, v + 0.15)));
            ig.addColorStop(1, rgba(this.acc, 0.5 * Math.min(1, v + 0.1)));
            ctx.fillStyle = ig;
            ctx.beginPath();
            ctx.ellipse(e.x, e.y, e.r * (0.78 + 0.2 * Math.min(v, 1)), e.r * (0.78 + 0.2 * Math.min(v, 1)) * squint, 0, 0, TAU);
            ctx.fill();
            ctx.fillStyle = `rgba(255,255,255,${0.75 * Math.min(v, 1)})`;
            ctx.beginPath();
            ctx.arc(e.x - e.r * 0.3, e.y - e.r * 0.3 * squint, e.r * 0.2, 0, TAU);
            ctx.fill();
        });
        /* ---- silk bead at the spinnerets ---- */
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        ctx.fillStyle = rgba(mixRgb(this.acc, WHITE, 0.5), 0.9);
        ctx.beginPath();
        ctx.arc(-0.86, 0, 0.018, 0, TAU);
        ctx.fill();
        ctx.restore();
        // fill flash over the whole body
        if (this.flash > 0) {
            ctx.save();
            ctx.globalCompositeOperation = "lighter";
            ctx.fillStyle = rgba(mixRgb(this.acc, WHITE, 0.5), this.flash * 0.35);
            cephPath();
            ctx.fill();
            abdPath();
            ctx.fill();
            ctx.restore();
        }
        ctx.restore();
    }
    drawOverhead(ctx) {
        const s = this.s;
        const t = this.time;
        const [hx, hy] = this.proj(this.toWorld(0.15 * BODY, 0).x, this.toWorld(0.15 * BODY, 0).y, (this.bodyZ + 0.62) * s);
        ctx.save();
        if (this.state === "think") {
            // three thought-dots orbit above the head
            ctx.globalCompositeOperation = "lighter";
            for (let k = 0; k < 3; k++) {
                const a = t * 4.2 + (k * TAU) / 3;
                const px = hx + Math.cos(a) * s * 0.3;
                const py = hy + Math.sin(a) * s * 0.11;
                const front = Math.sin(a) > 0 ? 1 : 0.55;
                const g = ctx.createRadialGradient(px, py, 0, px, py, s * 0.13);
                g.addColorStop(0, rgba(mixRgb(this.acc, WHITE, 0.5), 0.95 * front));
                g.addColorStop(1, rgba(this.acc, 0));
                ctx.fillStyle = g;
                ctx.beginPath();
                ctx.arc(px, py, s * 0.13, 0, TAU);
                ctx.fill();
            }
        }
        else if (this.state === "error") {
            // warning triangle that blinks
            if (Math.sin(t * 16) > -0.3) {
                const w = s * 0.2;
                ctx.fillStyle = rgba(RED, 0.95);
                ctx.beginPath();
                ctx.moveTo(hx, hy - w);
                ctx.lineTo(hx + w * 0.95, hy + w * 0.7);
                ctx.lineTo(hx - w * 0.95, hy + w * 0.7);
                ctx.closePath();
                ctx.fill();
                ctx.fillStyle = "#fff";
                ctx.fillRect(hx - w * 0.07, hy - w * 0.4, w * 0.14, w * 0.62);
                ctx.fillRect(hx - w * 0.07, hy + w * 0.35, w * 0.14, w * 0.14);
            }
        }
        else if (this.state === "hold") {
            // pause glyph
            ctx.fillStyle = rgba(this.base, 0.8);
            const w = s * 0.06;
            const h = s * 0.2;
            ctx.fillRect(hx - w * 2, hy - h / 2, w, h);
            ctx.fillRect(hx + w, hy - h / 2, w, h);
        }
        ctx.restore();
    }
    drawSparks(ctx) {
        if (!this.sparks.length)
            return;
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        for (const p of this.sparks) {
            const u = p.life / p.max;
            ctx.fillStyle = rgba(p.c, 1 - u);
            ctx.beginPath();
            ctx.arc(p.x, p.y, Math.max(0.8, this.s * 0.04 * (1 - u)), 0, TAU);
            ctx.fill();
        }
        ctx.restore();
    }
    drawLabel(ctx) {
        const s = this.s;
        const [x, y] = this.proj(this.pos.x, this.pos.y, (this.bodyZ + 0.95) * s);
        const stateCol = this.state === "buy" ? BUY_RGB : this.state === "sell" ? SELL_RGB : this.state === "risk" ? AMBER : this.state === "error" ? RED : this.base;
        const main = `${this.tag} · ${STATE_TEXT[this.state]}`;
        const fs = clamp(Math.round(s * 0.3), 10, 16);
        ctx.save();
        ctx.font = `600 ${fs}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
        ctx.textBaseline = "middle";
        const w1 = ctx.measureText(main).width;
        ctx.font = `500 ${fs - 1}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
        const note = this.note ? this.note.slice(0, 34) : "";
        const w2 = note ? ctx.measureText(note).width : 0;
        const padX = 8;
        const w = Math.max(w1, w2) + padX * 2 + 10;
        const h = note ? fs * 2.5 + 4 : fs * 1.5 + 6;
        const bx = x - w / 2;
        const by = y - h;
        ctx.fillStyle = "rgba(9,6,11,0.82)";
        ctx.strokeStyle = rgba(stateCol, 0.55);
        ctx.lineWidth = 1;
        roundRect(ctx, bx, by, w, h, 6);
        ctx.fill();
        ctx.stroke();
        // status dot
        ctx.fillStyle = rgba(stateCol, 1);
        ctx.beginPath();
        ctx.arc(bx + padX, by + (note ? fs * 0.95 + 2 : h / 2), 2.6, 0, TAU);
        ctx.fill();
        ctx.font = `600 ${fs}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
        ctx.fillStyle = "#f4eef1";
        ctx.fillText(main, bx + padX + 9, by + (note ? fs * 0.95 + 2 : h / 2) + 0.5);
        if (note) {
            ctx.font = `500 ${fs - 1}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`;
            ctx.fillStyle = "rgba(244,238,241,0.62)";
            ctx.fillText(note, bx + padX + 9, by + fs * 1.95 + 4);
        }
        ctx.restore();
    }
}
/* ------------------------------ geometry ------------------------------ */
function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
}
/**
 * Closed-form 2-bone IK in the vertical plane that contains hip and foot.
 * femur = a, (patella+tibia+metatarsus+tarsus) = bc. The knee always bends UP.
 * The long second bar is split at the tibia-metatarsus joint with a slight upward kink.
 */
function solveLeg(hip, foot, a, bc) {
    const dx = foot[0] - hip[0];
    const dy = foot[1] - hip[1];
    const dz = foot[2] - hip[2];
    let D = Math.hypot(dx, dy);
    if (D < 1e-4)
        D = 1e-4;
    const ux = dx / D;
    const uy = dy / D;
    let R = Math.hypot(D, dz);
    const rMax = a + bc - a * 0.02;
    const rMin = Math.abs(a - bc) + a * 0.05;
    const Rc = clamp(R, rMin, rMax);
    const f = Rc === R ? foot : [hip[0] + (dx / R) * Rc, hip[1] + (dy / R) * Rc, hip[2] + (dz / R) * Rc];
    R = Rc;
    const psi = Math.atan2(f[2] - hip[2], Math.hypot(f[0] - hip[0], f[1] - hip[1]));
    const cosA = clamp((a * a + R * R - bc * bc) / (2 * a * R), -1, 1);
    const A = Math.acos(cosA);
    const ka = psi + A;
    const knee = [
        hip[0] + ux * a * Math.cos(ka),
        hip[1] + uy * a * Math.cos(ka),
        hip[2] + a * Math.sin(ka),
    ];
    // mid joint: along knee->foot with an upward kink
    const vx = f[0] - knee[0];
    const vy = f[1] - knee[1];
    const vz = f[2] - knee[2];
    const vh = Math.hypot(vx, vy) || 1e-4;
    const beta = Math.atan2(vz, vh);
    const kink = bc * 0.09;
    const mid = [
        knee[0] + vx * SPLIT + ux * -Math.sin(beta) * kink,
        knee[1] + vy * SPLIT + uy * -Math.sin(beta) * kink,
        knee[2] + vz * SPLIT + Math.cos(beta) * kink,
    ];
    return { hip, knee, mid, foot: f };
}

  window.PALETTES = PALETTES;
  window.resolvePalette = resolvePalette;
  window.SpiderRig = SpiderRig;
  window.STATE_TEXT = STATE_TEXT;
})();
