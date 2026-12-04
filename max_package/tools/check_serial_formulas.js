// node check_serial_formulas.js MHT_DIR
// Runs the tracker's own armband / WitMotion code (cut out of 'tracker.html') and
// mht_serial.js on the same SYNTHETIC signals and clock, and compares every output.
const fs = require('fs'), path = require('path'), vm = require('vm');
const dir = process.argv[2], html = fs.readFileSync(path.join(dir, 'tracker.html'), 'utf8');
const S = require(path.join(dir, 'max_package/MHT Tracker/javascript/mht_serial.js'));
const cut = (a, b) => { const i = html.indexOf(a), j = html.indexOf(b, i); if (i < 0 || j < 0) throw new Error('not found: ' + a); return html.slice(i, j); };
let seed = 7; const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
let clock = 1000, timers = [], failed = 0, compared = 0, worst = 0;
const same = (tag, u, v) => {
    compared++;
    if (typeof u === 'number' && typeof v === 'number') { const d = Math.abs(u - v); if (d > worst) worst = d; if (d < 1e-9 || u === v) return; }
    else if (JSON.stringify(u) === JSON.stringify(v)) return;
    if (failed++ < 10) console.log('DIFF', tag, u, v);
};
const store = {}, toasts = [], sent = [], events = [];
const ctx = { console, Math, JSON, Number, Array, isFinite, parseFloat, Infinity, Object, Date, Uint8Array, NaN, Promise, TextDecoder,
    performance: { now: () => clock }, localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = v; }, removeItem: (k) => delete store[k] },
    setTimeout: (f) => timers.push(f), setInterval: () => 0, navigator: {}, externalSensors: [], _sensorHealth: {}, HTTP_URL: '',
    document: { getElementById: () => null }, showToast: (t) => toasts.push(t), sessionEvent: (t) => events.push(t), sensorTick() {}, ensureSensorStreamLoop() {},
    fetch: (u, o) => { const b = JSON.parse(o.body); sent.push(b); return Promise.resolve(); }, updateSensorValue() {}, addSensorToSidebar() {},
    emgCalibration: { currentNorm: 0, smoothNorm: 0 } };
ctx.window = ctx; vm.createContext(ctx);
vm.runInContext(cut('const BAND_CH = 12;', 'function bandEnsureRows') + cut('window.armbandCalibrate = (kind)', '// WITMOTION SERIAL LOGIC') + cut('window.witmotionData =', '// WitMotion plugged back in') + '\nObject.assign(window,{bandParseLine,bandProcess,bandBatteryTick,gestClassify,readWitMotionSerialLoop});', ctx);

(async () => {
    const mine = [], gmine = [], emine = [];
    const B = new S.Band({ payload: (p) => mine.push(p), gesture: (c) => gmine.push({ name: c.name, index: c.index, conf: +c.conf.toFixed(2) }), event: (n) => emine.push(n), save() {} }, {}, () => clock);
    const T = ctx.armband; T.connected = true; T.lines = 1;
    for (const l of ["{'id': 'SICHIRAYBand', 'data': [1,2,3,4,5,6,7,8,9,10,11,12]}", '1 2 3', '[1,2]', 'x', '1,2,3,4,5,6,7,8,9,10,11,12', '-1 2.5 3 4 5 6 7 8 9 10 11 12 13'])
        same('parse', S.parseLine(l), ctx.bandParseLine(l));
    const run = (sec, act, drift = 0) => {
        for (let n = 0; n < sec * 92; n++) {
            clock += 1000 / 92;
            const v = Array.from({ length: 12 }, (_, i) => Math.round(5000 + 60 * i + drift * n / 92 + act(i, n / 92) + (rnd() - 0.5) * 30 + (rnd() < 0.005 ? -3000 : 0)));
            ctx.bandProcess(v); B.process(v);
            const p = ctx._latestSensorPayload, q = mine[mine.length - 1];
            for (const k in q) same(k, q[k], p[k]);
            same('total', B.total, T.total); for (let i = 0; i < 12; i++) same('norm', B.norm[i], T.norm[i]);
            same('gesture', B.g.current.index, ctx.armbandGestures.current.index);
            if (n % 92 === 0) { ctx.bandBatteryTick(); B.batteryTick(); same('low', B.batt.low, ctx.armbandBattery.low); same('used', B.batt.usedS, ctx.armbandBattery.usedS); }
        }
    };
    const rest = () => 0, fist = (i) => 400 * Math.exp(-((i - 3) ** 2) / 3), open = (i) => 350 * Math.exp(-((i - 9) ** 2) / 2);
    const fire = () => { timers.splice(0).forEach((f) => f()); };
    run(3, rest); run(2, fist); run(2, rest);                                        // not calibrated
    ctx.armbandCalibrate('rest'); B.startCollect(); run(1, rest); fire(); B.finishCollect('rest');
    ctx.armbandCalibrate('max'); B.startCollect(); run(2, (i) => 1.3 * (fist(i) + open(i))); fire(); B.finishCollect('max');
    same('rest cal', B.rest, T.rest); same('max cal', B.max, T.max);
    run(2, rest); ctx.armbandOrient(); B.orienting = []; run(2, fist); fire(); B.finishOrient(); same('flexAngle', B.flexAngle, T.flexAngle);
    const G = ctx.armbandGestures;
    for (const [name, f] of [['fist', fist], ['open hand', open]]) {
        G.rec = { name, start: clock + 1500, until: clock + 4500, samples: [] }; B.train(name); run(5, f); run(1, rest);
    }
    same('order', B.g.order, G.order); same('data', B.g.data, G.data); same('reject', B.g.reject, G.reject);
    run(2, fist); run(1, rest); run(2, open); run(1, rest); run(2, (i) => (i % 2 ? 500 : 0)); run(2, rest);
    const gt = sent.filter((x) => x.type === 'band_gesture').map((x) => x.payload), gm = gmine.map((g) => ({ ...g, name: g.name.replace(/\s+/g, '_') }));
    same('gesture messages', gm, gt);
    run(90, rest, -12);                                                              // battery running down
    const seen = [...new Set(gm.map((g) => g.name))];
    // WitMotion: valid packets, noise, bad checksum, random chunks
    const bytes = [];
    for (let n = 0; n < 600; n++) {
        const p = [0x55, 0x51 + (n % 3)]; for (let k = 0; k < 8; k++) p.push(Math.floor(rnd() * 256));
        p.push((p.reduce((a, x) => a + x, 0) + (rnd() < 0.1 ? 1 : 0)) & 255); bytes.push(...p);
        if (rnd() < 0.2) bytes.push(0x55, Math.floor(rnd() * 256));
    }
    const chunks = []; for (let i = 0; i < bytes.length;) { const n = 1 + Math.floor(rnd() * 60); chunks.push(Uint8Array.from(bytes.slice(i, i + n))); i += n; }
    const w = new S.Wit(() => {}); let i = 0;
    const cmp = () => { for (const k in w.d) same('wit ' + k, w.d[k], ctx.witmotionData[k]); };
    await ctx.readWitMotionSerialLoop({ close: async () => {}, readable: { getReader: () => ({ releaseLock() {}, read: async () => {
        if (i) { w.push(Buffer.from(chunks[i - 1])); cmp(); }
        return i < chunks.length ? { value: chunks[i++], done: false } : { done: true }; } }) } });
    console.log(`compared ${compared} values, different ${failed}, max difference ${worst}`);
    console.log('gestures seen:', seen.join(', '), '| battery low:', B.batt.low, '| wit packets:', w.packets);
    process.exit(failed ? 1 : 0);
})();
