// ---------------------------------------------------------------------------
// MHT audio analysis without the browser: loudness, pitch, spectral shape and
// hits, with the formulas of tracker.html (runAudioAnalysis,
// autoCorrelate, calcSpectralShape, HIT_WORKLET) and the analyser of the
// browser (Web Audio: 4096 samples, Blackman window, smoothing 0.8, -100..-30 dB
// on 0..255). Checked by tools/check_audio_formulas.js.
//
// In Max: [v8 mht_audio.js BUFFER]. The signal is written in a 65536-sample
// ring buffer~; every number received is the writing position. Messages:
//   audio 0|1   stop / start      dsp 0|1      sr HZ
// Outlets: 0 "audio_frame loudness pitch centroid spread skewness kurtosis
// rolloff flatness crest rms centroid" (the last two not rounded, about 30 per second), 1 "hit peak rms", 2 state.
// ---------------------------------------------------------------------------
const M = Math, N = 4096, RING = 65536;

function fft(re, im) {                       // in place, length a power of 2
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
        let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b;
        if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; }
    }
    for (let len = 2; len <= n; len <<= 1) {
        const tw = twiddle(len), h = len >> 1, c = tw.c, s = tw.s;
        for (let i = 0; i < n; i += len) for (let k = 0; k < h; k++) {
            const a = i + k, b = a + h, x = re[b] * c[k] - im[b] * s[k], y = re[b] * s[k] + im[b] * c[k];
            re[b] = re[a] - x; im[b] = im[a] - y; re[a] += x; im[a] += y;
        }
    }
}
const TW = {};
function twiddle(len) {
    if (TW[len]) return TW[len];
    const h = len >> 1, c = new Float64Array(h), s = new Float64Array(h);
    for (let k = 0; k < h; k++) { c[k] = M.cos(-2 * M.PI * k / len); s[k] = M.sin(-2 * M.PI * k / len); }
    return (TW[len] = { c, s });
}

const WIN = new Float64Array(N);
for (let i = 0; i < N; i++) WIN[i] = 0.42 - 0.5 * M.cos(2 * M.PI * i / N) + 0.08 * M.cos(4 * M.PI * i / N);

// the browser's AnalyserNode: getByteFrequencyData
class Analyser {
    constructor() { this.smooth = new Float32Array(N / 2); }
    bytes(time) {
        const re = new Float64Array(N), im = new Float64Array(N), out = new Uint8Array(N / 2);
        for (let i = 0; i < N; i++) re[i] = time[i] * WIN[i];
        fft(re, im);
        for (let k = 0; k < N / 2; k++) {
            this.smooth[k] = 0.8 * this.smooth[k] + 0.2 * (M.sqrt(re[k] * re[k] + (k ? im[k] * im[k] : 0)) / N);
            const db = this.smooth[k] > 0 ? 20 * M.log10(this.smooth[k]) : -1000;
            out[k] = M.max(0, M.min(255, M.floor(255 / 70 * (db + 100))));
        }
        return out;
    }
}

// autoCorrelate: same lags and choice, correlation through the FFT (the direct sum is too slow for Max's main thread)
function autoCorrelate(buf, sampleRate) {
    const n = buf.length;
    let e = 0; for (let i = 0; i < n; i++) e += buf[i] * buf[i];
    if (M.sqrt(e / n) < 0.01) return -1;
    const re = new Float64Array(2 * n), im = new Float64Array(2 * n);
    for (let i = 0; i < n; i++) re[i] = buf[i];
    fft(re, im);
    for (let k = 0; k < 2 * n; k++) { re[k] = re[k] * re[k] + im[k] * im[k]; im[k] = 0; }
    fft(re, im);
    let d = 0; while (d < n - 1 && re[d] > re[d + 1]) d++;
    let maxVal = -2 * n, maxPos = -1;         // re is the correlation times 2n (the tracker starts from -1)
    for (let i = d; i < n / 2; i++) if (re[i] > maxVal) { maxVal = re[i]; maxPos = i; }
    return sampleRate / maxPos;
}

function spectralShape(data, sampleRate) {
    const n = data.length, binHz = sampleRate / N;
    let sw = 0, swf = 0, peak = 0, ssq = 0;
    for (let i = 0; i < n; i++) { const m = data[i]; sw += m; swf += m * (i * binHz); if (m > peak) peak = m; ssq += m * m; }
    if (sw === 0) return { centroid: 0, spread: 0, skewness: 0, kurtosis: 0, rolloff: 0, flatness: 0, crest: 0 };
    const centroid = swf / sw;
    let m2 = 0, m3 = 0, m4 = 0;
    for (let i = 0; i < n; i++) { const d = i * binHz - centroid, d2 = d * d; m2 += data[i] * d2; m3 += data[i] * d2 * d; m4 += data[i] * d2 * d2; }
    const variance = m2 / sw, spread = M.sqrt(variance);
    const skewness = (m3 / sw) / M.pow(spread, 3) || 0, kurtosis = (m4 / sw) / M.pow(variance, 2) || 0;
    let en = 0, rolloff = 0;
    for (let i = 0; i < n; i++) { en += data[i]; if (en >= sw * 0.99) { rolloff = i * binHz; break; } }
    let sl = 0, sm = 0, c = 0;
    for (let i = 0; i < n; i++) { const m = data[i] / 255; if (m > 0) { sl += M.log(m); sm += m; c++; } }
    const flatness = c > 0 ? M.exp(sl / c) / (sm / c) : 0;
    const rms = M.sqrt(ssq / n);
    return { centroid, spread, skewness, kurtosis, rolloff, flatness, crest: rms > 0 ? peak / rms : 0 };
}

// the nine values as the tracker displays and sends them (below -45 dB: all 0, loudness included)
function frame(time, bytes, sampleRate) {
    let e = 0; for (let i = 0; i < time.length; i++) e += time[i] * time[i];
    const rms = M.sqrt(e / time.length), db = rms > 0.0001 ? 20 * M.log10(rms) : -80;
    if (!(db > -45)) return [0, 0, 0, 0, 0, 0, 0, 0, 0];
    const p = autoCorrelate(time, sampleRate), s = spectralShape(bytes, sampleRate), r3 = (v) => Number(v.toFixed(3));
    return [Number(db.toFixed(1)), p > 0 ? M.round(p) : 0, r3(s.centroid), r3(s.spread), r3(s.skewness), r3(s.kurtosis), r3(s.rolloff), r3(s.flatness), r3(s.crest)];
}

// not rounded, for the multimodal metrics: rms, and centroid (0 below -45 dB)
function raw(time, bytes, sampleRate) {
    let e = 0; for (let i = 0; i < time.length; i++) e += time[i] * time[i];
    const rms = M.sqrt(e / time.length);
    return [rms, rms > 0.0001 && 20 * M.log10(rms) > -45 ? spectralShape(bytes, sampleRate).centroid : 0];
}

// HIT_WORKLET: one call per 128 samples; returns the hit or null
class Hits {
    constructor(sampleRate) { this.sr = sampleRate; this.slow = 0; this.prev = 0; this.last = -1e9; this.f = 0; }
    block(ch) {
        let e = 0; for (let i = 0; i < ch.length; i++) e += ch[i] * ch[i];
        const rms = M.sqrt(e / ch.length), thr = M.max(0.02, this.slow * 2), rising = rms > this.prev * 1.8;
        let hit = null;
        this.prev = rms;
        if (rms > thr && rising && this.f - this.last > this.sr * 0.025) {
            let k = 0, peak = 0; const a = thr * 1.4;
            while (k < ch.length && M.abs(ch[k]) < a) k++;
            for (let i = 0; i < ch.length; i++) peak = M.max(peak, M.abs(ch[i]));
            this.last = this.f + k;
            hit = { frame: this.f + M.min(k, ch.length - 1), peak, rms };
        }
        this.slow += (rms - this.slow) * (rms > this.slow ? 0.01 : 0.03);
        this.f += ch.length;
        return hit;
    }
}

// samples in -> frames and hits out. One spectrum every 1/60 s of sound (the tracker: one per screen refresh), one frame sent every two.
class Stream {
    constructor(sr, onFrame, onHit) {
        this.sr = sr; this.onFrame = onFrame; this.onHit = onHit;
        this.hop = M.round(sr / 60); this.hist = new Float32Array(N); this.have = 0; this.left = this.hop; this.k = 0;
        this.an = new Analyser(); this.hits = new Hits(sr); this.blk = new Float32Array(128); this.bn = 0;
    }
    push(x) {
        let i = 0;
        while (i < x.length) {
            const m = M.min(this.left, x.length - i);
            this.hist.copyWithin(0, m);
            for (let j = 0; j < m; j++) {
                const v = x[i + j]; this.hist[N - m + j] = v;
                this.blk[this.bn++] = v;
                if (this.bn === 128) { this.bn = 0; const h = this.hits.block(this.blk); if (h) this.onHit(h); }
            }
            i += m; this.left -= m;
            if (this.left === 0) {
                this.left = this.hop;
                const b = this.an.bytes(this.hist);
                if (this.k++ % 2 === 1) this.onFrame(frame(this.hist, b, this.sr).concat(raw(this.hist, b, this.sr)));
            }
        }
    }
}

const IN_MAX = typeof outlet === 'function';
if (IN_MAX) { inlets = 1; outlets = 3; }
else if (typeof module !== 'undefined') module.exports = { Analyser, autoCorrelate, spectralShape, frame, Hits, Stream, N };

// ---- Max side
const S = { on: 0, sr: 0, buf: null, st: null, pos: -1, tLast: 0, zeroFrom: 0, silent: false };
function restart() { S.st = null; S.pos = -1; S.silent = false; S.zeroFrom = Date.now(); }
function audio(v) { S.on = v ? 1 : 0; restart(); outlet(2, S.on ? 'on' : 'off'); }
function dsp(v) { restart(); if (S.on) outlet(2, v ? 'dsp_on' : 'dsp_off'); }
function sr(v) { S.sr = v; restart(); }
function msg_int(v) { step(v); }
function msg_float(v) { step(M.floor(v)); }
function step(p) {
    if (!S.on || !(S.sr > 0)) return;
    const now = Date.now();
    // first reading, or Max was busy for over 0.3 s: start again from here (the ring could have wrapped)
    if (S.pos < 0 || now - S.tLast > 300) { if (S.pos >= 0) { outlet(2, 'restarted'); S.st = null; } S.pos = p; S.tLast = now; return; }
    S.tLast = now;
    const n = (p - S.pos + RING) % RING;
    if (!n) return;
    if (!S.buf) S.buf = new Buffer(jsarguments[1]);
    const a = M.min(n, RING - S.pos);
    let x = [].concat(S.buf.peek(1, S.pos, a));
    if (n > a) x = x.concat(S.buf.peek(1, 0, n - a));
    S.pos = p;
    if (x.some((v) => v !== 0)) { S.zeroFrom = now; if (S.silent) { S.silent = false; outlet(2, 'signal'); } }
    else if (!S.silent && now - S.zeroFrom > 3000) { S.silent = true; outlet(2, 'digital_silence'); }
    if (!S.st) S.st = new Stream(S.sr, (f) => outlet(0, ['audio_frame'].concat(f)), (h) => outlet(1, 'hit', h.peak, h.rms));
    S.st.push(x);
}
