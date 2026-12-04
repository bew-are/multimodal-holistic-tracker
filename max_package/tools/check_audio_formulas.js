// Checks mht_audio.js against the functions cut out of the tracker, on synthetic signals (and a WAV if given).
//   node check_audio_formulas.js MHT_DIR [mono 16-bit WAV]
const fs = require('fs'), path = require('path'), MHT = process.argv[2];
const html = fs.readFileSync(path.join(MHT, 'tracker.html'), 'utf8');
const A = require(path.join(MHT, 'max_package/MHT Tracker/javascript/mht_audio.js'));
function grab(n) { const i = html.indexOf('function ' + n + '('); let d = 0, j = html.indexOf('{', html.indexOf(')', i)); for (; j < html.length; j++) { if (html[j] === '{') d++; else if (html[j] === '}' && !--d) break; } return html.slice(i, j + 1); }
const T = new Function(['autoCorrelate', 'calcSpectralShape'].map(grab).join('\n') + '\nreturn {autoCorrelate, calcSpectralShape};')();
const SR = 48000, wl = html.slice(html.indexOf('class MhtHits'), html.indexOf("registerProcessor('mht-hits'"));
let msgs = []; const G = { currentFrame: 0 };
const Hit = new Function('G', 'sampleRate', 'post', `class AudioWorkletProcessor{constructor(){this.port={postMessage:post}}}; with(G){ return (${wl.trim()}); }`)(G, SR, (m) => msgs.push(m));
let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647 * 2 - 1;
const len = SR * 6, S = {};
const mk = (f) => Float32Array.from({ length: len }, (_, i) => f(i / SR, i));
S.sines = mk((t) => 0.3 * Math.sin(2 * Math.PI * (110 * 2 ** Math.floor(t)) * t));
S.sweep = mk((t) => 0.4 * Math.sin(2 * Math.PI * (60 * t + 200 * t * t)));
S.noise = mk(() => 0.2 * rnd());
S.quiet = mk((t) => 0.004 * t * Math.sin(2 * Math.PI * 330 * t));
S.taps = mk((t, i) => { const u = (i % 14400) / SR; return 0.8 * Math.exp(-u * 60) * Math.sin(2 * Math.PI * 180 * u) + 0.002 * rnd(); });
S.harm = mk((t) => [1, 2, 3, 4].reduce((a, h) => a + 0.15 / h * Math.sin(2 * Math.PI * 147 * h * t), 0.02 * rnd()));
S.silence = new Float32Array(len);
if (process.argv[3]) { const b = fs.readFileSync(process.argv[3]), o = b.indexOf('data') + 8; const n = Math.min((b.length - o) >> 1, SR * 60); S.wav = Float32Array.from({ length: n }, (_, i) => b.readInt16LE(o + 2 * i) / 32768); }
let n = 0, bad = 0, worst = 0, hits = 0;
const cmp = (w, u, v) => { n++; const d = Math.abs(u - v); if (!(d <= 1e-9 * Math.max(1, Math.abs(v)))) { bad++; if (bad < 10) console.log('DIFF', w, u, v); } else worst = Math.max(worst, d); };
const r3 = (v) => Number(v.toFixed(3));
for (const [name, x] of Object.entries(S)) {
    const an = new A.Analyser(); let k = 0;
    for (let e = A.N; e <= x.length; e += 800, k++) {
        const t = x.subarray(e - A.N, e), b = an.bytes(t);
        if (k % 6) continue;
        const s = T.calcSpectralShape(b, SR, A.N), m = A.spectralShape(b, SR);
        for (const q in s) cmp(name + ' ' + q, m[q], s[q]);
        const p = T.autoCorrelate(t, SR); cmp(name + ' pitch', A.autoCorrelate(t, SR), p);
        let ee = 0; for (const v of t) ee += v * v; const rms = Math.sqrt(ee / A.N), db = rms > 0.0001 ? 20 * Math.log10(rms) : -80;
        const want = db > -45 ? [Number(db.toFixed(1)), p > 0 ? Math.round(p) : 0, ...['centroid', 'spread', 'skewness', 'kurtosis', 'rolloff', 'flatness', 'crest'].map((q) => r3(s[q]))] : Array(9).fill(0);
        A.frame(t, b, SR).forEach((v, i) => cmp(name + ' frame' + i, v, want[i]));
    }
    msgs = []; const w = new Hit(), h = new A.Hits(SR), mine = [];
    for (let i = 0; i + 128 <= x.length; i += 128) { G.currentFrame = i; w.process([[x.subarray(i, i + 128)]]); const r = h.block(x.subarray(i, i + 128)); if (r) mine.push(r); }
    cmp(name + ' hits', mine.length, msgs.length); hits += msgs.length;
    msgs.forEach((m, i) => mine[i] && ['frame', 'peak', 'rms'].forEach((q) => cmp(name + ' hit ' + q, mine[i][q], m[q])));
}
console.log(`${Object.keys(S).join(', ')}: ${n} values, ${hits} hits, different ${bad}, max difference ${worst.toExponential(1)}`);
process.exit(bad ? 1 : 0);
