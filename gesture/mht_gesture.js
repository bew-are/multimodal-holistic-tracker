/* MHT GESTURES - recognition of trained gestures by "gesture following".
   Works on the values MHT already produces (anatomical degrees of freedom 0-1, calibrated muscle activation, sound
   descriptors), so a gesture is described in body-relative terms.

   Training: every example of a gesture is recorded as a sequence of frames (30 per second) and becomes a template.
   A gesture called "rest" is the performer's neutral state: it is recognised like the others but reported as
   "no gesture" (index 0). Training it is what keeps a still hand from being taken for a gesture.
   Recognition: every template is a left-to-right chain of states (the example cut into at most 30 segments, each with
   the mean position and the mean velocity of its frames). At every frame a forward pass (hidden Markov model)
   estimates in which template, and where inside it, the performer is; a "nothing known" state competes with them,
   so input far from every example (beyond the tolerance) is not recognised. Speed can vary (stay / next / skip a
   state), a gesture can be abandoned, and a pose (a template that does not move) can be held.
   How far a frame may be from a state is learned from the examples themselves, feature by feature: how much the
   examples of the gesture differ from each other along their best alignment (dynamic time warping) and how much
   each one fluctuates (sensor noise), for positions and velocities.
   Output, every frame: probability of every gesture (0-1), progress inside it (0 = start, 1 = end), speed relative to
   the examples (1 = as trained) and the winner (index 0 = none).
   Principle: the Gesture Follower (Bevilacqua et al., 2010); implemented from scratch. */
(function (root) {
    'use strict';
    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
    const ok = v => v === v;                                 // not NaN

    // ---------------------------------------------------------------- inputs (all mapped to 0-1)
    const db01 = v => clamp((v + 60) / 60, 0, 1);                                 // -60..0 dB
    const hz01 = v => v > 0 ? clamp(Math.log2(v / 100) / Math.log2(80), 0, 1) : 0;  // 100..8000 Hz, logarithmic
    const GROUPS = {
        handL: { label: 'Left hand', keys: ['L.fingers', 'L.pron', 'L.wflex', 'L.index.x', 'L.index.y'] },
        handR: { label: 'Right hand', keys: ['R.fingers', 'R.pron', 'R.wflex', 'R.index.x', 'R.index.y'] },
        arms: { label: 'Arms (body tracking)', keys: ['L.eflex', 'L.sabd', 'L.x', 'L.y', 'R.eflex', 'R.sabd', 'R.x', 'R.y'] },
        body: { label: 'Head and spine', keys: ['head_lat', 'head_flex', 'head_rot', 'spine_lat', 'spine_flex', 'spine_rot'] },
        muscle: { label: 'Muscle (armband / EMG)', keys: ['sensor.Band Total', 'sensor.Band Flex', 'sensor.Band Ext', 'sensor.Band Balance', 'sensor.EMG_Norm'] },
        sound: { label: 'Sound (microphone)', keys: ['audio.db', 'audio.centroid'] }
    };
    const NORM = { 'audio.db': db01, 'audio.centroid': hz01 };
    const DEFAULT_GROUPS = ['handL', 'handR', 'muscle'];
    const HZ = 30, DT = 1 / HZ, STALE_MS = 300, MAX_STATES = 30, MIN_FRAMES = 6;
    const TAU = 0.25;            // a velocity is compared as the displacement it gives in TAU seconds
    const VEL_TC = 0.1;          // smoothing of the velocity (s)
    const SIG_P = 0.02, SIG_V = 0.03, SPEED_TOL = 0.5;   // floors: position, velocity; speed may differ by about +-50 %
    const isRest = n => /^rest$/i.test(n);

    // smoothed velocity of a frame sequence (units per second): the same filter is used live
    const velStep = (v, x, p, dt) => { const k = 1 - Math.exp(-dt / VEL_TC); return v.map((vi, i) => ok(x[i]) && ok(p[i]) ? vi + ((x[i] - p[i]) / dt - vi) * k : ok(x[i]) ? 0 : NaN); };
    function velocities(frames) {
        const out = []; let v = null;
        frames.forEach((x, j) => { v = j ? velStep(v, x, frames[j - 1], DT) : x.map(() => 0); out.push(v); });
        return out;
    }
    // best alignment of two sequences of positions (dynamic time warping), as index pairs
    function dtwPath(a, b) {
        const n = a.length, m = b.length, W = m + 1, D = new Float64Array((n + 1) * W).fill(Infinity), B = new Int8Array((n + 1) * W);
        D[0] = 0;
        for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) {
            let s = 0, c = 0; const p = a[i - 1], q = b[j - 1];
            for (let f = 0; f < p.length; f++) if (ok(p[f]) && ok(q[f])) { s += (p[f] - q[f]) ** 2; c++; }
            const d = c ? Math.sqrt(s / c) : 0, x = D[(i - 1) * W + j - 1], y = D[(i - 1) * W + j], z = D[i * W + j - 1];
            const best = Math.min(x, y, z); D[i * W + j] = best + d; B[i * W + j] = best === x ? 0 : best === y ? 1 : 2;
        }
        const path = []; let i = n, j = m;
        while (i > 0 && j > 0) { path.push([i - 1, j - 1]); const s = B[i * W + j]; if (s === 0) { i--; j--; } else if (s === 1) i--; else j--; }
        return path.reverse();
    }

    function create(opt = {}) {
        const E = {
            groups: (opt.groups || DEFAULT_GROUPS).filter(g => GROUPS[g]),
            tolerance: opt.tolerance || 3,            // mean deviation (in the gestures' own deviations) beyond which nothing is recognised
            gestures: [],                             // { name, examples: [{ keys, frames }] }
            recording: null,                          // { name, frames }
            state: null
        };
        let keys = [], cur = {}, models = [], bg = 1, lastT = null, prevX = null, vel = null;

        function rebuildKeys() { keys = [].concat(...E.groups.map(g => GROUPS[g].keys)); }
        E.input = (obj, t) => {                       // any flat object: { 'R.pron': 0.4, 'audio.db': -20, ... }
            for (const k in obj) { const v = obj[k]; if (typeof v === 'number' && isFinite(v)) cur[k] = { v: NORM[k] ? NORM[k](v) : v, t }; }
        };
        const frameAt = t => keys.map(k => { const c = cur[k]; return c && t - c.t <= STALE_MS ? c.v : NaN; });
        const toKeys = ex => { const ix = keys.map(k => ex.keys.indexOf(k)); return ex.frames.map(f => ix.map(i => i < 0 || f[i] === null ? NaN : f[i])); };

        // ------------------------------------------------ templates
        function template(x, v) {                     // states: mean position and velocity of each segment
            const N = x.length, S = Math.min(N, MAX_STATES), F = keys.length, mu = [], ve = [], seg = [];
            for (let s = 0; s < S; s++) {
                const a = Math.floor(s * N / S), b = Math.max(a + 1, Math.floor((s + 1) * N / S)), m = [], w = [];
                for (let f = 0; f < F; f++) {
                    let sp = 0, sv = 0, n = 0; for (let j = a; j < b; j++) if (ok(x[j][f])) { sp += x[j][f]; sv += v[j][f]; n++; }
                    m.push(n ? sp / n : NaN); w.push(n ? sv / n : NaN);
                }
                mu.push(m); ve.push(w); for (let j = a; j < b; j++) seg.push(s);
            }
            return { mu, vel: ve, seg, dwell: N / S, dur: N / HZ };
        }
        function rebuild() {
            rebuildKeys(); models = [];
            const F = keys.length;
            E.gestures.forEach((g, gi) => {
                const xs = g.examples.map(toKeys).filter(f => f.length >= 2), vs = xs.map(velocities), ts = xs.map((x, i) => template(x, vs[i]));
                // deviations, feature by feature: noise of every example around its own states + differences between examples
                const ap = new Float64Array(F), av = new Float64Array(F), an = new Float64Array(F), vm = new Float64Array(F), vn = new Float64Array(F);
                const acc = (x, v, mu, ve) => { for (let f = 0; f < F; f++) if (ok(x[f]) && ok(mu[f])) { ap[f] += (x[f] - mu[f]) ** 2; av[f] += ((v[f] - ve[f]) * TAU) ** 2; an[f]++; } };
                xs.forEach((x, e) => x.forEach((fr, j) => acc(fr, vs[e][j], ts[e].mu[ts[e].seg[j]], ts[e].vel[ts[e].seg[j]])));
                for (let a = 0; a < xs.length; a++) for (let b = 0; b < xs.length; b++) if (a !== b)
                    for (const [i, j] of dtwPath(xs[a], xs[b])) acc(xs[a][i], vs[a][i], xs[b][j], vs[b][j]);
                ts.forEach(t => t.vel.forEach(w => w.forEach((vv, f) => { if (ok(vv)) { vm[f] += (vv * TAU) ** 2; vn[f]++; } })));
                const sp = [], sv = [];
                for (let f = 0; f < F; f++) {
                    sp.push(Math.max(SIG_P, an[f] ? Math.sqrt(ap[f] / an[f]) : 0.06));
                    sv.push(Math.max(SIG_V, an[f] ? Math.sqrt(av[f] / an[f]) : 0.06, vn[f] ? SPEED_TOL * Math.sqrt(vm[f] / vn[f]) : 0));
                }
                ts.forEach(t => {
                    // a pose: its states stay within the deviations; it can be held. A movement counts once it has left its start
                    const mean = t.mu[0].map((_, f) => { const v = t.mu.map(m => m[f]).filter(ok); return v.length ? v.reduce((x, y) => x + y, 0) / v.length : NaN; });
                    const move = Math.max(0, ...t.mu.map(m => { let s = 0, n = 0; m.forEach((v, f) => { if (ok(v) && ok(mean[f])) { s += ((v - mean[f]) / sp[f]) ** 2; n++; } }); return n ? Math.sqrt(s / n) : 0; }));
                    models.push(Object.assign(t, { gi, sp, sv, pose: move < 2.5, a: new Float64Array(t.mu.length) }));
                });
            });
            // a wide model (examples that differ a lot) must pay for its width, as in a Gaussian likelihood (1/sigma):
            // mean log-width of each model relative to the mean of all models, so the "nothing known" threshold keeps its scale
            if (models.length) {
                const ref = (key, f) => { const v = models.map(m => Math.log(m[key][f])); return v.reduce((a, b) => a + b, 0) / v.length; };
                const rp = keys.map((_, f) => ref('sp', f)), rv = keys.map((_, f) => ref('sv', f));
                for (const m of models) m.lw = keys.map((_, f) => (Math.log(m.sp[f]) - rp[f] + Math.log(m.sv[f]) - rv[f]) / 2);
            }
            reset();
        }
        function reset() { bg = 1; models.forEach(m => m.a.fill(0)); E.state = blank(); lastT = null; prevX = null; vel = null; }
        const blank = () => ({ index: 0, name: '', prob: 0, progress: 0, speed: 0, all: E.gestures.map(g => ({ name: g.name, prob: 0, progress: 0 })) });

        // mean squared deviation of a frame from a state, in the model's own deviations; NaN if nothing to compare
        function d2(x, v, m, i) {
            const mu = m.mu[i], ve = m.vel[i]; let s = 0, n = 0, w = 0;
            for (let f = 0; f < x.length; f++) if (ok(x[f]) && ok(mu[f])) {
                s += ((x[f] - mu[f]) / m.sp[f]) ** 2 + (ok(v[f]) && ok(ve[f]) ? (((v[f] - ve[f]) * TAU) / m.sv[f]) ** 2 : 1); n += 2; w += m.lw[f];
            }
            return n ? s / n + 2 * w / (n / 2) : NaN;      // + the width term: obs = exp(-0.5 d) carries exp(-mean log width)
        }

        // ------------------------------------------------ one frame of recognition
        const P_ENTER = 0.1, P_ABORT = 0.01, P_HOLD = 0.97, START = 0.15;
        function follow(x, v, dtSec) {
            if (!models.length) return;
            const obsBg = Math.exp(-0.5 * E.tolerance * E.tolerance), enter = bg * P_ENTER / models.length;
            let total = 0, back = 0;
            for (const m of models) {
                const a = m.a, S = a.length, nx = Math.min(0.9, 1 / m.dwell), next = 0.8 * nx, skip = 0.2 * nx, self = 1 - next - skip - P_ABORT;
                const out = new Float64Array(S), last = m.pose ? P_HOLD : self;
                for (let i = 0; i < S; i++) {
                    let p = a[i] * (i === S - 1 ? last : self) + (i >= 1 ? a[i - 1] * next : 0) + (i >= 2 ? a[i - 2] * skip : 0);
                    if (i === S - 1 && S >= 2) p += a[i - 1] * skip;          // a skip from the last-but-one lands on the last
                    if (i === 0) p += enter;
                    const d = d2(x, v, m, i);
                    out[i] = p * (ok(d) ? Math.exp(-0.5 * d) : obsBg);
                    total += out[i];
                }
                for (let i = 0; i < S - 1; i++) back += a[i] * P_ABORT;
                back += a[S - 1] * (1 - last);
                m.a = out;
            }
            const b = (bg * (1 - P_ENTER) + back) * obsBg;
            total += b;
            if (!(total > 0)) { reset(); return; }
            for (const m of models) for (let i = 0; i < m.a.length; i++) m.a[i] /= total;
            bg = b / total;

            const st = E.state, prevAll = st.all;
            st.all = E.gestures.map((g, gi) => {
                let p = 0, prog = 0;
                for (const m of models) if (m.gi === gi) {
                    const S = m.a.length;
                    for (let i = 0; i < S; i++) { const u = S > 1 ? i / (S - 1) : 1; if (!m.pose && u < START) continue; p += m.a[i]; prog += m.a[i] * u; }
                }
                return { name: g.name, prob: clamp(p, 0, 1), progress: p > 1e-9 ? clamp(prog / p, 0, 1) : 0 };
            });
            let w = -1; st.all.forEach((g, i) => { if (!isRest(g.name) && g.prob > 0.5 && (w < 0 || g.prob > st.all[w].prob)) w = i; });
            if (w >= 0) {
                const g = st.all[w], prev = prevAll[w] || { progress: 0 };
                const dur = models.filter(m => m.gi === w).reduce((s, m, _, arr) => s + m.dur / arr.length, 0);
                if (st.index === w + 1 && g.progress < 0.98 && dtSec > 0) st.speed += (clamp((g.progress - prev.progress) / dtSec * dur, 0, 4) - st.speed) * 0.15;
                else if (st.index !== w + 1) st.speed = 1;
                st.index = w + 1; st.name = g.name; st.prob = g.prob; st.progress = g.progress;
            } else { st.index = 0; st.name = ''; st.prob = 0; st.progress = 0; st.speed = 0; }
        }

        // ------------------------------------------------ public
        E.tick = (t) => {                             // call at ~30 Hz with a time in ms; returns E.state
            const x = frameAt(t);
            if (E.recording) E.recording.frames.push(x);
            if (!x.some(ok)) { reset(); return E.state; }
            const dt = lastT === null ? DT : clamp((t - lastT) / 1000, 0.001, 0.25); lastT = t;
            vel = prevX && vel ? velStep(vel, x, prevX, dt) : x.map(() => 0); prevX = x;
            follow(x, vel, dt);
            return E.state;
        };
        E.setGroups = g => { E.groups = g.filter(n => GROUPS[n]); rebuild(); };
        E.setTolerance = v => { E.tolerance = clamp(+v || 3, 1, 6); };
        E.add = name => { name = String(name || '').trim(); if (!name || E.gestures.some(g => g.name === name)) return false; E.gestures.push({ name, examples: [] }); rebuild(); return true; };
        E.remove = name => { E.gestures = E.gestures.filter(g => g.name !== name); rebuild(); };
        E.removeLast = name => { const g = E.gestures.find(g => g.name === name); if (g) g.examples.pop(); rebuild(); };
        E.startExample = name => { if (!E.gestures.some(g => g.name === name)) return false; E.recording = { name, frames: [] }; return true; };
        E.stopExample = () => {                       // keeps the example if it is long enough; trims frames with no input
            const r = E.recording; E.recording = null; if (!r) return { ok: false };
            let f = r.frames; while (f.length && !f[0].some(ok)) f = f.slice(1); while (f.length && !f[f.length - 1].some(ok)) f = f.slice(0, -1);
            if (f.length < MIN_FRAMES) return { ok: false, frames: f.length };
            const g = E.gestures.find(g => g.name === r.name); if (!g) return { ok: false };
            g.examples.push({ keys: keys.slice(), frames: f.map(v => v.map(x => ok(x) ? Math.round(x * 1000) / 1000 : null)) });
            rebuild(); return { ok: true, frames: f.length };
        };
        E.toJSON = () => ({ format: 'mht-gestures', version: 1, groups: E.groups, tolerance: E.tolerance, gestures: E.gestures });
        E.fromJSON = j => {
            if (!j || j.format !== 'mht-gestures' || !Array.isArray(j.gestures)) return false;
            E.gestures = j.gestures.filter(g => g && typeof g.name === 'string' && Array.isArray(g.examples))
                .map(g => ({ name: g.name, examples: g.examples.filter(e => e && Array.isArray(e.keys) && Array.isArray(e.frames)) }));
            if (Array.isArray(j.groups)) E.groups = j.groups.filter(g => GROUPS[g]);
            if (j.tolerance) E.setTolerance(j.tolerance);
            rebuild(); return true;
        };
        E.keys = () => keys.slice();
        E.models = () => models.map(m => ({ gesture: E.gestures[m.gi].name, states: m.mu.length, pose: m.pose, dur: +m.dur.toFixed(2) }));
        rebuild();
        return E;
    }
    const api = { create, GROUPS, DEFAULT_GROUPS, HZ, isRest };
    if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.MHTGesture = api;
})(typeof self !== 'undefined' ? self : this);
