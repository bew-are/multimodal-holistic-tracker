/* MHT GESTURE NETWORK - runs in the browser a network trained by tools/train_gesture_net.py (exported JSON).
   Input: the last 2 s of MHT values at 30 frames per second (both hands' degrees of freedom 0-1, "hand seen" flags,
   optionally the armband); output: one probability per class, smoothed over 0.5 s. No library: the layers are
   computed here exactly as in the training script (conv1d 'same' padding + ReLU, mean over time, dense, softmax). */
(function (root) {
    'use strict';
    const STALE_MS = 300, SMOOTH_S = 0.5, EVERY = 3;       // inference every 3 frames (10 per second)

    function forward(model, X) {                          // X: array of T frames, each an array of F features
        let h = X;
        for (const L of model.layers) {
            if (L.type === 'conv1d') {
                const T = h.length, C = h[0].length, k = L.k, s = L.stride, p = k >> 1, To = Math.floor((T + 2 * p - k) / s) + 1, out = [];
                for (let t = 0; t < To; t++) {
                    const o = L.b.slice();
                    for (let j = 0; j < k; j++) {
                        const ti = t * s + j - p; if (ti < 0 || ti >= T) continue;
                        const x = h[ti], base = j * C;
                        for (let c = 0; c < C; c++) { const xv = x[c]; if (!xv) continue; const w = L.w[base + c]; for (let q = 0; q < o.length; q++) o[q] += xv * w[q]; }
                    }
                    for (let q = 0; q < o.length; q++) if (o[q] < 0) o[q] = 0;
                    out.push(o);
                }
                h = out;
            } else if (L.type === 'mean_time') {
                const m = new Array(h[0].length).fill(0); for (const x of h) for (let i = 0; i < m.length; i++) m[i] += x[i] / h.length; h = [m];
            } else if (L.type === 'dense') {
                const x = h[0], o = L.b.slice(); for (let i = 0; i < x.length; i++) for (let q = 0; q < o.length; q++) o[q] += x[i] * L.w[i][q];
                const mx = Math.max(...o), e = o.map(v => Math.exp(v - mx)), sum = e.reduce((a, b) => a + b, 0);
                return e.map(v => v / sum);
            }
        }
        throw new Error('model without a dense layer');
    }

    function load(model) {
        if (!model || model.format !== 'mht-gesture-net' || !Array.isArray(model.layers) || !Array.isArray(model.classes)) throw new Error('not an MHT gesture network');
        const keys = model.features, W = model.window, cur = {}, buf = [];
        let n = 0, lastT = null, probs = model.classes.map(() => 0), ready = false;
        const N = {
            model, classes: model.classes,
            state: { index: 0, name: '', prob: 0, probs },
            input(obj, t) { for (const k in obj) { const v = obj[k]; if (typeof v === 'number' && isFinite(v)) cur[k] = { v, t }; } },
            tick(t) {
                const fresh = k => { const c = cur[k]; return c && t - c.t <= STALE_MS ? c.v : null; };
                const seen = { L: false, R: false };
                for (const k of keys) if (/^[LR]\./.test(k) && !k.endsWith('.present') && fresh(k) !== null) seen[k[0]] = true;
                buf.push(keys.map(k => k.endsWith('.present') ? (seen[k[0]] ? 1 : 0) : /^[LR]\./.test(k) ? (seen[k[0]] ? (fresh(k) ?? 0) : 0) : (fresh(k) ?? 0)));
                if (buf.length > W) buf.shift();
                const dt = lastT === null ? 1 / model.hz : Math.min(0.25, (t - lastT) / 1000); lastT = t;
                if (buf.length < W || !(seen.L || seen.R)) { if (!(seen.L || seen.R)) { probs = probs.map(() => 0); ready = false; } N.state = { index: 0, name: '', prob: 0, probs }; return N.state; }
                if (++n % EVERY === 0 || !ready) {
                    const p = forward(model, buf), k = ready ? 1 - Math.exp(-dt * EVERY / SMOOTH_S) : 1;
                    probs = probs.map((v, i) => v + (p[i] - v) * k); ready = true;
                }
                let w = 0; probs.forEach((v, i) => { if (v > probs[w]) w = i; });
                N.state = { index: w + 1, name: model.classes[w], prob: probs[w], probs };
                return N.state;
            },
            reset() { buf.length = 0; ready = false; probs = probs.map(() => 0); }
        };
        return N;
    }
    const api = { load, forward };
    if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.MHTGestureNet = api;
})(typeof self !== 'undefined' ? self : this);
