/* MHT instrument - library of algorithms + gesture mapping (no DOM, no audio: also runs in Node for the tests) */
(function (root) {
    // Every parameter can be driven by any gesture. min/max = default musical range (editable), lo/hi = hard limits.
    const ALGORITHMS = [
        { id: 'conv', name: 'CONVOLUTION', params: [          // as cw_fft in the Test patch: the sound opens the samples loaded in SAMPLE
            { id: 'conv.mix', name: 'Dry / wet', unit: '', min: 0, max: 1, lo: 0, hi: 1, curve: 'lin', def: 1, main: 1 },
            { id: 'conv.sens', name: 'Sensitivity', unit: 'x', min: 0.1, max: 10, lo: 0.01, hi: 100, curve: 'exp', def: 0.5 },
            { id: 'conv.release', name: 'Release', unit: 's', min: 0.02, max: 2, lo: 0.005, hi: 5, curve: 'exp', def: 0.55 },
            { id: 'conv.gate', name: 'Hit threshold (also KNUCKLE)', unit: 'dB', min: 6, max: 30, lo: 3, hi: 40, curve: 'lin', def: 0.375 }] },   // dB above the noise floor; between hits: silence
        { id: 'knock', name: 'KNUCKLE HIT', params: [         // a hit with the right hand turned (palm up) opens the samples with a long envelope
            { id: 'knock.gain', name: 'Level', unit: '', min: 0, max: 1, lo: 0, hi: 1, curve: 'lin', def: 0.8, main: 1 },
            { id: 'knock.min', name: 'Envelope, soft hit', unit: 's', min: 1, max: 10, lo: 0.2, hi: 20, curve: 'lin', def: 0.333 },
            { id: 'knock.max', name: 'Envelope, strong hit', unit: 's', min: 1, max: 10, lo: 0.2, hi: 20, curve: 'lin', def: 0.556 }] },
        { id: 'pitch', name: 'PITCH', opt: { id: 'mode', values: [['shift', 'Transpose'], ['ratio', 'Shift from reference'], ['reson', 'Resonator (hits)']] }, params: [
            { id: 'pitch.freq', name: 'Frequency', unit: 'Hz', min: 110, max: 880, lo: 30, hi: 4000, curve: 'exp', def: 0.5, main: 1 },
            { id: 'pitch.mix', name: 'Dry / wet', unit: '', min: 0, max: 1, lo: 0, hi: 1, curve: 'lin', def: 1 },
            { id: 'pitch.ref', name: 'Reference (unpitched sound)', unit: 'Hz', min: 55, max: 880, lo: 30, hi: 2000, curve: 'exp', def: 0.5 }] },
        { id: 'amp', name: 'AMPLITUDE', params: [{ id: 'amp.gain', name: 'Level', unit: 'dB', min: -70, max: 0, lo: -70, hi: 6, curve: 'lin', def: 1, main: 1 }] },
        { id: 'filt', name: 'FILTER', opt: { id: 'ftype', values: [['lowpass', 'Low-pass'], ['highpass', 'High-pass'], ['bandpass', 'Band-pass'], ['notch', 'Notch'], ['peak', 'Peak (bell)'], ['lowshelf', 'Low shelf'], ['highshelf', 'High shelf']] }, params: [
            { id: 'filt.freq', name: 'Pitch (cutoff)', unit: 'Hz', min: 100, max: 8000, lo: 20, hi: 18000, curve: 'exp', def: 0.5, main: 1 },
            { id: 'filt.q', name: 'Q', unit: '', min: 0.7, max: 12, lo: 0.2, hi: 40, curve: 'exp', def: 0.1, main: 1 },
            { id: 'filt.gain', name: 'Gain', unit: 'dB', min: -18, max: 18, lo: -36, hi: 24, curve: 'lin', def: 0.5, main: 1 }] },
        { id: 'fm', name: 'FM', params: [
            { id: 'fm.depth', name: 'Depth', unit: '', min: 0, max: 0.8, lo: 0, hi: 20, curve: 'lin', def: 0.3, main: 1 },
            { id: 'fm.freq', name: 'Modulator', unit: 'Hz', min: 5, max: 300, lo: 0.5, hi: 2000, curve: 'exp', def: 0.6 },
            { id: 'fm.ring', name: 'Ring (destroys)', unit: '', min: 0, max: 1, lo: 0, hi: 1, curve: 'lin', def: 0 },
            { id: 'fm.drive', name: 'Drive (overwhelms)', unit: '', min: 0, max: 1, lo: 0, hi: 1, curve: 'lin', def: 0 },
            { id: 'fm.track', name: 'Follow pitch', unit: '', min: 0, max: 1, lo: 0, hi: 1, curve: 'lin', def: 0 }] },
        { id: 'delay', name: 'DELAY', params: [
            { id: 'delay.time', name: 'Time', unit: 's', min: 0.05, max: 1, lo: 0.01, hi: 3, curve: 'lin', def: 0.3, main: 1 },
            { id: 'delay.fb', name: 'Feedback', unit: '', min: 0, max: 0.8, lo: 0, hi: 0.95, curve: 'lin', def: 0.4 },
            { id: 'delay.mix', name: 'Dry / wet', unit: '', min: 0, max: 0.8, lo: 0, hi: 1, curve: 'lin', def: 0.5 }] },
        { id: 'rev', name: 'REVERB', params: [
            { id: 'rev.mix', name: 'Amount', unit: '', min: 0, max: 0.9, lo: 0, hi: 1, curve: 'lin', def: 0.4, main: 1 },
            { id: 'rev.decay', name: 'Decay', unit: 's', min: 0.5, max: 8, lo: 0.2, hi: 20, curve: 'exp', def: 0.5 }] },
        { id: 'gran', name: 'GRANULATION', params: [
            { id: 'gran.mix', name: 'Amount', unit: '', min: 0, max: 1, lo: 0, hi: 1, curve: 'lin', def: 0.7, main: 1 },
            { id: 'gran.size', name: 'Grain size', unit: 'ms', min: 20, max: 250, lo: 5, hi: 500, curve: 'exp', def: 0.5 },
            { id: 'gran.dens', name: 'Density', unit: '/s', min: 4, max: 80, lo: 1, hi: 120, curve: 'exp', def: 0.6 },
            { id: 'gran.pos', name: 'Time spread', unit: 's', min: 0, max: 1, lo: 0, hi: 3, curve: 'lin', def: 0.3 },
            { id: 'gran.pitch', name: 'Pitch spread', unit: 'st', min: 0, max: 12, lo: 0, hi: 24, curve: 'lin', def: 0 },
            { id: 'gran.feed', name: 'Samples in the grains', unit: '', min: 0, max: 1, lo: 0, hi: 1, curve: 'lin', def: 0 },
            { id: 'gran.taps', name: 'Delay lines (0 = free)', unit: '', min: 0, max: 16, lo: 0, hi: 16, curve: 'lin', def: 0 },
            { id: 'gran.dry', name: 'Direct sound kept', unit: '', min: 0, max: 1, lo: 0, hi: 1, curve: 'lin', def: 0 }] }
    ];
    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

    // position 0..1 -> value in the unit of the parameter
    function toValue(x, min, max, curve) {
        x = clamp(x, 0, 1);
        if (curve === 'exp' && min > 0 && max > 0) return min * Math.pow(max / min, x);
        if (curve === 'log') return min + (max - min) * Math.log10(1 + 9 * x);     // fast at the start, then slower
        return min + (max - min) * x;
    }
    // raw gesture -> 0..1 with its own measured range
    function normalise(raw, inMin, inMax, invert) {
        const d = inMax - inMin;
        let x = Math.abs(d) < 1e-9 ? 0 : clamp((raw - inMin) / d, 0, 1);
        return invert ? 1 - x : x;
    }
    // exponential smoothing that does not depend on the frame rate
    function smooth(prev, x, dtMs, tauMs) { return tauMs <= 0 || prev === null ? x : prev + (x - prev) * (1 - Math.exp(-dtMs / tauMs)); }

    // ---------------------------------------------------------------- gestures: movement computed from the landmarks
    // Subject frame: x = image right, y = up, z = towards the camera (MediaPipe z is negative towards the camera).
    const V = (l, asp) => [l.x * asp, -l.y, -(l.z || 0) * asp];
    const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const len = a => Math.hypot(a[0], a[1], a[2]), unit = a => { const n = len(a) || 1; return [a[0] / n, a[1] / n, a[2] / n]; };
    const rej = (a, u) => { const d = dot(a, u); return [a[0] - d * u[0], a[1] - d * u[1], a[2] - d * u[2]]; };
    const ang = (a, b) => Math.acos(clamp(dot(unit(a), unit(b)), -1, 1)) * 180 / Math.PI;
    const deg = (y, x) => Math.atan2(y, x) * 180 / Math.PI;
    const to01 = (d, a, b) => clamp((d - a) / (b - a), 0, 1);
    const inside = (...l) => l.every(p => p && p.x > 0.01 && p.x < 0.99 && p.y > 0.01 && p.y < 0.99);

    function handFeatures(lm, side, asp, pose) {          // side 'L' / 'R' ; 0..1
        const o = {}, P = lm.map(l => V(l, asp)), k = side + '.';
        const F = [['thumb', 1, 2, 3, 4], ['index', 5, 6, 7, 8], ['middle', 9, 10, 11, 12], ['ring', 13, 14, 15, 16], ['little', 17, 18, 19, 20]];
        for (const [n, a, b, c, d] of F) {                // sum of the joint angles: 0 = straight, 1 = fully bent
            const bend = ang(sub(P[b], P[a]), sub(P[c], P[b])) + ang(sub(P[c], P[b]), sub(P[d], P[c])) + (n === 'thumb' ? 0 : ang(sub(P[a], P[0]), sub(P[b], P[a])));
            o[k + n + ' flexion'] = to01(bend, n === 'thumb' ? 10 : 20, n === 'thumb' ? 90 : 220);
        }
        o[k + 'fingers abduction'] = to01(ang(sub(P[6], P[5]), sub(P[18], P[17])), 5, 50);
        o[k + 'thumb abduction'] = to01(ang(sub(P[2], P[1]), sub(P[5], P[0])), 10, 60);
        const e = pose && pose[side === 'L' ? 13 : 14];
        if (inside(e, lm[0])) {                           // forearm and palm in the image plane + z of each model's own scale: 2D is the reliable part
            const f = [(lm[0].x - e.x) * asp, -(lm[0].y - e.y), 0], h = sub(P[9], P[0]), n = unit(side === 'R' ? cross(sub(P[17], P[0]), sub(P[5], P[0])) : cross(sub(P[5], P[0]), sub(P[17], P[0])));
            const fu = unit(f), lat = unit(rej(sub(P[5], P[17]), n));
            o[k + 'wrist flexion'] = to01(90 - ang(fu, n), -70, 70) ; o[k + 'wrist adduction'] = to01(90 - ang(fu, lat), -40, 40);
            void h;
        }
        return o;
    }
    function poseFeatures(lm, asp) {                      // 0..1, only the joints whose landmarks are inside the picture
        const o = {}, P = lm.map(l => V(l, asp)); if (!inside(lm[11], lm[12])) return o;
        const trunk = inside(lm[23], lm[24]);
        const left = unit(sub(P[11], P[12])), mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
        const up = unit(rej(trunk ? sub(mid(P[11], P[12]), mid(P[23], P[24])) : [0, 1, 0], left)), fwd = cross(left, up);
        for (const [s, sh, el, wr, hp, kn, an, ft, sg] of [['L', 11, 13, 15, 23, 25, 27, 31, 1], ['R', 12, 14, 16, 24, 26, 28, 32, -1]]) {
            const k = s + '.', out = [left[0] * sg, left[1] * sg, left[2] * sg];
            if (inside(lm[sh], lm[el])) {
                const u = unit(sub(P[el], P[sh])), dn = -dot(u, up), hor = Math.hypot(dot(u, out), dn);
                if (hor > 0.3) o[k + 'shoulder abduction'] = to01(deg(dot(u, out), dn), 0, 120);
                if (Math.hypot(dot(u, fwd), dn) > 0.3) o[k + 'shoulder flexion'] = to01(deg(dot(u, fwd), dn), -40, 130);
                if (inside(lm[wr])) {
                    const f = sub(P[wr], P[el]), bend = ang(u, f); o[k + 'elbow flexion'] = to01(bend, 5, 140);
                    if (bend > 30 && bend < 150) { const r = unit(rej(f, u)), ref = rej(fwd, u); if (len(ref) > 0.3) o[k + 'shoulder rotation'] = to01(ang(r, unit(rej(out, u).map(v => -v))), 20, 160); }
                }
            }
            // under a table the model invents the legs: offered only if the knee is really seen (0.8: 0-0.5 % false on the seated S02-S04)
            const seen = i => lm[i].visibility === undefined || lm[i].visibility > 0.8;
            if (trunk && inside(lm[kn]) && seen(kn)) {
                const u = unit(sub(P[kn], P[hp])), dn = -dot(u, up);
                o[k + 'hip flexion'] = to01(deg(dot(u, fwd), dn), -20, 110); o[k + 'hip abduction'] = to01(deg(dot(u, out), Math.max(0.2, Math.hypot(dn, dot(u, fwd)))), -10, 50);
                if (inside(lm[an])) {
                    const f = sub(P[an], P[kn]), bend = ang(u, f); o[k + 'knee flexion'] = to01(bend, 5, 130);
                    if (bend > 30) o[k + 'hip rotation'] = to01(ang(unit(rej(f, u)), unit(rej(out, u))), 40, 140);
                    if (inside(lm[ft])) o[k + 'ankle flexion'] = to01(ang(f, sub(P[ft], P[an])), 20, 110);
                }
            }
        }
        return o;
    }
    // ---------------------------------------------------------------- hand position inside the area set with PIN
    // Screen coordinates: h 0 = left edge, 1 = right edge of the (mirrored) picture; v 0 = bottom, 1 = top.
    const FULL = { hMin: 0, hMax: 1, vMin: 0, vMax: 1 };
    const inArea = (h, v, A) => ({ h: normalise(h, A.hMin, A.hMax, false), v: normalise(v, A.vMin, A.vMax, false) });

    // ---------------------------------------------------------------- velocities
    // Hands: fingertip speed in hand sizes per second (so it does not depend on the size of the hand nor on the
    // distance from the camera); 15 hands/s = 1. Joints: share of their own range per second; 3 per second = 1.
    const HAND_V = 15, JOINT_V = 3;
    function velocity() {
        const st = {};
        const f = (id, t, p, size) => {
            const o = {}, q = st[id], dt = q ? (t - q.t) / 1000 : 0;
            if (q && dt > 0 && dt < 0.25 && size > 0) {
                const a = 1 - Math.exp(-dt / 0.06), vx = (p.x - q.x) / size / dt, vy = (p.y - q.y) / size / dt;
                q.vx += (vx - q.vx) * a; q.vy += (vy - q.vy) * a; q.x = p.x; q.y = p.y; q.t = t;
            } else st[id] = { x: p.x, y: p.y, t, vx: 0, vy: 0 };
            const n = st[id]; o[`vel.${id} hand`] = clamp(Math.hypot(n.vx, n.vy) / HAND_V, 0, 1); o[`vel.${id} hand horizontal`] = clamp(Math.abs(n.vx) / HAND_V, 0, 1); o[`vel.${id} hand vertical`] = clamp(Math.abs(n.vy) / HAND_V, 0, 1);
            return o;
        };
        f.joint = (k, t, v) => {
            const q = st['j' + k], dt = q ? (t - q.t) / 1000 : 0;
            if (q && dt > 0 && dt < 0.25) { q.s += (Math.abs(v - q.v) / dt - q.s) * (1 - Math.exp(-dt / 0.08)); q.v = v; q.t = t; } else st['j' + k] = { v, t, s: 0 };
            return clamp(st['j' + k].s / JOINT_V, 0, 1);
        };
        return f;
    }
    const VEL_OF = /^[LR]\.(pron|fingers|elbow flexion|shoulder abduction|shoulder flexion|wrist flexion|knee flexion|hip flexion)$|^(head|spine)_(lat|flex|rot)$/;

    // ---------------------------------------------------------------- face: blendshapes of the face model (0..1)
    const FACE = { 'jawOpen': 'mouth open', 'mouthPucker': 'lips pucker', 'browInnerUp': 'eyebrows up' };
    const PAIRS = { 'mouthSmile': 'smile', 'mouthFrown': 'frown', 'browDown': 'eyebrows down', 'cheekSquint': 'cheeks up', 'mouthStretch': 'mouth stretch' };
    function faceFeatures(cats) {
        const m = {}, o = {}; for (const c of cats || []) m[c.categoryName] = c.score;
        for (const k in FACE) if (k in m) o['face.' + FACE[k]] = m[k];
        for (const k in PAIRS) if (k + 'Left' in m) o['face.' + PAIRS[k]] = (m[k + 'Left'] + m[k + 'Right']) / 2;
        for (const s of ['Left', 'Right']) if ('eyeBlink' + s in m) o['face.eye closed ' + s.toLowerCase()] = m['eyeBlink' + s];
        if ('jawLeft' in m) o['face.jaw side'] = clamp(0.5 + (m.jawRight - m.jawLeft) / 2, 0, 1);
        return o;
    }

    // which parameters are offered, and under which heading ('' = not offered)
    const GROUPS = ['CINEMATIC · BODY', 'CINEMATIC · HAND', 'CINEMATIC · FACE', 'CINEMATIC · VELOCITY', 'CINEMATIC · IMU', 'SOUND', 'PHYSIOLOGICAL', 'GESTURES'];
    function groupOf(k) {
        if (/^gesture\./.test(k)) return 'GESTURES';       // trained gestures (gesture/mht_gesture.js): probability, progress, speed
        if (/^sensor\./.test(k)) {
            if (/^sensor\.Band_/.test(k)) return k === 'sensor.Band_Onset' ? 'PHYSIOLOGICAL' : '';
            return /Band|EMG|Myo|FMG|Heart|HR$|SpO2|Pulse/i.test(k) ? 'PHYSIOLOGICAL' : 'CINEMATIC · IMU';
        }
        if (/^audio\./.test(k)) return 'SOUND';
        if (/^vel\./.test(k)) return 'CINEMATIC · VELOCITY';
        if (/^face\./.test(k)) return 'CINEMATIC · FACE';
        if (/^(head|spine)_(lat|flex|rot)$|^[LR]\.(shoulder|elbow|hip|knee|ankle) /.test(k)) return 'CINEMATIC · BODY';
        if (/^[LR]\.(fingers|pron|pinch)$|^[LR]\.\w+ /.test(k)) return 'CINEMATIC · HAND';
        return '';
    }
    const NICE = { 'horizontal position': 'position · horizontal (PIN)', 'vertical position': 'position · vertical (PIN)', 'fingers': 'fingers extension', 'pron': 'forearm pronation', 'pinch': 'pinch', 'head_lat': 'head lateral bend', 'head_flex': 'head flexion', 'head_rot': 'head rotation', 'spine_lat': 'spine lateral bend', 'spine_flex': 'spine flexion', 'spine_rot': 'spine rotation',
        'db': 'level (dB)', 'rms': 'level (RMS)', 'centroid': 'spectral centroid' };
    const labelOf = k => { if (/^gesture\./.test(k)) return k.slice(8).replace(/_/g, ' ').replace(/^speed$/, 'speed (1 = as trained)'); const n = k.replace(/^(sensor|audio|face|[LR])\./, '').replace(/^vel\./, 'speed · ').replace(/^(speed · )([LR])\./, '$1$2 '); return NICE[n] || n.replace(/(head|spine)_(lat|flex|rot)/, m => NICE[m]).replace(/(speed · [LR] )(pron|fingers)$/, (m, a, b) => a + NICE[b]).replace(/_/g, ' '); };
    // order inside a list: left hand, right hand, then the rest; for each hand the position comes first
    const rank = k => (/^L\./.test(k) ? 0 : /^R\./.test(k) ? 2 : 4) + (/^[LR]\.(horizontal|vertical) position$/.test(k) ? 0 : 1);
    const order = (a, b) => rank(a) - rank(b) || labelOf(a).localeCompare(labelOf(b), 'en', { numeric: true });
    // gestures with a known scale; all the others learn their range from what arrives
    function knownRange(k) {
        if (k === 'gesture.speed') return [0, 2]; if (/^gesture\./.test(k)) return [0, 1];
        if (/^([LR]|vel|face)\.|^(head|spine)_|^sensor\.Band (Total|Focus|Flex|Ext|Balance|CoContraction|\d+)$/.test(k)) return [0, 1];
        if (k === 'audio.db') return [-60, 0]; if (k === 'audio.pitch') return [80, 1000]; if (k === 'sensor.Band Angle') return [0, 360];
        return null;
    }
    const api = { ALGORITHMS, clamp, toValue, normalise, smooth, handFeatures, poseFeatures, faceFeatures, velocity, VEL_OF, inArea, FULL, GROUPS, groupOf, labelOf, order, knownRange };
    if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.MHTMap = api;
})(typeof self !== 'undefined' ? self : this);
