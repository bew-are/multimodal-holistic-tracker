// The browser network (gesture/mht_gesture_net.js) gives the same probabilities as the training script
// (tools/train_gesture_net.py) on the same weights and windows (fixture made with random weights).
// node gesture/test_gesture_net.js
const N = require('./mht_gesture_net.js'), fx = require('./test_net_fixture.json');
let worst = 0;
fx.windows.forEach((w, i) => { const p = N.forward(fx.model, w); p.forEach((v, j) => { worst = Math.max(worst, Math.abs(v - fx.expected[i][j])); }); });
const ok1 = worst < 1e-4;
console.log((ok1 ? 'OK  ' : 'FAIL') + ' same probabilities as the training script  max difference ' + worst.toExponential(1));
// live use: 2 s of frames are needed; no hand -> nothing
const net = N.load(fx.model); let t = 0, st;
const frame = { 'R.fingers': 0.5, 'R.pron': 0.4, 'R.wflex': 0.5, 'R.index.x': 0.5, 'R.index.y': 0.5 };
for (let i = 0; i < 59; i++) { net.input(frame, t); st = net.tick(t); t += 1000 / 30; }
const ok2 = st.index === 0; console.log((ok2 ? 'OK  ' : 'FAIL') + ' nothing before 2 s of input');
net.input(frame, t); st = net.tick(t); t += 1000 / 30;
const ok3 = st.index > 0 && Math.abs(st.probs.reduce((a, b) => a + b, 0) - 1) < 1e-6; console.log((ok3 ? 'OK  ' : 'FAIL') + ' a class after 2 s, probabilities sum to 1');
for (let i = 0; i < 12; i++) { st = net.tick(t); t += 1000 / 30; }
const ok4 = st.index === 0; console.log((ok4 ? 'OK  ' : 'FAIL') + ' hand lost: nothing');
const fails = [ok1, ok2, ok3, ok4].filter(x => !x).length; console.log(fails ? fails + ' FAILED' : 'ALL OK'); process.exit(fails ? 1 : 0);
