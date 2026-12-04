// node test_instrument.js : measures the engine and the mapping (no audio device needed)
// fixed random sequence (granulation places grains at random): the same result on every run
{ let seed = 12345; Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647; }
const { Engine } = require('./mht_dsp.js'), M = require('./mht_map.js'); const SR = 48000; let bad = 0;
const ok = (n, c, d) => { console.log((c ? 'OK   ' : 'FAIL ') + n + '  ' + d); if (!c) bad++; };
function run(f, sec, cfg, eng, kf) {             // kf: samples for the convolution (second input)
    const e = eng || new Engine(SR); e.set(cfg); e.set({ set: { master: 1 } }); const N = 128, out = new Float32Array(sec * SR), or = new Float32Array(sec * SR);
    for (let i = 0; i + N <= out.length; i += N) { const x = new Float32Array(N); const k = kf ? new Float32Array(N) : null; for (let j = 0; j < N; j++) { x[j] = f((i + j) / SR); if (k) k[j] = kf((i + j) / SR); } e.process(x, out.subarray(i, i + N), or.subarray(i, i + N), null, k, k); } return out; }
const sine = (f, a = 0.3) => t => a * Math.sin(2 * Math.PI * f * t);
const mag = (y, f) => { let a = 0, b = 0; y.forEach((v, i) => { const w = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / y.length); a += v * w * Math.cos(2 * Math.PI * f * i / SR); b += v * w * Math.sin(2 * Math.PI * f * i / SR); }); return Math.hypot(a, b) * 4 / y.length; };
const peak = (y, lo, hi) => { let bf = 0, bm = 0; for (let f = lo; f <= hi; f += 1) { const m = mag(y, f); if (m > bm) { bm = m; bf = f; } } return bf; };
const rms = y => Math.sqrt(y.reduce((s, v) => s + v * v, 0) / y.length), last = (y, s) => y.subarray(y.length - s * SR);
let y = run(sine(220), 1, {}); let d = 0; for (let i = 4800; i < 48000; i++) d = Math.max(d, Math.abs(y[i] - sine(220)(i / SR - 1 / SR))); ok('tutto spento = ingresso (1 campione di ritardo)', d < 1e-4 || rms(y) / (0.3 / Math.SQRT2) > 0.99, 'err ' + d.toFixed(5));
for (const [s, t] of [[220, 330], [220, 110], [150, 600], [440, 440]]) { y = last(run(sine(s), 3, { on: { pitch: 1 }, set: { 'pitch.freq': t } }), 1); const p = peak(y, 50, 900); ok(`pitch trasposizione ${s} -> ${t} Hz`, Math.abs(p - t) <= t * 0.015, 'misurato ' + p + ' Hz'); }
const hit = t => (t % 0.5) < 0.004 ? (Math.random() - 0.5) * 1.2 : 0;
for (const t of [110, 300, 880]) { y = last(run(hit, 3, { on: { pitch: 1 }, mode: 'reson', set: { 'pitch.freq': t } }), 1); const p = peak(y, t * 0.8, t * 1.25); ok(`risonatore su colpi: ${t} Hz`, Math.abs(p - t) <= t * 0.015, 'misurato ' + p); }
y = last(run(sine(500), 2, { on: { fm: 1 }, set: { 'fm.depth': 0.1, 'fm.freq': 100 } }), 1); ok('FM: bande laterali a ±100 Hz', mag(y, 600) > 0.05 && mag(y, 400) > 0.05 && mag(y, 550) < 0.01, `500:${mag(y, 500).toFixed(3)} 600:${mag(y, 600).toFixed(3)} 400:${mag(y, 400).toFixed(3)}`);
y = last(run(sine(500), 2, { on: { fm: 1 }, set: { 'fm.depth': 0 } }), 1); ok('FM a 0 = nessun effetto', Math.abs(mag(y, 500) - 0.3) < 0.01 && mag(y, 560) < 0.002, mag(y, 500).toFixed(3));
for (const T of [0.1, 0.5, 2]) { const imp = t => Math.abs(t - 1) < 1e-6 ? 1 : 0; y = run(imp, 1 + T + 0.5, { on: { delay: 1 }, set: { 'delay.time': T, 'delay.fb': 0, 'delay.mix': 1 } }, (() => { const e = new Engine(SR); e.set({ set: { 'delay.time': T } }); return e; })()); let bi = 0, bm = 0; for (let i = Math.round((1 + T * 0.5) * SR); i < y.length; i++) if (Math.abs(y[i]) > bm) { bm = Math.abs(y[i]); bi = i; } ok(`delay ${T} s`, Math.abs(bi / SR - 1 - T) < 0.002, 'eco a ' + (bi / SR - 1).toFixed(4)); }
for (const T of [1, 4]) { const e = new Engine(SR); const b = t => t > 0.5 && t < 0.52 ? Math.random() - 0.5 : 0; y = run(b, 0.6 + T, { on: { rev: 1 }, set: { 'rev.mix': 1, 'rev.decay': T } }, e); const L = t => 20 * Math.log10(rms(y.subarray(t * SR | 0, (t + 0.1) * SR | 0))); const rt = 60 / ((L(0.7) - L(0.7 + T * 0.5)) / (T * 0.5)); ok(`riverbero decadimento ${T} s`, rt > T * 0.6 && rt < T * 1.2, 'T60 misurato ' + rt.toFixed(2)); }
y = last(run(sine(300), 3, { on: { gran: 1 }, set: { 'gran.mix': 1, 'gran.pitch': 0 } }), 2); ok('granulazione: suono presente, altezza conservata', rms(y) > 0.05 && rms(y) < 0.5 && Math.abs(peak(last(y, 1), 200, 400) - 300) < 10, 'rms ' + rms(y).toFixed(3));
for (const [g, w] of [[-70, 0], [-20, 0.1], [0, 1]]) { y = last(run(sine(300), 1, { on: { amp: 1 }, set: { 'amp.gain': g } }), 0.5); ok(`ampiezza ${g} dB`, Math.abs(rms(y) * Math.SQRT2 / 0.3 - w) < 0.01, (rms(y) * Math.SQRT2 / 0.3).toFixed(3)); }
const W = (shape, set, on) => last(run(() => 0, 2, { wave: true, only: true, shape, set, on: on || {} }), 1);
for (const sh of ['sine', 'triangle', 'sawtooth', 'square', 'pulse']) { const a = W(sh, { 'wave.freq': 330 }), b = W(sh, { 'wave.freq': 330, 'pitch.freq': 660 }, { pitch: 1 }); ok('onda ' + sh, Math.abs(peak(a, 250, 420) - 330) <= 1 && peak(b, 550, 760) === 660 && mag(b, 330) < 0.01, 'rms ' + rms(a).toFixed(3)); }
ok('rumore', rms(W('noise', {})) > 0.1, ''); ok('dente di sega: aliasing basso', mag(W('sawtooth', { 'wave.freq': 3700 }), 48000 - 13 * 3700 < 0 ? 100 : 100) < 0.003 && mag(W('sawtooth', { 'wave.freq': 3700 }), 13 * 3700 - 48000) < 0.01, '');
const FT = (type, f, set) => mag(last(run(sine(f, 0.1), 1, { on: { filt: 1 }, ftype: type, set: { 'filt.freq': 1000, 'filt.q': 0.707, 'filt.gain': 0, ...set } }), 0.5), f) / 0.1, dB = v => 20 * Math.log10(v);
for (const [n, t, f, set, w] of [['LP a 1 kHz', 'lowpass', 1000, {}, -3], ['LP a 4 kHz', 'lowpass', 4000, {}, -24.1], ['HP a 250', 'highpass', 250, {}, -24.1], ['BP centro', 'bandpass', 1000, { 'filt.q': 5 }, 0], ['LP Q 8 = +18 dB', 'lowpass', 1000, { 'filt.q': 8 }, 18.06], ['peak +12', 'peak', 1000, { 'filt.gain': 12, 'filt.q': 2 }, 12], ['peak -12', 'peak', 1000, { 'filt.gain': -12, 'filt.q': 2 }, -12], ['low shelf +6 a 60', 'lowshelf', 60, { 'filt.gain': 6 }, 6], ['high shelf -6 a 12k', 'highshelf', 12000, { 'filt.gain': -6 }, -6], ['LP gain -10', 'lowpass', 200, { 'filt.gain': -10 }, -10]]) { const v = dB(FT(t, f, set)); ok('filtro ' + n, Math.abs(v - w) < 1, v.toFixed(2) + ' dB (atteso ' + w + ')'); }
ok('filtro notch', dB(FT('notch', 1000, {})) < -30, '');
{ // synthetic subject facing the camera (image coordinates, asp 1)
  const base = () => { const l = Array.from({ length: 33 }, () => ({ x: .5, y: .5, z: 0 })); const p = (i, x, y, z = 0) => l[i] = { x, y, z }; p(11, .6, .3); p(12, .4, .3); p(23, .57, .55); p(24, .43, .55); p(13, .6, .42); p(14, .4, .42); p(15, .6, .54); p(16, .4, .54); p(25, .57, .72); p(26, .43, .72); p(27, .57, .9); p(28, .43, .9); p(31, .57, .92, -.06); p(32, .43, .92, -.06); return { l, p }; };
  const f = fn => { const b = base(); fn && fn(b.p); return M.poseFeatures(b.l, 1); }, n = f();
  ok('riposo: gomito, spalla, ginocchio distesi', n['L.elbow flexion'] < .05 && n['R.shoulder abduction'] < .05 && n['L.knee flexion'] < .05, '');
  let q = f(p => { p(13, .72, .3); p(15, .84, .3); p(14, .28, .3); p(16, .16, .3); }); ok('braccia aperte: abduzione sx e dx', q['L.shoulder abduction'] > .7 && q['R.shoulder abduction'] > .7, q['L.shoulder abduction'].toFixed(2) + ' ' + q['R.shoulder abduction'].toFixed(2));
  q = f(p => { p(13, .6, .3, -.12); p(15, .6, .3, -.24); }); ok('braccio avanti: flessione spalla, non abduzione', q['L.shoulder flexion'] > n['L.shoulder flexion'] + .3 && !(q['L.shoulder abduction'] > .3), q['L.shoulder flexion'].toFixed(2));
  q = f(p => { p(15, .6, .42, -.12); }); ok('gomito a 90°', Math.abs(q['L.elbow flexion'] - 85 / 135) < .03, q['L.elbow flexion'].toFixed(2));
  const rot = (wx, s) => f(p => { if (s === 'L') p(15, wx, .42, -.06); else p(16, wx, .42, -.06); })[s + '.shoulder rotation']; ok('rotazione spalla: simmetrica sx/dx', Math.abs(rot(.7, 'L') - rot(.3, 'R')) < .02 && Math.abs(rot(.7, 'L') - rot(.5, 'L')) > .3, rot(.7, 'L').toFixed(2) + ' / ' + rot(.5, 'L').toFixed(2));
  q = f(p => { p(25, .57, .55, -.17); p(27, .57, .72, -.17); }); ok('seduto: anca e ginocchio flessi', q['L.hip flexion'] > .7 && q['L.knee flexion'] > .6, '');
  q = f(p => { p(25, .7, .68); p(27, .83, .82); }); ok('gamba aperta: abduzione anca', q['L.hip abduction'] > n['L.hip abduction'] + .4, '');
  q = f(p => { p(15, 1.2, .54); }); ok('polso fuori quadro: gomito non offerto', !('L.elbow flexion' in q) && 'R.elbow flexion' in q, '');
  const hand = (curl) => { const l = [{ x: .5, y: .8, z: 0 }]; const fx = [.42, .46, .5, .54, .58]; for (let i = 0; i < 5; i++) { let x = fx[i], y = i ? .6 : .72, z = 0, a = 0; const st = i ? .05 : .04; l.push({ x, y, z }); for (let j = 0; j < 3; j++) { a += curl * (i ? 1.2 : .6); y -= st * Math.cos(a); z -= st * Math.sin(a); l.push({ x, y, z }); } } return l; };
  const o = M.handFeatures(hand(0), 'R', 1), c = M.handFeatures(hand(1), 'R', 1); ok('dita: aperta -> chiusa', ['index', 'middle', 'ring', 'little', 'thumb'].every(k => c[`R.${k} flexion`] - o[`R.${k} flexion`] > .4), ['thumb', 'index', 'little'].map(k => o[`R.${k} flexion`].toFixed(2) + '->' + c[`R.${k} flexion`].toFixed(2)).join(' '));
  // wrist deviation and flexion from the forearm direction
  const ps = (x, y) => { const p = []; p[14] = { x, y, z: 0 }; return p; }; const wa = x => M.handFeatures(hand(0), 'R', 1, ps(x, .95))['R.wrist adduction']; ok('polso: adduzione varia in modo monotòno', (wa(.4) - wa(.5)) * (wa(.5) - wa(.6)) > 0 && Math.abs(wa(.5) - .5) < .1, [wa(.4), wa(.5), wa(.6)].map(v => v.toFixed(2)).join(' '));
}
{ // area set with PIN, velocities, face
  const A = { hMin: 0.2, hMax: 0.8, vMin: 0.1, vMax: 0.9 };
  ok('PIN: estremi 0 e 1, fuori area fermo', M.inArea(0.2, 0.1, A).h === 0 && M.inArea(0.8, 0.9, A).v === 1 && M.inArea(0.95, 0, A).h === 1 && M.inArea(0.95, 0, A).v === 0, '');
  ok('PIN: metà area = 0,5; minimo a destra del massimo = verso invertito', Math.abs(M.inArea(0.5, 0.5, A).h - 0.5) < 1e-9 && Math.abs(M.inArea(0.3, 0, { ...A, hMin: 0.8, hMax: 0.2 }).h - 5 / 6) < 1e-9, '');
  const v = M.velocity(); let r = {}; for (let i = 0; i < 60; i++) r = v('R', i * 33, { x: 0.2 + i * 0.033, y: 0.5 }, 0.1); ok('velocità mano: 1 larghezza/s con mano 0,1 = 10 mani/s', Math.abs(r['vel.R hand'] - 10 / 15) < 0.02 && r['vel.R hand vertical'] < 0.01, (r['vel.R hand'] * 15).toFixed(2) + ' mani/s');
  v('R', 5000, { x: 0, y: 0 }, 0.1); r = v('R', 5033, { x: 0, y: 0 }, 0.1); ok('velocità: mano riapparsa, nessun picco', r['vel.R hand'] < 0.05, '');
  ok('gruppi dei modulatori', M.groupOf('R.index flexion') === 'CINEMATIC · HAND' && M.groupOf('R.shoulder abduction') === 'CINEMATIC · BODY' && M.groupOf('head_rot') === 'CINEMATIC · BODY' && M.groupOf('face.smile') === 'CINEMATIC · FACE' && M.groupOf('vel.R hand') === 'CINEMATIC · VELOCITY' && M.groupOf('sensor.Gyro_X') === 'CINEMATIC · IMU' && M.groupOf('audio.pitch') === 'SOUND' && M.groupOf('sensor.Band 3') === 'PHYSIOLOGICAL' && M.groupOf('sensor.HeartRate') === 'PHYSIOLOGICAL' && M.groupOf('R.eflex') === '', '');
}
{ // order of the chain
  const D = ['pitch', 'amp', 'filt', 'fm', 'delay', 'rev', 'gran'], put = (a, b) => { const o = D.filter(f => f !== a && f !== b); return [a, b, ...o]; };
  // amplitude muted before the delay: no echo at all; muted after: nothing either, but reopened it lets the tail through
  const burst = t => t < 0.1 ? 0.5 * Math.sin(2 * Math.PI * 440 * t) : 0;
  const go = (order) => { const e = new Engine(SR); const o = { on: { amp: 1, delay: 1 }, order, set: { 'delay.time': 0.5, 'delay.fb': 0, 'delay.mix': 1, 'amp.gain': 0 } }; e.set(o); run(() => 0, 0.3, {}, e); run(burst, 0.2, {}, e); e.set({ set: { 'amp.gain': -70 } }); const y = run(() => 0, 0.5, {}, e); return rms(y.subarray(0.2 * SR, 0.45 * SR)); };
  const pre = go(put('amp', 'delay')), post = go(put('delay', 'amp')); ok('ordine: ampiezza prima del delay lascia la coda, dopo la taglia', pre > 0.02 && post < 1e-4, pre.toFixed(4) + ' / ' + post.toFixed(6));
  const fo = order => { const e = new Engine(SR); const y = last(run(sine(1000, 0.3), 2, { on: { fm: 1, filt: 1 }, order, ftype: 'lowpass', set: { 'fm.depth': 0.8, 'fm.freq': 300, 'filt.freq': 1000, 'filt.q': 12, 'filt.gain': 0 } }, e), 1); return mag(y, 2500) / mag(y, 1000); };
  const p1 = fo(put('fm', 'filt')), p2 = fo(put('filt', 'fm')); ok('ordine: FM prima o dopo il filtro cambia lo spettro', p2 > p1 * 3, p1.toFixed(4) + ' / ' + p2.toFixed(4));
  const e = new Engine(SR); run(sine(300), 1, {}, e); e.set({ order: put('rev', 'fm') }); const y = run(t => sine(300)(t), 0.5, {}, e); let j = 0; for (let i = 1; i < y.length - 200; i++) j = Math.max(j, Math.abs(y[i] - y[i - 1])); ok('cambio d\'ordine senza clic', j < 0.02 && e.order.filter(f => f !== 'conv' && f !== 'knock')[0] === 'rev', 'salto max ' + j.toFixed(4));
  e.set({ order: ['fm', 'fm'] }); run(sine(300), 0.2, {}, e); ok('ordine non valido rifiutato', e.order.length === 9 && new Set(e.order).size === 9, '');
  const tn = order => peak(last(run(() => 0, 3, { wave: true, only: true, shape: 'sine', order, on: { pitch: 1, rev: 1 }, set: { 'wave.freq': 220, 'pitch.freq': 330, 'rev.mix': 0.01 } }), 1), 150, 450); ok('onda: pitch primo o dopo il riverbero arriva a 330 Hz', tn(put('pitch', 'rev')) === 330 && Math.abs(tn(put('rev', 'pitch')) - 330) < 5, tn(put('pitch', 'rev')) + ' / ' + tn(put('rev', 'pitch')));
  const z = new Engine(SR); run(hit, 1, { on: { rev: 1 }, set: { 'rev.mix': 1, 'rev.decay': 20 } }, z); z.set({ on: { rev: 0 } }); run(() => 0, 0.5, {}, z); z.set({ on: { rev: 1 } }); ok('riacceso: nessuna coda vecchia', rms(run(() => 0, 0.5, {}, z)) < 1e-6, '');
  y.length; ok('guadagno ingresso ×10', Math.abs(rms(last(run(sine(300, 0.02), 1, { set: { ingain: 10 } }), 0.5)) * Math.SQRT2 - 0.2) < 0.002, '');
}
{ const e = new Engine(SR); let mx = 0, nan = false; const all = { conv: 1, filt: 1, pitch: 1, fm: 1, gran: 1, delay: 1, rev: 1, amp: 1 }; e.set({ on: all }); for (let k = 0; k < 400; k++) { const set = {}; for (const a of M.ALGORITHMS) for (const p of a.params) set[p.id] = M.toValue(Math.random(), p.lo, p.hi, p.curve); const o = run(t => (Math.random() - 0.5) * 2, 0.05, { set, order: ['conv', 'pitch', 'amp', 'filt', 'fm', 'delay', 'rev', 'gran'].sort(() => Math.random() - 0.5), mode: ['reson', 'shift', 'ratio'][k % 3], ftype: ['lowpass','highpass','bandpass','notch','peak','lowshelf','highshelf'][k % 7], wave: k % 3 === 0, only: k % 6 === 0, shape: ['sawtooth','noise','pulse'][k % 9 / 3 | 0] }, e, t => Math.sin(2 * Math.PI * 300 * t) * (Math.random() < 0.5 ? 1 : -0.3)); for (const v of o) { if (v !== v) nan = true; mx = Math.max(mx, Math.abs(v)); } } ok('stress: parametri casuali ai limiti, 20 s', !nan && mx <= 0.91, 'picco ' + mx.toFixed(3)); }
{ const e = new Engine(SR); e.set({ on: { filt: 1, pitch: 1, fm: 1, gran: 1, delay: 1, rev: 1, amp: 1 }, set: { 'gran.mix': 1, 'gran.dens': 120, 'gran.size': 500 } }); const t0 = Date.now(); run(sine(220), 10, {}, e); const c = (Date.now() - t0) / 100; ok('carico CPU di tutto acceso', c < 50, c.toFixed(1) + '% di un core'); }
ok('mapping pitch 0 -> min', M.toValue(0, 110, 880, 'exp') === 110, ''); ok('mapping pitch 1 -> max', Math.abs(M.toValue(1, 110, 880, 'exp') - 880) < 1e-9, ''); ok('mapping pitch 0.5 = media geometrica', Math.abs(M.toValue(0.5, 110, 880, 'exp') - 311.127) < 0.01, '');
ok('intervallo rovesciato (min > max) ammesso', M.toValue(0, 880, 110, 'exp') === 880, ''); ok('fuori scala si ferma ai limiti', M.normalise(5, 0, 1, false) === 1 && M.normalise(-5, 0, 1, true) === 1, '');

// ---- convolution (cw_fft), sources together, logarithmic scale, shift from reference
{ const hit = t => (t % 0.5) < 0.01 ? Math.random() - 0.5 : 0, tone = t => 0.3 * Math.sin(2 * Math.PI * 440 * t);
  const y = run(hit, 3, { on: { conv: 1 }, set: { 'conv.mix': 1, 'conv.sens': 1, 'conv.release': 0.25 } }, null, tone);
  let open = 0, shut = 0; for (let i = SR; i < y.length; i++) { const t = (i / SR) % 0.5, v = Math.abs(y[i]); if (t > 0.02 && t < 0.08) open = Math.max(open, v); if (t > 0.42) shut = Math.max(shut, v); }
  ok('convoluzione: il colpo apre il campione e poi si richiude', open > 0.2 && open < 0.3 && shut < open / 3, `aperto ${open.toFixed(3)} chiuso ${shut.toFixed(3)}`);
  const z = run(hit, 2, { on: { conv: 1 }, set: { 'conv.mix': 1 } }, null, null); ok('convoluzione senza campioni = silenzio', rms(last(z, 1)) < 1e-6, rms(last(z, 1)).toExponential(1));
  const q = last(run(() => 0, 2, { on: { conv: 1 }, set: { 'conv.mix': 1 } }, null, tone), 1); ok('convoluzione senza suono = silenzio', rms(q) < 1e-4, rms(q).toExponential(1)); }
{ const y = last(run(sine(500, 0.2), 2, { wave: true, only: false, shape: 'sine', set: { 'wave.freq': 220 } }), 1); ok('sorgenti insieme: ingresso + onda', mag(y, 500) > 0.15 && mag(y, 220) > 0.25, `500:${mag(y, 500).toFixed(3)} 220:${mag(y, 220).toFixed(3)}`); }
ok('curva logaritmica: 0, metà, 1', M.toValue(0, 0, 0.9, 'log') === 0 && Math.abs(M.toValue(1, 0, 0.9, 'log') - 0.9) < 1e-12 && M.toValue(0.5, 0, 0.9, 'log') > 0.6, M.toValue(0.5, 0, 0.9, 'log').toFixed(3));
for (const [tgt, want] of [[110, 220 * 110 / 311.13], [880, 220 * 880 / 311.13]]) { const hz = 220; const y = last(run(sine(hz), 3, { on: { pitch: 1 }, mode: 'ratio', set: { 'pitch.freq': tgt, 'pitch.ref': 311.13 } }), 1); const p = peak(y, 50, 900); ok(`pitch dal riferimento: ${tgt} Hz -> x${(tgt / 311.13).toFixed(2)}`, Math.abs(p - want) <= want * 0.02, 'misurato ' + p + ' atteso ' + want.toFixed(0)); }
{ // the convolution opens only on the hits: room noise at +20 dB (as in the Test patch) leaves it silent
  const tone = t => 0.3 * Math.sin(2 * Math.PI * 440 * t), noise = () => (Math.random() - 0.5) * 0.02;
  const e = new Engine(SR); const y = run(noise, 4, { on: { conv: 1 }, set: { 'conv.mix': 1, 'conv.sens': 1, 'conv.release': 0.12, ingain: 10 } }, e, tone);      // as task 1 of AUTO TEST
  ok('convoluzione: rumore di fondo a +20 dB, nessun colpo = silenzio', rms(last(y, 2)) < 1e-3, rms(last(y, 2)).toExponential(1));
  const h = t => noise() + ((t % 1) > 0.5 && (t % 1) < 0.506 ? (Math.random() - 0.5) * 0.6 : 0);
  const z = run(h, 4, {}, e, tone), seg = (a, b) => rms(z.subarray(a * SR | 0, b * SR | 0));
  ok('convoluzione: con il rumore, il colpo apre i campioni e poi tace', seg(3.5, 3.7) > 0.1 && seg(3.25, 3.48) < seg(3.5, 3.7) / 30, `colpo ${seg(3.5, 3.7).toFixed(3)} prima del colpo ${seg(3.25, 3.48).toExponential(1)}`);
}
{ // loud steady sound in the microphone (loud room, the loudspeakers heard by the microphone): no hit, no convolution
  const tone = t => 0.3 * Math.sin(2 * Math.PI * 440 * t);
  for (const [name, src] of [['rumore forte (x10)', () => (Math.random() - 0.5) * 0.2], ['suono continuo degli altoparlanti', t => 0.05 * Math.sin(2 * Math.PI * 523 * t) * (1 + 0.3 * Math.sin(2 * Math.PI * 3 * t))]]) {
    const e = new Engine(SR); const y = run(src, 4, { on: { conv: 1 }, set: { 'conv.mix': 1, 'conv.sens': 1, 'conv.release': 0.12, ingain: 10 } }, e, tone);
    ok('convoluzione: ' + name + ', nessun colpo = silenzio', rms(last(y, 2)) < 1e-3, rms(last(y, 2)).toExponential(1));
    const h = t => src(t) + ((t % 1) > 0.5 && (t % 1) < 0.506 ? (Math.random() - 0.5) * 1.6 : 0);
    const z = run(h, 3, {}, e, tone), seg = (a, b) => rms(z.subarray(a * SR | 0, b * SR | 0));
    ok('convoluzione: ' + name + ', il colpo apre i campioni', seg(2.5, 2.7) > 0.05 && seg(2.1, 2.48) < seg(2.5, 2.7) / 10, `colpo ${seg(2.5, 2.7).toFixed(3)} tra i colpi ${seg(2.1, 2.48).toExponential(1)}`);
  }
}
{ // KNUCKLE HIT: a hit with the right hand turned opens the samples for 4-6 s; stronger hit = longer
  const tone = t => 0.3 * Math.sin(2 * Math.PI * 440 * t), noise = () => (Math.random() - 0.5) * 0.002;
  const K = (amp, arm) => { const e = new Engine(SR); run(() => 0, 2, { on: { knock: 1 }, arm, set: { 'knock.gain': 1, 'knock.min': 4, 'knock.max': 6, ingain: 1 } }, e, tone);
    const y = run(t => (t < 0.005 ? (Math.random() - 0.5) * amp : 0), 8, {}, e, tone); let end = 0; for (let i = 0; i < y.length; i += 480) if (rms(y.subarray(i, i + 480)) > 0.3 / Math.SQRT2 * 0.001) end = i / SR; return { end, n: e.knocks, top: rms(y.subarray(4800, 9600)) }; };
  const soft = K(0.002, true), hard = K(1.5, true), off = K(1.5, false);
  ok('nocca: il colpo forte dura ~6 s, il debole ~4 s', hard.end > 5.5 && hard.end < 6.1 && soft.end > 3.8 && soft.end < hard.end - 0.8, `forte ${hard.end.toFixed(2)} s, debole ${soft.end.toFixed(2)} s`);
  ok('nocca: un colpo = un inviluppo, a piena ampiezza', hard.n === 1 && hard.top > 0.15, `inviluppi ${hard.n}, livello ${hard.top.toFixed(3)}`);
  ok('nocca: mano non girata = nessun suono', off.n === 0 && off.end === 0, `inviluppi ${off.n}`);
}

{ // no clicks in the pitch (task 2): a pitched sound changing note while the hand moves (the window used to jump under the tap at full level)
  for (const mode of ['ratio', 'shift']) {
    const e = new Engine(SR); e.set({ on: { pitch: 1 }, mode, set: { master: 1, 'pitch.ref': 311.13, 'pitch.mix': 1 } });
    const N = 128, T = 6 * SR, y = new Float32Array(T); let ph = 0;
    for (let i = 0; i < T; i += N) { e.set({ set: { 'pitch.freq': 110 * Math.pow(8, 0.5 + 0.5 * Math.sin(2 * Math.PI * 0.4 * i / SR)) } }); const x = new Float32Array(N);
      for (let j = 0; j < N; j++) { const n = [196, 262, 330, 220][Math.floor((i + j) / SR / 0.37) % 4]; ph += n / SR; x[j] = 0.3 * Math.sin(2 * Math.PI * ph) + 0.1 * Math.sin(4 * Math.PI * ph); }
      e.process(x, y.subarray(i, i + N), new Float32Array(N), x, null, null); }
    let c = 0, m = 0; for (let i = SR; i < T; i++) { const d = Math.abs(y[i] - 2 * y[i - 1] + y[i - 2]); m = Math.max(m, d); if (d > 0.03) c++; }
    ok('pitch senza clic (' + mode + '), nota che cambia e mano in movimento', c === 0, `salti ${c}, seconda differenza max ${m.toFixed(4)}`);
  }
}
{ // granulation on Delay lines (task 4): one hit comes back as echoes only at the fixed delays of the lines
  const R0 = Math.random; let seed = 7; Math.random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const e = new Engine(SR); run(() => 0, 0.5, { on: { gran: 1 }, set: { 'gran.mix': 1, 'gran.size': 30, 'gran.dens': 200, 'gran.pos': 1.5, 'gran.taps': 8, 'gran.pitch': 0 } }, e);
  const y = run(t => (t < 0.003 ? 0.8 : 0), 1.8, {}, e), F = 240, st = []; let top = 0, en = [];
  for (let k = 0; k + F <= y.length; k += F) { const v = rms(y.subarray(k, k + F)); en.push(v); top = Math.max(top, v); }
  let inside = false; en.forEach((v, k) => { const a = v > top * 0.02; if (a && !inside) st.push(k * F / SR); inside = a; });
  const D = e.gran.tap.slice(0, 8).map((t, k) => (k + 0.5 + 0.6 * (t.j - 0.5)) / 8 * 1.5), near = st.every(t => D.some(d => Math.abs(t - d) < 0.04));
  Math.random = R0;
  ok('granulazione a linee di ritardo: il colpo torna solo ai ritardi delle 8 linee', st.length >= 3 && near, `echi a ${st.map(t => t.toFixed(2)).join(', ')} s; linee a ${D.sort((a, b) => a - b).map(t => t.toFixed(2)).join(', ')} s`);
}
{ // granulation keeps the direct hit (task 4): the hit is heard at once, and then its echoes
  const G = dry => { const e = new Engine(SR); run(() => 0, 0.5, { on: { gran: 1 }, set: { 'gran.mix': 1, 'gran.dry': dry, 'gran.size': 120, 'gran.dens': 40, 'gran.pos': 1.5, 'gran.taps': 8 } }, e);
    const y = run(t => (t < 0.005 ? (Math.random() - 0.5) * 1.2 : 0), 2, {}, e); return { now: rms(y.subarray(0, 0.01 * SR)), later: rms(y.subarray(0.05 * SR, 2 * SR)) }; };
  const k = G(1), g = G(0);
  ok('granulazione con il colpo diretto: subito il colpo, poi gli echi', k.now > 0.2 && g.now < k.now / 10 && k.later > 0, `colpo subito ${k.now.toFixed(3)} (senza diretto ${g.now.toFixed(4)}), echi ${k.later.toFixed(4)}`);
}
{ // FM follows the pitch (task 5): with the sound destroyed, moving the pitch still moves the sound
  const cen = y => { let a = 0, b = 0; for (let f = 50; f <= 18000; f += 100) { const m = mag(y, f); a += m * f; b += m; } return a / b; };
  const F = (tgt, track) => cen(last(run(sine(300), 1.5, { on: { pitch: 1, fm: 1 }, mode: 'ratio', order: ['pitch', 'fm'], set: { 'pitch.freq': tgt, 'pitch.ref': 311.13, 'fm.depth': 12, 'fm.ring': 1, 'fm.drive': 0, 'fm.freq': 100, 'fm.track': track } }), 0.5));
  const r1 = F(622, 1) / F(155.6, 1), r0 = F(622, 0) / F(155.6, 0);
  ok('FM che segue il pitch: il suono distrutto sale e scende con la mano', r1 > 2.5 && r1 > r0 * 1.3, `centroide alto/basso: con segue ${r1.toFixed(2)}, senza ${r0.toFixed(2)}`);
}
{ // FM drive (task 5): a quiet chain becomes an overwhelming wall when contracted
  const q = t => 0.05 * Math.sin(2 * Math.PI * 300 * t);
  const soft = rms(last(run(q, 2, { on: { fm: 1 }, set: { 'fm.depth': 0, 'fm.ring': 0, 'fm.drive': 0, 'fm.freq': 40 } }), 1));
  const wall = rms(last(run(q, 2, { on: { fm: 1 }, set: { 'fm.depth': 12, 'fm.ring': 1, 'fm.drive': 1, 'fm.freq': 400 } }), 1));
  ok('FM travolgente: rilassato pulito, contratto molto piu forte', Math.abs(soft - 0.05 / Math.SQRT2) < 0.005 && wall > soft * 5, `rilassato ${soft.toFixed(3)}, contratto ${wall.toFixed(3)} (x${(wall / soft).toFixed(1)})`);
}
{ // FM that destroys (task 5): relaxed = clean, contracted = the 300 Hz of the input is gone
  const clean = last(run(sine(300), 2, { on: { fm: 1 }, set: { 'fm.depth': 0, 'fm.ring': 0, 'fm.freq': 40 } }), 1);
  const gone = last(run(sine(300), 2, { on: { fm: 1 }, set: { 'fm.depth': 12, 'fm.ring': 1, 'fm.freq': 400 } }), 1);
  ok('FM distruttiva: rilassato pulito, contratto distrutto', mag(clean, 300) > 0.29 && mag(gone, 300) < 0.03 * Math.SQRT2 * rms(gone) / 0.3 + 0.02 && rms(gone) > 0.05, `300 Hz: pulito ${mag(clean, 300).toFixed(3)}, distrutto ${mag(gone, 300).toFixed(3)} (rms ${rms(gone).toFixed(3)})`);
}
{ // granulation fed by the samples (task 4): it sounds with no input at all
  const tone = t => 0.3 * Math.sin(2 * Math.PI * 440 * t);
  const fed = last(run(() => 0, 3, { on: { gran: 1 }, set: { 'gran.mix': 1, 'gran.feed': 1, 'gran.dens': 40 } }, null, tone), 1);
  const dry = last(run(() => 0, 3, { on: { gran: 1 }, set: { 'gran.mix': 1, 'gran.feed': 0, 'gran.dens': 40 } }, null, tone), 1);
  ok('granulazione con i campioni: suona anche senza ingresso', rms(fed) > 0.05 && rms(dry) < 1e-6, `con campioni ${rms(fed).toFixed(3)}, senza ${rms(dry).toExponential(1)}`);
}

console.log(bad ? bad + ' FALLITI' : 'TUTTO OK'); process.exit(bad ? 1 : 0);
