// Tests of the gesture follower (gesture/mht_gesture.js) on synthetic gestures, with a fixed random sequence.
// node gesture/test_gesture.js
const G = require('./mht_gesture.js');
{ let seed = 4242; Math.random = () => (seed = (seed * 16807) % 2147483647) / 2147483647; }
const gauss = () => { let u = 0, v = 0; while (!u) u = Math.random(); while (!v) v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
const noisy = (o, s = 0.02) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.min(1, Math.max(0, v + s * gauss()))]));

// right hand: u = 0..1 along the gesture
const REST = () => ({ 'R.fingers': 0.9, 'R.pron': 0.5, 'R.wflex': 0.5, 'R.index.x': 0.5, 'R.index.y': 0.6 });
const SHAPES = {
    sweep: u => ({ ...REST(), 'R.index.y': 0.8 - 0.6 * u, 'R.index.x': 0.5 + 0.1 * Math.sin(Math.PI * u) }),
    rotate: u => ({ ...REST(), 'R.pron': 0.5 - 0.35 * Math.sin(2 * Math.PI * u) }),
    fist: () => ({ ...REST(), 'R.fingers': 0.1, 'R.wflex': 0.3 }),
    unknown: u => ({ ...REST(), 'R.fingers': 0.5, 'R.index.x': 0.2 + 0.6 * u, 'R.index.y': 0.3 })
};
const E = G.create({ groups: ['handR', 'muscle'] });
let t = 0; const dt = 1000 / G.HZ;
const play = (shape, sec, cb) => { const n = Math.round(sec * G.HZ); for (let i = 0; i < n; i++) { E.input(noisy(shape(n > 1 ? i / (n - 1) : 1)), t); const s = E.tick(t); t += dt; if (cb) cb(s, i, n); } };

// training: the neutral state ("rest", 2 examples of 1.5 s), then 3 examples of each gesture, 0.9-1.1 s (the pose 1 s held)
E.add('rest'); for (let k = 0; k < 2; k++) { E.startExample('rest'); play(REST, 1.5); E.stopExample(); }
for (const name of ['sweep', 'rotate', 'fist']) {
    E.add(name);
    for (let k = 0; k < 3; k++) { play(REST, 0.3); E.startExample(name); play(SHAPES[name], name === 'fist' ? 1 : 0.9 + 0.1 * k); const r = E.stopExample(); if (!r.ok) throw new Error('example not kept ' + name); }
}
play(REST, 1);

let fails = 0;
const check = (ok, label, detail) => { console.log((ok ? 'OK  ' : 'FAIL') + ' ' + label + (detail ? '  ' + detail : '')); if (!ok) fails++; };
function segment(shape, sec, expect) {
    const win = [], prog = [], spd = [];
    play(shape, sec, (s, i, n) => { if (i >= n / 2) win.push(s.name); prog.push(s.progress); if (i > n * 0.4 && i < n * 0.85) spd.push(s.speed); });
    const share = win.filter(w => w === expect).length / win.length;
    return { share, endProgress: prog[prog.length - 1], speed: spd.length ? spd.reduce((a, b) => a + b, 0) / spd.length : 0 };
}
let r = segment(REST, 1.5, '');
check(r.share > 0.9, 'rest: nothing recognised', `${(100 * r.share).toFixed(0)}% of frames`);
r = segment(SHAPES.sweep, 0.67, 'sweep');
check(r.share > 0.8, 'sweep 1.5x faster than trained: recognised', `${(100 * r.share).toFixed(0)}%`);
check(r.endProgress > 0.8, 'sweep: progress reaches the end', r.endProgress.toFixed(2));
check(r.speed > 1.1 && r.speed < 2.2, 'sweep: speed estimate > 1 (trained speed = 1)', r.speed.toFixed(2));
play(REST, 1.5);
r = segment(SHAPES.rotate, 1.43, 'rotate');
check(r.share > 0.8, 'rotation 0.7x slower than trained: recognised', `${(100 * r.share).toFixed(0)}%`);
check(r.endProgress > 0.8, 'rotation: progress reaches the end', r.endProgress.toFixed(2));
check(r.speed > 0.4 && r.speed < 0.95, 'rotation: speed estimate < 1', r.speed.toFixed(2));
play(REST, 1.5);
r = segment(SHAPES.fist, 2, 'fist');
check(r.share > 0.9, 'fist held for 2 s (pose): recognised all along', `${(100 * r.share).toFixed(0)}%`);
play(REST, 1.5);
r = segment(SHAPES.unknown, 1, '');
check(r.share > 0.8, 'movement never trained: not recognised', `${(100 * r.share).toFixed(0)}% none`);
// no input at all (hand lost): nothing
for (let i = 0; i < 10; i++) { E.tick(t); t += dt; }
check(E.state.index === 0, 'hand lost: nothing recognised');
// save / load gives the same gestures
const j = JSON.parse(JSON.stringify(E.toJSON())), E2 = G.create(); E2.fromJSON(j);
check(E2.gestures.length === 4 && E2.gestures.every(g => g.examples.length === (G.isRest(g.name) ? 2 : 3)) && E2.groups.join() === 'handR,muscle', 'save / load of the gesture set');
console.log(JSON.stringify(E.models().filter((m, i, a) => a.findIndex(x => x.gesture === m.gesture) === i)));
console.log(fails ? `${fails} FAILED` : 'ALL OK');
process.exit(fails ? 1 : 0);
