// ---------------------------------------------------------------------------
// MHT multimodal dialogue without the browser: the formulas of
// computeMultimodalMetrics in tracker.html (checked by
// tools/check_multimodal_formulas.js). One step per camera frame.
//
// Differences from the tracker's live output, on purpose: a metric is sent only
// while all its inputs are live (as the tracker does for the recording, where a
// missing input gives null instead of a misleading 0), and onsetLeadMs only
// after a first lead has been measured.
//
// Commands: multimodal kinetic|sound|spatial|timbral|gyro 0|1, multimodal arm left|right,
//           multimodal gyros PROXIMAL DISTAL, multimodal status, multimodal off
// Inputs: frame() camera engine, emg() armband, audio() [v8 mht_audio.js], imu() ring or boards (Bluetooth, stage 4),
//         gyro(name, ...) orientation of witmotion, colmi, esp32, nano.
// ---------------------------------------------------------------------------
const r3 = (v) => parseFloat(v.toFixed(3)), clip = (v) => Math.max(0, Math.min(1, v)), RAD = Math.PI / 180;
const MODULES = ['kinetic', 'sound', 'spatial', 'timbral', 'gyro'], LIVE_MS = 1000;
const SENSORS = ['witmotion', 'colmi', 'esp32', 'nano'];

class Multimodal {
    constructor() {
        this.on = Object.fromEntries(MODULES.map((m) => [m, false]));
        this.leftArm = false; this.prox = 'witmotion'; this.dist = 'esp32';
        this.emgNorm = 0; this.rms = 0; this.centroid = 0; this.imuNow = null; this.gyros = {};
        this.t = { emg: null, audio: null, imu: null };
        this.m = { kineticEnergy: 0, stiffnessIndex: 0, soundCoupling: 0, onsetLeadMs: 0, targetVector: { x: 0.5, y: 0.5, z: 0 }, microImpulse: 0, timbralEfficiency: 0, timbralResistance: 0 };
        this.vel = []; this.rmsH = []; this.lastMotor = 0; this.lastAudio = 0; this.lastRot = null; this.measured = false;
    }
    emg(total, now) { this.emgNorm = this.emgNorm * 0.7 + total * 0.3; this.t.emg = now; }
    audio(rms, centroid, now) { this.rms = rms; this.centroid = centroid; this.t.audio = now; }
    imu(v, now) { this.imuNow = v; this.t.imu = now; }
    gyro(name, v, now) { this.gyros[name] = { ...v, t: now }; }
    live(t, now) { return t !== null && t !== undefined && now - t < LIVE_MS; }

    // f: { pose, L: {vel, spd, seen}, R: {...}, hand: {x,y}|null }
    step(f, now) {
        const m = this.m, on = this.on, emgL = this.live(this.t.emg, now), mic = this.live(this.t.audio, now), imuL = this.live(this.t.imu, now);
        const emgNorm = emgL ? this.emgNorm : 0, rms = mic ? this.rms : 0, cen = mic ? this.centroid : 0;
        const vOf = (s) => clip(f.pose ? (f[s].vel || 0) / 250 : (f[s].spd || 0) / 2);
        const hand = !!f.hand, out = {}, missing = [];
        const need = (mod, list) => { const miss = list.filter(([, ok]) => !ok).map(([k]) => k); if (miss.length) missing.push([mod, miss]); return !miss.length; };
        if (on.kinetic) {
            const v = vOf(this.leftArm ? 'L' : 'R');
            m.kineticEnergy = r3(Math.min(1, emgNorm * v * 1.5));
            m.stiffnessIndex = r3(Math.min(1, (emgNorm / (v + 0.15)) * 0.25));
            if (need('kinetic', [['armband', emgL], ['hand', hand]])) { out.kineticEnergy = m.kineticEnergy; out.stiffnessIndex = m.stiffnessIndex; }
        }
        if (on.sound) {
            const v = Math.max(vOf('L'), vOf('R')), a = clip(rms / 0.12);
            this.vel.push(v); this.rmsH.push(a);
            if (this.vel.length > 15) { this.vel.shift(); this.rmsH.shift(); }
            // centred (Pearson) correlation, -1..1, as the tracker (since 3 Dec 2026)
            const n = this.vel.length; let mv = 0, mr = 0;
            for (let i = 0; i < n; i++) { mv += this.vel[i]; mr += this.rmsH[i]; }
            mv /= n; mr /= n;
            let p = 0, sv = 0, sr = 0;
            for (let i = 0; i < n; i++) { const dv = this.vel[i] - mv, dr = this.rmsH[i] - mr; p += dv * dr; sv += dv * dv; sr += dr * dr; }
            const den = Math.sqrt(sv * sr);
            m.soundCoupling = den > 1e-6 ? r3(Math.min(1, Math.max(-1, p / den))) : 0;
            if (v > 0.4 && now - this.lastMotor > 300) this.lastMotor = now;
            if (a > 0.35 && now - this.lastAudio > 300) {
                this.lastAudio = now;
                const d = now - this.lastMotor;
                if (Math.abs(d) < 400) { m.onsetLeadMs = Math.round(d); this.measured = true; }
            }
            if (need('sound', [['audio', mic], ['hand', hand]])) { out.soundCoupling = m.soundCoupling; if (this.measured) out.onsetLeadMs = m.onsetLeadMs; }
        }
        if (on.spatial) {
            const u = this.imuNow || {}, pr = (u.pitch || 0) * RAD, rr = (u.roll || 0) * RAD;
            const hx = f.hand ? f.hand.x : 0.5, hy = f.hand ? f.hand.y : 0.5;
            m.targetVector = { x: r3(clip(hx + Math.sin(rr) * Math.cos(pr) * 0.25)), y: r3(clip(hy - Math.sin(pr) * 0.25)), z: r3(clip(0.5 + Math.cos(rr) * Math.cos(pr) * 0.5)) };
            if (this.lastRot) m.microImpulse = r3(Math.min(1, (Math.abs((u.pitch || 0) - this.lastRot.pitch) + Math.abs((u.roll || 0) - this.lastRot.roll) + Math.abs((u.accZ || 0) - this.lastRot.accZ) * 0.05) / 20));
            this.lastRot = { pitch: u.pitch || 0, roll: u.roll || 0, accZ: u.accZ || 0 };
            if (need('spatial', [['imu', imuL]])) { out.microImpulse = m.microImpulse; if (hand) out.targetVector = { ...m.targetVector }; }
        }
        if (on.timbral) {
            const c = clip(cen / 4000);
            m.timbralEfficiency = r3(Math.min(1, (c / (emgNorm + 0.15)) * 0.35));
            m.timbralResistance = r3(Math.min(1, emgNorm * (1 - c)));
            if (need('timbral', [['armband', emgL], ['audio', mic]])) { out.timbralEfficiency = m.timbralEfficiency; out.timbralResistance = m.timbralResistance; }
        }
        if (on.gyro) {
            const P = this.gyros[this.prox] || {}, D = this.gyros[this.dist] || {};
            const dir = (g) => { const p = (g.pitch || 0) * RAD, y = (g.yaw || 0) * RAD; return [Math.cos(p) * Math.cos(y), Math.sin(p), Math.cos(p) * Math.sin(y)]; };
            const a = dir(P), b = dir(D), dot = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
            const w1 = Math.hypot(P.gx || 0, P.gy || 0, P.gz || 0), w2 = Math.hypot(D.gx || 0, D.gy || 0, D.gz || 0), hi = Math.max(w1, w2), lo = Math.min(w1, w2);
            const v = { jointFlexionAngle: parseFloat((Math.acos(dot) / RAD).toFixed(1)),
                axialTwist: parseFloat(((((((D.roll || 0) - (P.roll || 0)) + 180) % 360) + 360) % 360 - 180).toFixed(1)),
                kineticChainSync: parseFloat(clip(hi > 3 ? (lo + 0.5) / (hi + 0.5) : 1).toFixed(2)) };
            Object.assign(m, v);
            if (need('gyro', [[this.prox, this.live(P.t, now)], [this.dist, this.live(D.t, now)]])) Object.assign(out, v);
        }
        return { out, missing };
    }
}

// post(type, payload): to the bridge; say(...): state to Max
function createMultimodal({ post, say, clock }) {
    const mm = new Multimodal(); let lastSend = 0, lastMiss = '';
    function frame(f) {
        if (!MODULES.some((k) => mm.on[k])) return;
        const now = clock(), { out, missing } = mm.step(f, now);
        const key = JSON.stringify(missing);
        if (key !== lastMiss) { lastMiss = key; if (missing.length) missing.forEach(([k, l]) => say(k, 'waiting', ...l)); else say('all_inputs_live'); }
        if (Object.keys(out).length && now - lastSend > 40) { lastSend = now; post('multimodal_dialogue', out); }
    }
    function cmd(what, a, b) {
        if (MODULES.includes(what) && (a === 0 || a === 1)) {
            mm.on[what] = !!a; lastMiss = ''; say(what, a);
            if (what === 'sound') { mm.vel = []; mm.rmsH = []; mm.measured = false; }
            if (what === 'spatial') mm.lastRot = null;
        } else if (what === 'off') { MODULES.forEach((k) => { mm.on[k] = false; }); lastMiss = ''; say('off'); }
        else if (what === 'arm' && (a === 'left' || a === 'right')) { mm.leftArm = a === 'left'; say('arm', a); }
        else if (what === 'gyros' && SENSORS.includes(a) && SENSORS.includes(b) && a !== b) { mm.prox = a; mm.dist = b; say('gyros', a, b); }
        else if (what === 'status') {
            const now = clock();
            MODULES.forEach((k) => say(k, mm.on[k] ? 1 : 0));
            ['emg', 'audio', 'imu'].forEach((k) => say('input', k === 'emg' ? 'armband' : k, mm.live(mm.t[k], now) ? 'live' : 'missing'));
        } else say('error', 'use: multimodal kinetic|sound|spatial|timbral|gyro 0|1 / arm left|right / gyros PROXIMAL DISTAL / status / off');
    }
    return { mm, frame, cmd, emg: (v) => mm.emg(v, clock()), audio: (r, c) => mm.audio(r, c, clock()), imu: (v) => mm.imu(v, clock()), gyro: (n, v) => mm.gyro(n, v, clock()) };
}
module.exports = { Multimodal, createMultimodal };
