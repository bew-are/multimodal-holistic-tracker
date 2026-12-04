// Checks mht_multimodal.js against computeMultimodalMetrics cut out of the tracker, on random inputs.
//   node check_multimodal_formulas.js MHT_DIR
const fs = require('fs'), path = require('path'), MHT = process.argv[2];
const html = fs.readFileSync(path.join(MHT, 'tracker.html'), 'utf8');
const { Multimodal } = require(path.join(MHT, 'max_package/MHT Tracker/javascript/mht_multimodal.js'));
function cut(start) { const i = html.indexOf(start); if (i < 0) throw start; let d = 0, j = html.indexOf('{', html.indexOf(')', i)); for (; j < html.length; j++) { if (html[j] === '{') d++; else if (html[j] === '}' && !--d) break; } return html.slice(i, j + 1); }
let T = 5000; const sent = [];
const E = new Function('T', 'sent', `const window={}, document={getElementById:()=>null}, performance={now:()=>T()}; let isRecording=false; let _sensorHealth={}, isAudioRunning=true;
const updateCrossDomainList=()=>{}, sendToMax=(t,p)=>sent.push(JSON.parse(JSON.stringify(p))); window._boardImu={};
${cut('function getSensorOrientation(')}
${cut('window.computeMultimodalMetrics = function(')};
window.multimodalCoupling={kineticEffort:true,actionSound:true,spatialIntention:true,timbralEffort:true,emgBodyPart:'right_forearm',metrics:{kineticEnergy:0,stiffnessIndex:0,soundCoupling:0,onsetLeadMs:0,targetVector:{x:.5,y:.5,z:0},microImpulse:0,timbralEfficiency:0,timbralResistance:0},_velHistory:[],_rmsHistory:[],_lastOnsetMotorTime:0,_lastAudioOnsetTime:0,_lastRingRot:null,_lastSendTime:0};
window.multiGyroConfig={enabled:true,proximalSensor:'witmotion',distalSensor:'esp32',metrics:{}}; return window;`)(() => T, sent);
const mm = new Multimodal(); for (const k in mm.on) mm.on[k] = true;
let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, sg = (a) => (rnd() * 2 - 1) * a;
let n = 0, bad = 0, onsets = 0; const seen = {};
const cmp = (k, u, v) => { n++; (seen[k] = seen[k] || new Set()).add(v); if (u !== v && !(Object.is(u, -0) || Object.is(v, -0)) || Number.isNaN(u)) { bad++; if (bad < 8) console.log('DIFF', k, u, v); } };
let gate = 0, emg = 0, lastLead = 0;
for (let i = 0; i < 40000; i++) {
    T += 8 + rnd() * 40;
    if (i % 5000 === 0) { E.multimodalCoupling.emgBodyPart = ['right_forearm', 'left_forearm', 'left_bicep', 'right_bicep'][(i / 5000) % 4]; mm.leftArm = E.multimodalCoupling.emgBodyPart.startsWith('left'); }
    const total = rnd() ** 2; emg = emg * 0.7 + total * 0.3; mm.emg(total, T); E.emgCalibration = { smoothNorm: emg };
    if (rnd() < 0.05) gate = rnd() < 0.5 ? 1 : 0;
    const rms = gate * rnd() * 0.2, cen = gate * rnd() * 6000; mm.audio(rms, cen, T); E._latestAudioMetrics = { rms, centroid: cen };
    const iu = { pitch: sg(90), roll: sg(180), accX: 0, accY: 0, accZ: sg(512) }; if (rnd() < 0.5) { mm.imu(iu, T); E._latestImuRaw = iu; } else if (!E._latestImuRaw) E._latestImuRaw = undefined; else mm.imu(mm.imuNow, T);
    const g = () => ({ roll: sg(180), pitch: sg(90), yaw: sg(180), gx: sg(rnd() < 0.3 ? 2 : 300), gy: sg(2), gz: sg(2) }), w = g(), b = g(); b.yaw = 0;
    E.witmotionData = w; E._boardImu.esp32 = b; mm.gyro('witmotion', w, T); mm.gyro('esp32', b, T);
    const pose = rnd() < 0.6, vL = gate * rnd() * 400, vR = rnd() * 150, sL = rnd() * 2, sR = gate * rnd() * 3;
    const P = () => ({ x: rnd(), y: rnd() }), mk = () => { const a = []; a[8] = P(); return a; };
    const hR = rnd() < 0.5 ? mk() : null, hL = rnd() < 0.5 ? mk() : null, tR = hR ? hR[8] : rnd() < 0.5 ? P() : null, tL = hL ? hL[8] : rnd() < 0.5 ? P() : null;
    E._mmMotion = { pose, L: sL, R: sR };
    E.computeMultimodalMetrics({ vel: vL }, { vel: vR }, hL, hR, tL, tR, 0.03);
    mm.step({ pose, L: { vel: vL, spd: sL }, R: { vel: vR, spd: sR }, hand: hR ? hR[8] : hL ? hL[8] : tR || tL }, T);
    const a = E.multimodalCoupling.metrics;
    for (const k of Object.keys(a)) if (k === 'targetVector') 'xyz'.split('').forEach((q) => cmp('target' + q, mm.m[k][q], a[k][q])); else cmp(k, mm.m[k], a[k]);
    if (a.onsetLeadMs !== lastLead) { onsets++; lastLead = a.onsetLeadMs; }
}
console.log(`${n} values, different ${bad}; distinct values: ${Object.entries(seen).map(([k, s]) => k + ' ' + s.size).join(', ')}; lead changes ${onsets}`);
process.exit(bad ? 1 : 0);
