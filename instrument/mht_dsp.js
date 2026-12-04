/* MHT output - audio engine (AudioWorklet). Stereo in, stereo out. The order of the effects is free (Engine.order).
   sources (input = microphone and/or samples, plus the generated wave) -> input gain -> effects in the chosen order -> master -> limiter
   Second input: the samples the CONVOLUTION works with.
   Also loadable in Node (tests): exports Engine. */
class Line {                                   // circular buffer with linear interpolation
    constructor(n) { this.n = n | 0; this.b = new Float32Array(this.n); this.w = 0; }
    push(x) { this.b[this.w] = x; if (++this.w >= this.n) this.w = 0; }
    read(d) {                                  // d >= 1 samples behind the next write position
        let p = this.w - d; while (p < 0) p += this.n;
        const i = Math.floor(p), f = p - i, j = i + 1 >= this.n ? 0 : i + 1;
        return this.b[i % this.n] * (1 - f) + this.b[j] * f;
    }
}

class Pitch {
    constructor(sr, lead) {
        this.lead = lead || null; this.sr = sr; this.line = new Line(sr * 0.5); this.ph = 0; this.win = 0.04 * sr; this.w1 = this.w2 = this.win; this.f0 = 0;
        this.dec = new Float32Array(1024); this.dn = 0; this.dprev = 0; this.odd = false;
        this.ks = new Line(sr / 20); this.kl = 0; this.ratio = 1;
    }
    detect() {                                 // YIN on the signal at half the sample rate
        const x = this.dec, W = 512, sr = this.sr / 2, lo = Math.floor(sr / 1200), hi = Math.min(511, Math.floor(sr / 60));
        let e = 0; for (let i = 0; i < 1024; i++) e += x[i] * x[i];
        if (Math.sqrt(e / 1024) < 0.004) return 0;
        let run = 0; const d = this._d || (this._d = new Float32Array(512));
        for (let t = 1; t <= hi; t++) {
            let s = 0; for (let i = 0; i < W; i++) { const q = x[i] - x[i + t]; s += q * q; }
            run += s; d[t] = run > 0 ? s * t / run : 1;
        }
        for (let t = lo; t < hi; t++) if (d[t] < 0.15) {
            while (t + 1 < hi && d[t + 1] < d[t]) t++;
            const a = d[t - 1], b = d[t], c = d[t + 1], q = a - 2 * b + c;
            return sr / (t + (q ? 0.5 * (a - c) / q : 0));
        }
        return 0;
    }
    run(x, p) {
        const M = this.lead;
        if (!M && this.odd) { this.dec[this.dn++] = 0.5 * (x + this.dprev); if (this.dn === 1024) { const f = this.detect(); if (f) this.f0 = f; else this.f0 = 0; this.dec.copyWithin(0, 512); this.dn = 512; } }
        this.odd = !this.odd; this.dprev = x;
        this.line.push(x);
        if (p.mode === 'reson') {              // string/comb resonator tuned to the target, excited by the input
            const d = Math.max(2, this.sr / p.freq - 0.5), fb = Math.pow(0.001, 1 / (p.freq * 1.2));
            const y = this.ks.read(d), lp = 0.5 * (y + this.kl); this.kl = y;
            const o = x * 0.5 + lp * Math.min(fb, 0.9995); this.ks.push(o); return o;
        }
        if (M) { this.ph = M.ph; this.win = M.win; this.w1 = M.w1; this.w2 = M.w2; }
        else {
        const f0 = p.mode === 'ratio' ? 0 : this.f0;      // 'ratio': always from the Reference (unpitched sounds, as pitchshift~)
        const tgt = Math.max(0.25, Math.min(4, p.freq / (f0 || p.ref)));
        this.ratio += (tgt - this.ratio) * 0.002;
        // window = whole number of periods (x2), so that the two taps stay in phase on pitched sounds
        // the window follows the periods of the sound when it has a pitch
        if (this.f0) { const T = this.sr / this.f0; this.win = 2 * T * Math.max(1, Math.round(0.02 * this.sr / T)); } else this.win = 0.04 * this.sr;
        const was = this.ph;
        this.ph += (1 - this.ratio) / this.win;
        if (this.ph >= 1 || this.ph < 0) this.ph -= Math.floor(this.ph);
        // each tap takes a new window only while it is silent (it used to jump while the other tap was at full level: clicks)
        if (Math.abs(this.ph - was) > 0.5) this.w1 = this.win;
        if ((was < 0.5) !== (this.ph < 0.5) && Math.abs(this.ph - was) < 0.5) this.w2 = this.win;
        }
        const q = this.ph >= 0.5 ? this.ph - 0.5 : this.ph + 0.5;
        const g = Math.sin(Math.PI * this.ph); const g2 = g * g;
        return this.line.read(2 + this.ph * this.w1) * g2 + this.line.read(2 + q * this.w2) * (1 - g2);
    }
}

class FM {                                     // vibrato to audio-rate FM: modulated delay line; Ring: the result times an FM oscillator (as p fm in Max)
    constructor(sr) { this.sr = sr; this.line = new Line(sr * 0.2); this.ph = 0; this.a = 0; this.pc = 0; this.car = 0; }
    run(x, p, lead) {
        this.line.push(x);
        if (lead) { this.ph = lead.ph; this.a = lead.a; this.car = lead.car; }
        else {
            this.ph += p.freq / this.sr; if (this.ph >= 1) this.ph -= 1;
            // depth = peak frequency deviation / frequency; swing of the delay that produces it, limited to 40 ms
            const t = Math.min(0.04 * this.sr, p.depth * this.sr / (2 * Math.PI * p.freq));
            this.a += (t - this.a) * 0.001;
            // carrier at 2.41 x the modulator, frequency-modulated with the same depth: inharmonic, it destroys the spectrum of the input
            this.pc += p.freq * (2.41 + p.depth * Math.sin(2 * Math.PI * this.ph)) / this.sr; this.pc -= Math.floor(this.pc);
            this.car = Math.sin(2 * Math.PI * this.pc);
        }
        const y = this.line.read(1 + this.a * (1 + Math.sin(2 * Math.PI * this.ph)));
        const z = y + (y * this.car * 1.4 - y) * p.ring;
        // Drive: up to x9 (+19 dB) into a soft saturation, so that the whole chain before it becomes an overwhelming wall
        return p.drive > 0 ? z + (Math.tanh(z * (1 + 8 * p.drive)) - z) * p.drive : z;
    }
}

class Gran {
    constructor(sr) {
        this.sr = sr; this.line = new Line(sr * 6); this.g = []; for (let i = 0; i < 64; i++) this.g.push({ on: false }); this.next = 0; this.L = 0; this.R = 0;
        // Delay lines: fixed, irregular delays (fractions of the Time spread), each with its own place in the stereo field
        this.tap = []; for (let k = 0; k < 16; k++) this.tap.push({ j: Math.random(), a: Math.random() * Math.PI / 2 });
    }
    run(x, p) {
        this.line.push(x); this.L = this.R = 0;
        if (--this.next <= 0) {
            this.next = this.sr / p.dens * (0.5 + Math.random());
            const s = this.g.find(a => !a.on);
            if (s) {
                s.len = Math.max(32, p.size * 0.001 * this.sr); s.i = 0; s.on = true;
                s.rate = Math.pow(2, (Math.random() * 2 - 1) * p.pitch / 12);
                // with Delay lines the grain is an echo at one of a few fixed delays, so the hit comes back split at several times; without, anywhere in the Time spread
                // line k of n sits around (k + 0.5) / n of the Time spread, moved by up to +-30% of the gap: spread out, but irregular
                const n = Math.min(16, Math.round(p.taps || 0)), k = n > 0 ? Math.floor(Math.random() * n) : -1, T = k >= 0 ? this.tap[k] : null;
                s.d = 2 + (T ? (k + 0.5 + 0.6 * (T.j - 0.5)) / n : Math.random()) * p.pos * this.sr + Math.max(0, (s.rate - 1) * s.len);
                const a = T ? T.a : Math.random() * Math.PI / 2; s.l = Math.cos(a); s.r = Math.sin(a);
            }
        }
        for (const s of this.g) if (s.on) {
            const w = Math.sin(Math.PI * s.i / s.len), v = this.line.read(Math.min(s.d, this.line.n - 2)) * w * w;
            this.L += v * s.l; this.R += v * s.r;
            s.d += 1 - s.rate; if (++s.i >= s.len) s.on = false;
        }
        const k = 1.4 / Math.sqrt(Math.max(1, p.dens * p.size * 0.001 * 0.5));
        this.L *= k; this.R *= k;
    }
}

class Delay {
    constructor(sr) { this.sr = sr; this.l = new Line(sr * 3.1); this.r = new Line(sr * 3.1); this.t = 0; this.L = this.R = 0; }
    run(a, b, p) {
        const tgt = Math.max(1, p.time * this.sr); this.t = this.t ? this.t + (tgt - this.t) * 0.0003 : tgt;
        const x = this.l.read(this.t), y = this.r.read(this.t);
        this.l.push(a + x * p.fb); this.r.push(b + y * p.fb); this.L = x; this.R = y;
    }
}

class Reverb {                                 // 8-line feedback delay network
    constructor(sr) {
        this.sr = sr; this.len = [1187, 1423, 1601, 1867, 2053, 2251, 2399, 2647].map(v => Math.round(v * sr / 48000));
        this.ln = this.len.map(n => new Line(n + 4)); this.lp = new Float32Array(8); this.o = new Float32Array(8); this.gn = new Float32Array(8); this.last = 0; this.L = this.R = 0;
    }
    run(a, b, p) {
        if (p.decay !== this.last) { this.last = p.decay; for (let i = 0; i < 8; i++) this.gn[i] = Math.pow(10, -3 * this.len[i] / (p.decay * this.sr)); }
        let s = 0;
        for (let i = 0; i < 8; i++) { const v = this.ln[i].read(this.len[i]); this.lp[i] += (v - this.lp[i]) * 0.75; this.o[i] = this.lp[i] * this.gn[i]; s += this.o[i]; }
        s *= 0.25; this.L = this.R = 0;
        for (let i = 0; i < 8; i++) { this.ln[i].push((i & 1 ? b : a) * 0.5 + this.o[i] - s); if (i & 1) this.R += (i & 2 ? -1 : 1) * this.o[i]; else this.L += (i & 2 ? -1 : 1) * this.o[i]; }
        this.L *= 0.7; this.R *= 0.7;
    }
}

class Filter {                                 // state-variable filter (stable while it is modulated)
    constructor(sr) { this.sr = sr; this.a = this.b = 0; this.type = ''; this.out = 1; this.m0 = 1; this.m1 = this.m2 = this.a1 = this.a2 = this.a3 = 0; }
    set(type, f, q, db) {
        f = Math.max(20, Math.min(this.sr * 0.45, f)); q = Math.max(0.2, q);
        const A = Math.pow(10, db / 40); let g = Math.tan(Math.PI * f / this.sr), k = 1 / q; this.out = 1;
        if (type === 'peak') k = 1 / (q * A); else if (type === 'lowshelf') g /= Math.sqrt(A); else if (type === 'highshelf') g *= Math.sqrt(A); else this.out = A * A;
        this.a1 = 1 / (1 + g * (g + k)); this.a2 = g * this.a1; this.a3 = g * this.a2;
        const M = { lowpass: [0, 0, 1], highpass: [1, -k, -1], bandpass: [0, k, 0], notch: [1, -k, 0], peak: [1, k * (A * A - 1), 0], lowshelf: [1, k * (A - 1), A * A - 1], highshelf: [A * A, k * (1 - A) * A, 1 - A * A] }[type] || [1, 0, 0];
        this.m0 = M[0]; this.m1 = M[1]; this.m2 = M[2];
    }
    run(x) {
        const v3 = x - this.b, v1 = this.a1 * this.a + this.a2 * v3, v2 = this.b + this.a2 * this.a + this.a3 * v3;
        this.a = 2 * v1 - this.a; this.b = 2 * v2 - this.b;
        return (this.m0 * x + this.m1 * v1 + this.m2 * v2) * this.out;
    }
}

function fft(re, im, inv) {                     // in place, radix 2
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let len = 2; len <= n; len <<= 1) {
        const a = (inv ? 2 : -2) * Math.PI / len, wr = Math.cos(a), wi = Math.sin(a), h = len >> 1;
        for (let i = 0; i < n; i += len) { let cr = 1, ci = 0;
            for (let k = 0; k < h; k++) { const p = i + k, q = p + h, xr = re[q] * cr - im[q] * ci, xi = re[q] * ci + im[q] * cr;
                re[q] = re[p] - xr; im[q] = im[p] - xi; re[p] += xr; im[p] += xi; const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t; } }
    }
}
class Conv {                                    // as cw_fft in Max: spectrum of the samples x amplitude spectrum of the signal, clipped at 0.9
    constructor(sr) {
        const N = this.N = 512; this.H = 128; this.sr = sr;
        this.w = new Float32Array(N).map((_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N));
        this.x = new Float32Array(N); this.kl = new Float32Array(N); this.kr = new Float32Array(N);
        this.oL = new Float32Array(N); this.oR = new Float32Array(N); this.n = 0;
        this.re = new Float64Array(N); this.im = new Float64Array(N); this.mr = new Float64Array(N); this.mi = new Float64Array(N);
        this.env = new Float32Array(N / 2 + 1); this.L = 0; this.R = 0; this.op = false;
    }
    run(x, kl, kr, p) {                          // x: the signal (its amplitude opens the samples, only while a hit is sounding: p.open); kl, kr: the samples
        const N = this.N, H = this.H, i = N - H + this.n; if (p.open) this.op = true;
        this.x[i] = x; this.kl[i] = kl; this.kr[i] = kr;
        this.L = this.oL[this.n]; this.R = this.oR[this.n];
        if (++this.n < H) return;
        this.n = 0; const w = this.w, re = this.re, im = this.im, mr = this.mr, mi = this.mi, env = this.env;
        for (let j = 0; j < N; j++) { re[j] = this.x[j] * w[j]; im[j] = 0; mr[j] = this.kl[j] * w[j]; mi[j] = this.kr[j] * w[j]; }
        fft(re, im, false); fft(mr, mi, false);
        // amplitude of the signal, as fftin~ gives it (not normalised), x sensitivity, held for the release time, clipped at 0.9
        const rel = Math.exp(-H / (Math.max(0.005, p.release) * this.sr));
        for (let k = 0; k <= N / 2; k++) {
            const m = this.op ? Math.min(0.9, Math.hypot(re[k], im[k]) * p.sens) : 0; env[k] = m > env[k] ? m : env[k] * rel;
            const g = env[k] * 2 / 3 / N * 2;     // overlap of 4 Hann windows = 1.5; inverse FFT = N
            mr[k] *= g; mi[k] *= g; if (k && k < N / 2) { mr[N - k] *= g; mi[N - k] *= g; }
        }
        this.op = false;
        fft(mr, mi, true);                       // left and right of the samples travel together as real and imaginary part
        this.oL.copyWithin(0, H); this.oR.copyWithin(0, H); this.oL.fill(0, N - H); this.oR.fill(0, N - H);
        for (let j = 0; j < N; j++) { this.oL[j] += mr[j] * w[j] * 0.5; this.oR[j] += mi[j] * w[j] * 0.5; }
        this.x.copyWithin(0, H); this.kl.copyWithin(0, H); this.kr.copyWithin(0, H);
    }
}

class Det {                                     // the hits on the table. Input chain of the Test patch: highpass 62 Hz, wide notch -22 dB at 1357 Hz
    constructor(sr) {
        this.sr = sr; this.hp = new Filter(sr); this.nt = new Filter(sr); this.hp.set('highpass', 62, 0.84, 0); this.nt.set('peak', 1357, 0.5, -22);
        this.y = 0; this.fast = 0; this.slow = 0; this.floor = 0.05; this.open = false; this.onset = false; this.hold = 0; this.peak = 0; this.thr = 1; this.since = 1e9; this.win = 0.3 * sr | 0;
        this.fa = Math.exp(-1 / (0.001 * sr)); this.fr = Math.exp(-1 / (0.015 * sr)); this.sa = Math.exp(-1 / (0.05 * sr)); this.sr2 = Math.exp(-1 / (0.3 * sr));
        this.up = Math.pow(10, 3 / 20 / sr); this.fall = 1 - Math.exp(-1 / (0.2 * sr));      // the noise floor starts high, rises 3 dB/s at most, comes down in 0.2 s
    }
    run(x, gate) {                              // gate: dB above the noise floor that count as a hit
        const y = this.y = this.nt.run(this.hp.run(x)), r = Math.abs(y);
        this.fast = r + (this.fast - r) * (r > this.fast ? this.fa : this.fr);
        this.slow = r + (this.slow - r) * (r > this.slow ? this.sa : this.sr2);
        if (this.slow < this.floor) this.floor += (this.slow - this.floor) * this.fall; else this.floor = Math.min(0.5, this.floor * this.up);
        const thr = Math.max(1e-4, this.floor * Math.pow(10, gate / 20));
        this.onset = false; if (this.hold > 0) this.hold--; this.since++;
        if (this.fast > this.peak) this.peak = this.fast;
        if (!this.hold && this.fast > thr && this.fast > 2.5 * this.slow) { this.onset = true; this.hold = 0.1 * this.sr | 0; this.peak = this.fast; this.thr = thr; this.since = 0; }
        // open only on a hit (a sudden jump) and for at most 0.3 s after it: steady sound, room noise or the loudspeakers in the microphone never open it
        this.open = this.since < this.win && this.fast > thr * 0.6;
    }
    strength() { return Math.max(0, Math.min(1, 20 * Math.log10(this.peak / this.thr) / 40)); }     // 0 at the threshold, 1 at 40 dB above it
}

class Knock {                                   // a knuckle hit (right hand turned): the samples open with an envelope of 4-6 s (stronger hit = longer)
    constructor(sr) { this.sr = sr; this.g = 0; this.age = -1; this.dur = 5; this.top = 0; this.L = this.R = 0; }
    trigger() { this.age = 0; this.top = this.g; }
    run(kl, kr, det, p) {
        if (this.age >= 0) {
            const t = this.age / this.sr, A = 0.01;
            if (t < 0.025) this.dur = p.min + (p.max - p.min) * det.strength();       // the peak of the hit, in its first 25 ms
            if (t < A) this.g = this.top + (1 - this.top) * t / A;
            else { const x = (t - A) / Math.max(0.05, this.dur - A); this.g = x >= 1 ? 0 : Math.exp(-4 * x) * (1 - x); }
            if (t >= this.dur) { this.age = -1; this.g = 0; } else this.age++;
        }
        this.L = kl * this.g; this.R = kr * this.g;
    }
}

class Wave {                                   // band-limited generator
    constructor(sr) { this.sr = sr; this.ph = 0; }
    blep(t, d) { if (t < d) { t /= d; return t + t - t * t - 1; } if (t > 1 - d) { t = (t - 1) / d; return t * t + t + t + 1; } return 0; }
    run(shape, f) {
        const d = Math.min(0.45, f / this.sr), t = this.ph; this.ph += d; if (this.ph >= 1) this.ph -= 1;
        switch (shape) {
            case 'triangle': return 0.4 * (4 * Math.abs(t - 0.5) - 1);
            case 'sawtooth': return 0.25 * (2 * t - 1 - this.blep(t, d));
            case 'square': case 'pulse': { const w = shape === 'square' ? 0.5 : 0.15; let u = t + 1 - w; if (u >= 1) u -= 1; return 0.2 * ((t < w ? 1 : -1) + this.blep(t, d) - this.blep(u, d) - (2 * w - 1)); }
            case 'noise': return 0.25 * (Math.random() * 2 - 1);
            default: return 0.35 * Math.sin(2 * Math.PI * t);
        }
    }
}

const DEFAULTS = { 'wave.freq': 220, 'filt.freq': 1000, 'filt.q': 1, 'filt.gain': 0, 'pitch.freq': 311, 'pitch.ref': 220, 'pitch.mix': 1, 'fm.depth': 0, 'fm.freq': 60, 'fm.ring': 0, 'fm.drive': 0, 'gran.feed': 0, 'gran.taps': 0, 'gran.dry': 0, 'fm.track': 0, 'gran.mix': 0, 'gran.size': 70, 'gran.dens': 24, 'gran.pos': 0.3, 'gran.pitch': 0,
    'delay.time': 0.3, 'delay.fb': 0.3, 'delay.mix': 0.4, 'rev.mix': 0.2, 'rev.decay': 2, 'amp.gain': 0, 'conv.mix': 1, 'conv.sens': 1, 'conv.release': 0.25, 'conv.gate': 15, 'knock.gain': 0.8, 'knock.min': 4, 'knock.max': 6, 'master': 0.5, 'ingain': 1 };
const FX = ['conv', 'knock', 'pitch', 'amp', 'filt', 'fm', 'delay', 'rev', 'gran'];

class Engine {
    constructor(sr) {
        this.sr = sr; this.v = { ...DEFAULTS }; this.s = { ...DEFAULTS }; this.keys = Object.keys(DEFAULTS);
        this.mode = 'shift'; this.wave_on = false; this.only = false; this.shape = 'sine'; this.ftype = 'lowpass'; this.order = FX.slice(); this.nextOrder = null;
        this.on = {}; this.e = {}; this.run = {}; FX.forEach(f => { this.on[f] = 0; this.e[f] = 0; this.run[f] = false; });
        this.wave = new Wave(sr); FX.forEach(f => this.fresh(f));
        this.ag = 1; this.og = 1; this.lim = 1; this.inPk = this.outL = this.outR = 0; this.redu = 1; this.k = 1 - Math.exp(-16 / (0.012 * sr));
        this.pp = {}; this.pf = {}; this.pg = {}; this.pd = {}; this.pr = {}; this.pc = {}; this.pn = {}; this.tone = false;
        this.det = new Det(sr); this.arm = false; this.hits = 0; this.knocks = 0;
    }
    fresh(f) {                                 // an effect that is switched on starts from silence (no old tail)
        const sr = this.sr;
        if (f === 'pitch') { this.pitch = new Pitch(sr); this.pitchR = new Pitch(sr, this.pitch); }
        if (f === 'fm') { this.fm = new FM(sr); this.fmR = new FM(sr); }
        if (f === 'filt') { this.filt = new Filter(sr); this.filtR = new Filter(sr); }
        if (f === 'gran') this.gran = new Gran(sr);
        if (f === 'delay') this.delay = new Delay(sr);
        if (f === 'rev') this.rev = new Reverb(sr);
        if (f === 'conv') this.conv = new Conv(sr);
        if (f === 'knock') this.knock = new Knock(sr);
    }
    set(m) {
        if (m.set) for (const k in m.set) if (k in this.v && isFinite(m.set[k])) this.v[k] = m.set[k];
        if (m.on) for (const f in m.on) if (f in this.on) this.on[f] = m.on[f] ? 1 : 0;
        if (m.mode) this.mode = m.mode; if ('wave' in m) this.wave_on = !!m.wave; if ('only' in m) this.only = !!m.only; if (m.shape) this.shape = m.shape; if (m.ftype) this.ftype = m.ftype; if ('arm' in m) this.arm = !!m.arm;
        if (Array.isArray(m.order) && m.order.length && m.order.every((f, i) => FX.includes(f) && m.order.indexOf(f) === i)) {      // missing effects go first
            const o = FX.filter(f => !m.order.includes(f)).concat(m.order); if (o.join() !== (this.nextOrder || this.order).join()) this.nextOrder = o; }
    }
    control() {                                // every 16 samples: glide to the targets (no zipper noise)
        const s = this.s, v = this.v;
        for (const k of this.keys) s[k] += (v[k] - s[k]) * this.k;
        for (const f of FX) {
            if (this.on[f] && !this.run[f]) { this.fresh(f); this.run[f] = true; }
            this.e[f] += (this.on[f] - this.e[f]) * this.k;
            if (!this.on[f] && this.e[f] < 1e-4) { this.e[f] = 0; this.run[f] = false; }
        }
        // new order: fade out (about 25 ms), swap, fade in
        this.og += ((this.nextOrder ? 0 : 1) - this.og) * this.k * 2;
        if (this.nextOrder && this.og < 0.01) { this.order = this.nextOrder; this.nextOrder = null; }
        // a generated tone takes the Pitch value directly as its frequency, if Pitch is the first effect that is on
        this.tone = this.wave_on && this.only && this.shape !== 'noise' && this.mode === 'shift' && this.order.find(f => this.run[f]) === 'pitch';
        const g = s['amp.gain'] <= -69.5 ? 0 : Math.pow(10, s['amp.gain'] / 20); this.ag = 1 + (g - 1) * this.e.amp;
        this.filt.set(this.ftype, s['filt.freq'], s['filt.q'], s['filt.gain']); this.filtR.set(this.ftype, s['filt.freq'], s['filt.q'], s['filt.gain']);
        this.pp.mode = this.mode; this.pp.freq = s['pitch.freq']; this.pp.ref = s['pitch.ref'];
        // Follow pitch: the frequencies of the FM move with the transposition, so the pitch is heard through it
        this.pf.depth = s['fm.depth'] * this.e.fm; this.pf.freq = s['fm.freq'] * (this.run.pitch && this.mode !== 'reson' && s['fm.track'] > 0 ? Math.pow(Math.max(0.25, Math.min(4, s['pitch.freq'] / (s['pitch.ref'] || 220))), s['fm.track'] * this.e.pitch) : 1); this.pf.ring = s['fm.ring'] * this.e.fm; this.pf.drive = s['fm.drive'] * this.e.fm;
        this.pg.dens = s['gran.dens']; this.pg.size = s['gran.size']; this.pg.pos = s['gran.pos']; this.pg.pitch = s['gran.pitch']; this.pg.taps = v['gran.taps'];
        this.pd.time = v['delay.time']; this.pd.fb = Math.min(0.95, s['delay.fb']); this.pr.decay = Math.round(s['rev.decay'] * 50) / 50 || 0.2;
        this.pc.sens = s['conv.sens']; this.pc.release = s['conv.release']; this.pn.min = v['knock.min']; this.pn.max = Math.max(v['knock.min'], v['knock.max']);
    }
    process(inp, L, R, inR, kL, kR) {           // inp / inR: left / right of the input; kL / kR: samples for the convolution
        const s = this.s, e = this.e, n = L.length; let c = 0;
        for (let i = 0; i < n; i++) {
            if ((i & 15) === 0) this.control();
            const gen = this.wave_on, wf = s['wave.freq'] + (s['pitch.freq'] - s['wave.freq']) * (this.tone ? e.pitch : 0);
            const w0 = gen ? this.wave.run(this.shape, wf) : 0, xl = inp ? inp[i] : 0, xr = inR ? inR[i] : xl;
            let a = (w0 + xl) * s.ingain, b = (w0 + xr) * s.ingain; if (!(Math.abs(a) < 100)) a = 0; if (!(Math.abs(b) < 100)) b = 0;
            const ip = Math.max(Math.abs(a), Math.abs(b)); if (ip > this.inPk) this.inPk = ip;
            const d = this.det; d.run(0.5 * (xl + xr) * s.ingain, s['conv.gate']); this.pc.open = d.open;     // the hits, on the input without the wave
            if (d.onset) { this.hits++; if (this.run.knock && this.on.knock && this.arm) { this.knock.trigger(); this.knocks++; } }
            for (let q = 0; q < FX.length; q++) {
                const f = this.order[q]; if (!this.run[f]) continue; const w = e[f];
                switch (f) {
                    case 'pitch': { if (this.tone) break; const m = s['pitch.mix'] * w, pa = this.pitch.run(a, this.pp), pb = this.pitchR.run(b, this.pp); a += (pa - a) * m; b += (pb - b) * m; break; }
                    case 'fm': { a = this.fm.run(a, this.pf); b = this.fmR.run(b, this.pf, this.fm); break; }
                    case 'filt': { c = this.filt.run(a); a += (c - a) * w; c = this.filtR.run(b); b += (c - b) * w; break; }
                    // gran: with Samples in the grains it is fed the samples too, so it sounds without hits
                    case 'gran': { this.gran.run((a + b) * 0.5 + s['gran.feed'] * 0.5 * ((kL ? kL[i] : 0) + (kR ? kR[i] : kL ? kL[i] : 0)), this.pg); const m = s['gran.mix'] * w, k = 1 - m * (1 - s['gran.dry']); a = a * k + this.gran.L * m; b = b * k + this.gran.R * m; break; }
                    case 'delay': { this.delay.run(a * w, b * w, this.pd); const m = s['delay.mix'] * w; a += this.delay.L * m - a * m * 0.5; b += this.delay.R * m - b * m * 0.5; break; }
                    case 'rev': { this.rev.run(a * w, b * w, this.pr); const m = s['rev.mix'] * w; a += (this.rev.L - a) * m; b += (this.rev.R - b) * m; break; }
                    case 'amp': a *= this.ag; b *= this.ag; break;
                    case 'knock': { this.knock.run(kL ? kL[i] : 0, kR ? kR[i] : kL ? kL[i] : 0, d, this.pn); const m = s['knock.gain'] * w; a += this.knock.L * m; b += this.knock.R * m; break; }
                    // as in Max, the convolution listens to the filtered input, wherever it is in the order
                    case 'conv': { this.conv.run(d.y, kL ? kL[i] : 0, kR ? kR[i] : kL ? kL[i] : 0, this.pc); const m = s['conv.mix'] * w; a += (this.conv.L - a) * m; b += (this.conv.R - b) * m; break; }
                }
            }
            const g = s.master * this.og; a *= g; b *= g;
            // limiter: on the way back up it never goes above what keeps this sample at 0.9
            const pk = Math.max(Math.abs(a), Math.abs(b)), t = pk > 0.9 ? 0.9 / pk : 1;
            this.lim = Math.min(t, this.lim + (1 - this.lim) * 0.0003); a *= this.lim; b *= this.lim; if (this.lim < this.redu) this.redu = this.lim;
            if (!(Math.abs(a) < 2)) a = 0; if (!(Math.abs(b) < 2)) b = 0;
            L[i] = a; R[i] = b; const al = Math.abs(a), ar = Math.abs(b); if (al > this.outL) this.outL = al; if (ar > this.outR) this.outR = ar;
        }
    }
}

if (typeof registerProcessor !== 'undefined') {
    registerProcessor('mht-dsp', class extends AudioWorkletProcessor {
        constructor() { super(); this.eng = new Engine(sampleRate); this.port.onmessage = ev => this.eng.set(ev.data); this.c = 0; }
        process(I, O) {
            const i = I[0] || [], k = I[1] || [], o = O[0]; this.eng.process(i[0], o[0], o[1] || o[0], i[1], k[0], k[1]);
            if (++this.c >= 16) { this.c = 0; const g = this.eng; this.port.postMessage({ inPk: g.inPk, outL: g.outL, outR: g.outR, redu: g.redu, hits: g.hits, knocks: g.knocks, open: g.det.open }); g.inPk = g.outL = g.outR = 0; g.redu = 1; }
            return true;
        }
    });
}
if (typeof module !== 'undefined' && module.exports) module.exports = { Engine };
