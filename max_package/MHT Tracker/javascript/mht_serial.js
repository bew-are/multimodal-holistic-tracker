// ---------------------------------------------------------------------------
// MHT serial sensors without the browser: armband (12 channels) and WitMotion.
// The calculations are those of tracker.html (bandParseLine, bandProcess,
// bandFeatures, gest*, battery watch, WitMotion packets); tools/check_serial_formulas.js
// runs both on the same data. No npm library: the port is configured with stty.
// Calibration and gestures: ~/Library/Application Support/MHT/serial_state.json
// ---------------------------------------------------------------------------
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process');
const { performance } = require('perf_hooks');

const BAND_CH = 12, BAND_STEP = 360 / BAND_CH;
const GEST_K = 5, GEST_WIN_MS = 100, GEST_REST = 0.06, GEST_STABLE = 3;
const is12 = (v) => (Array.isArray(v) && v.length === BAND_CH ? v : null);
const medianOf = (a) => { const s = a.slice().sort((p, q) => p - q); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : NaN; };

function parseLine(line) {
    const br = line.match(/\[([^\]]*)\]/);
    const nums = ((br ? br[1] : line).match(/-?\d+(?:\.\d+)?/g) || []).map(Number);
    if (br ? nums.length < BAND_CH : nums.length !== BAND_CH) return null;
    return nums.slice(0, BAND_CH);
}

// ---------------------------------------------------------------- armband
class Band {
    // cb: { payload(obj), gesture({name,index,conf}), event(name, ...values), save() }
    constructor(cb, state = {}, now = () => performance.now()) {
        this.cb = cb; this.now = now; this.lines = 0;
        this.rest = is12(state.rest); this.max = is12(state.max);
        this.flexAngle = Number.isFinite(state.flexAngle) ? state.flexAngle : null;
        this.peak = new Array(BAND_CH).fill(300);
        this.env = new Array(BAND_CH).fill(0); this.norm = new Array(BAND_CH).fill(0);
        this.filt = new Array(BAND_CH).fill(0); this.total = 0;
        this.feat = { angle: 0, focus: 0, flex: 0, ext: 0, balance: 0, cocon: 0, onset: 0 };
        this.slowTotal = 0; this.lastOnset = 0; this.collect = null; this.orienting = null;
        this.g = { order: [], data: {}, on: state.gestOn !== false, rec: null, win: { sum: new Array(BAND_CH).fill(0), total: 0, n: 0, t: 0 },
            cand: null, candN: 0, current: { name: 'rest', index: 0, conf: 1 }, reject: Infinity, lastSent: 0 };
        if (state.gestures && Array.isArray(state.gestures.order) && state.gestures.data)
            state.gestures.order.forEach((n) => { if (Array.isArray(state.gestures.data[n])) { this.g.order.push(n); this.g.data[n] = state.gestures.data[n]; } });
        this.updateReject();
        const b = state.batt || {};
        this.batt = { usedS: b.usedS || 0, chargedAt: b.chargedAt || null, autonomyS: b.autonomyS || null, runs: b.runs || [], lvl: [], ref: null, low: false, lowAt: 0, lastPkt: 0, silent: false };
        this.opened();
    }
    opened() { this.hist = Array.from({ length: BAND_CH }, () => []); this.autoRest = null; this.autoN = 0; this.lvlSum = 0; this.lvlN = 0; this.lines = 0; }
    state() {
        const b = this.batt;
        return { rest: this.rest, max: this.max, flexAngle: this.flexAngle, gestOn: this.g.on, gestures: { order: this.g.order, data: this.g.data },
            batt: { usedS: b.usedS, chargedAt: b.chargedAt, autonomyS: b.autonomyS, runs: b.runs } };
    }
    process(vals) {
        this.lines++;
        for (let i = 0; i < BAND_CH; i++) {
            const h = this.hist[i]; h.push(vals[i]); if (h.length > 5) h.shift();
            const s = h.slice().sort((p, q) => p - q); this.filt[i] = s[s.length >> 1];
        }
        { const s = this.filt.slice().sort((p, q) => p - q); this.lvlSum += (s[5] + s[6]) / 2; this.lvlN++; }
        let rest = this.rest;
        if (!rest) {
            if (!this.autoRest || this.autoN < 92) {
                this.autoRest = this.autoRest || new Array(BAND_CH).fill(0);
                for (let i = 0; i < BAND_CH; i++) this.autoRest[i] += (this.filt[i] - this.autoRest[i]) / (this.autoN + 1);
                this.autoN++;
            }
            rest = this.autoRest;
        }
        const d = this.filt.map((x, i) => x - rest[i]), common = d.slice().sort((p, q) => p - q), cm = (common[5] + common[6]) / 2;
        let sum = 0;
        for (let i = 0; i < BAND_CH; i++) {
            const dev = Math.abs(d[i] - cm);
            this.env[i] += 0.3 * (dev - this.env[i]);
            let n;
            if (this.rest && this.max) n = this.env[i] / Math.max(20, this.max[i]);
            else { this.peak[i] = Math.max(300, this.peak[i] * 0.99995, this.env[i]); n = this.env[i] / this.peak[i]; }
            this.norm[i] = Math.max(0, Math.min(1, n)); sum += this.norm[i];
        }
        this.total = this.total * 0.7 + (sum / BAND_CH) * 0.3;
        if (this.collect) this.collect.push({ filt: this.filt.slice(), env: this.env.slice() });
        if (this.orienting) this.orienting.push(this.norm.slice());
        this.features(); this.gestFeed();
        const p = {}, F = this.feat;
        for (let i = 0; i < BAND_CH; i++) p['Band_' + (i + 1)] = +this.norm[i].toFixed(3);
        Object.assign(p, { Band_Total: +this.total.toFixed(3), Band_Angle: +F.angle.toFixed(1), Band_Focus: +F.focus.toFixed(3), Band_Flex: +F.flex.toFixed(3),
            Band_Ext: +F.ext.toFixed(3), Band_Balance: +F.balance.toFixed(3), Band_CoContraction: +F.cocon.toFixed(3), Band_Onset: +F.onset.toFixed(3) });
        this.cb.payload(p);
    }
    features() {
        const ref = this.flexAngle === null ? 0 : this.flexAngle;
        let x = 0, y = 0, s = 0, fw = 0, fs_ = 0, ew = 0, es = 0;
        for (let i = 0; i < BAND_CH; i++) {
            const a = (i * BAND_STEP - ref) * Math.PI / 180, n = this.norm[i], c = Math.cos(a);
            x += n * Math.cos(a); y += n * Math.sin(a); s += n;
            if (c > 0) { fw += c; fs_ += c * n; } else if (c < 0) { ew += -c; es += -c * n; }
        }
        const F = this.feat, k = 0.25, flex = fw ? fs_ / fw : 0, ext = ew ? es / ew : 0, focus = s > 0.05 ? Math.hypot(x, y) / s : 0;
        F.flex += k * (flex - F.flex); F.ext += k * (ext - F.ext); F.focus += k * (focus - F.focus);
        F.balance = (F.flex - F.ext) / Math.max(0.05, F.flex + F.ext);
        const effort = Math.min(1, Math.max(F.flex, F.ext) / 0.25);
        F.cocon += k * ((2 * Math.min(F.flex, F.ext) / Math.max(0.05, F.flex + F.ext)) * effort - F.cocon);
        if (s > 0.05) {
            let ang = Math.atan2(y, x) * 180 / Math.PI; if (ang < 0) ang += 360;
            let d = ang - F.angle; if (d > 180) d -= 360; if (d < -180) d += 360;
            F.angle = (F.angle + k * d + 360) % 360;
        }
        const now = this.now();
        this.slowTotal += 0.03 * (this.total - this.slowTotal);
        const rise = this.total - this.slowTotal;
        if (rise > 0.08 && this.total > 0.12 && now - this.lastOnset > 150) { this.lastOnset = now; F.onset = Math.min(1, rise * 4); }
        else if (now - this.lastOnset > 80) F.onset = 0;
    }
    // ---- gestures
    static fingerprint(mean, total) { const avg = mean.reduce((a, v) => a + v, 0) / BAND_CH; return [...mean.map((v) => 0.5 * v / Math.max(avg, 0.02)), 3 * total]; }
    static dist(a, b) { let s = 0; for (let i = 0; i < a.length; i++) { const d = a[i] - b[i]; s += d * d; } return Math.sqrt(s); }
    updateReject() {
        const nn = [], g = this.g;
        g.order.forEach((n) => {
            const S = g.data[n];
            for (let i = 0; i < S.length; i += Math.max(1, Math.floor(S.length / 15))) {
                let best = Infinity;
                for (let j = 0; j < S.length; j++) if (j !== i) best = Math.min(best, Band.dist(S[i], S[j]));
                if (isFinite(best)) nn.push(best);
            }
        });
        nn.sort((a, b) => a - b);
        g.reject = nn.length ? Math.max(0.6, 3 * nn[Math.floor(nn.length / 2)]) : Infinity;
    }
    classify(fp, total) {
        const g = this.g;
        if (total < GEST_REST) return { name: 'rest', index: 0, conf: 1 };
        const all = [];
        g.order.forEach((n, gi) => g.data[n].forEach((s) => all.push([Band.dist(fp, s), gi])));
        if (!all.length) return null;
        all.sort((a, b) => a[0] - b[0]);
        const top = all.slice(0, GEST_K), votes = {};
        top.forEach(([, gi]) => { votes[gi] = (votes[gi] || 0) + 1; });
        const gi = +Object.keys(votes).sort((a, b) => votes[b] - votes[a])[0];
        if (top[0][0] > g.reject) return { name: 'unknown', index: -1, conf: 0 };
        return { name: g.order[gi], index: gi + 1, conf: votes[gi] / top.length };
    }
    gestSend(force) {
        const g = this.g, now = this.now();
        if (!force && now - g.lastSent < 500) return;
        g.lastSent = now; this.cb.gesture(g.current);
    }
    gestFeed() {
        const g = this.g, w = g.win, now = this.now();
        for (let i = 0; i < BAND_CH; i++) w.sum[i] += this.norm[i];
        w.total += this.total; w.n++;
        if (!w.t) w.t = now;
        if (now - w.t < GEST_WIN_MS) return;
        const mean = w.sum.map((v) => v / w.n), total = w.total / w.n;
        w.sum.fill(0); w.total = 0; w.n = 0; w.t = now;
        const fp = Band.fingerprint(mean, total);
        if (g.rec) {
            if (now >= g.rec.start && total >= GEST_REST) g.rec.samples.push(fp);
            if (now >= g.rec.until) this.finishTraining();
            return;
        }
        if (!g.on || !g.order.length) return;
        const r = this.classify(fp, total);
        if (!r) return;
        if (g.cand && g.cand.index === r.index) g.candN++; else { g.cand = r; g.candN = 1; }
        if (g.candN >= GEST_STABLE && r.index !== g.current.index) { g.current = r; this.gestSend(true); }
        else { if (r.index === g.current.index) g.current.conf = g.current.conf * 0.7 + r.conf * 0.3; this.gestSend(false); }
    }
    train(name) {
        if (!(this.rest && this.max)) return this.cb.event('error', 'calibrate_first_rest_and_max');
        if (!name || /^(rest|unknown)$/i.test(name)) return this.cb.event('error', 'bad_gesture_name');
        if (this.g.rec) return;
        const now = this.now();
        this.g.rec = { name, start: now + 1500, until: now + 4500, samples: [] };
        this.cb.event('training', name, 'hold_3s_after_1.5s');
    }
    finishTraining() {
        const g = this.g, r = g.rec; g.rec = null;
        if (r.samples.length < 8) return this.cb.event('error', 'too_little_activity', r.name);
        if (!g.data[r.name]) { g.data[r.name] = []; g.order.push(r.name); }
        g.data[r.name].push(...r.samples);
        if (g.data[r.name].length > 300) g.data[r.name] = g.data[r.name].slice(-300);
        this.updateReject(); this.cb.save(); this.cb.event('learned', r.name, g.order.indexOf(r.name) + 1, g.data[r.name].length);
    }
    merge(j) {
        j.order.forEach((n) => { if (!Array.isArray(j.data[n])) return; if (!this.g.data[n]) { this.g.data[n] = []; this.g.order.push(n); } this.g.data[n].push(...j.data[n]); });
        this.updateReject(); this.cb.save();
    }
    // ---- calibration
    startCollect() { this.collect = []; }
    finishCollect(kind) {
        const s = this.collect; this.collect = null;
        if (!s || s.length < 5) return this.cb.event('error', 'no_data');
        if (kind === 'rest') {
            this.rest = Array.from({ length: BAND_CH }, (_, i) => s.reduce((a, r) => a + r.filt[i], 0) / s.length);
            this.env.fill(0);
            if (!this.max) this.max = this.peak.slice();
        } else this.max = Array.from({ length: BAND_CH }, (_, i) => Math.max(20, ...s.map((r) => r.env[i])));
        this.cb.save(); this.cb.event('calibrated', kind);
    }
    calibrate(kind) { if (this.collect) return; this.startCollect(); this.cb.event('calibrating', kind, kind === 'rest' ? 1 : 2); setTimeout(() => this.finishCollect(kind), kind === 'rest' ? 1000 : 2000); }
    resetCalibration() { this.rest = null; this.max = null; this.peak.fill(300); this.autoRest = null; this.autoN = 0; this.cb.save(); this.cb.event('calibration_cleared'); }
    finishOrient() {
        const s = this.orienting; this.orienting = null;
        if (!s || s.length < 5) return this.cb.event('error', 'no_data');
        let x = 0, y = 0;
        s.forEach((r) => r.forEach((n, i) => { const a = i * BAND_STEP * Math.PI / 180; x += n * Math.cos(a); y += n * Math.sin(a); }));
        if (Math.hypot(x, y) < 1e-3) return this.cb.event('error', 'no_clear_activation');
        let ang = Math.atan2(y, x) * 180 / Math.PI; if (ang < 0) ang += 360;
        this.flexAngle = ang; this.cb.save(); this.cb.event('oriented', +ang.toFixed(1));
    }
    orient() { if (this.orienting) return; this.orienting = []; this.cb.event('orienting', 2); setTimeout(() => this.finishOrient(), 2000); }
    // ---- battery watch, once a second while connected
    batteryTick() {
        const s = this.batt, now = this.now();
        if (this.lvlN > 0) {
            const v = this.lvlSum / this.lvlN; this.lvlSum = 0; this.lvlN = 0;
            if (s.silent) { s.silent = false; s.lvl = []; s.ref = null; s.low = false; }
            s.lastPkt = now; s.usedS += 1;
            s.lvl.push(v); if (s.lvl.length > 180) s.lvl.shift();
            if (s.ref === null && s.lvl.length >= 60) s.ref = medianOf(s.lvl.slice(0, 60));
            if (s.usedS % 10 === 0) this.cb.save();
            if (!s.low && s.lvl.length >= 60) {
                const last = s.lvl.slice(-60), q = [0, 15, 30, 45].map((k) => medianOf(last.slice(k, k + 15))), z = medianOf(last.slice(-30));
                const steady = q[0] - q[1] >= 50 && q[1] - q[2] >= 50 && q[2] - q[3] >= 50 && q[0] - q[3] >= 250;
                if (steady || (s.ref !== null && s.ref - z >= 500)) { s.low = true; s.lowAt = now; this.cb.event('battery_low', s.usedS); }
            }
        } else if (s.lastPkt && !s.silent && now - s.lastPkt > 10000) {
            s.silent = true;
            if (s.low && now - s.lowAt < 600000 && s.usedS > 600) {
                s.runs.push(s.usedS); if (s.runs.length > 5) s.runs.shift();
                s.autonomyS = Math.round(s.runs.reduce((x, y) => x + y, 0) / s.runs.length);
                this.cb.save(); this.cb.event('battery_empty', s.usedS);
            } else this.cb.event('silent', 'armband');
        }
    }
    charged() { Object.assign(this.batt, { usedS: 0, chargedAt: Date.now(), low: false, lvl: [], ref: null }); this.cb.save(); this.cb.event('charged'); }
}

// ---------------------------------------------------------------- WitMotion (0x55 packets, 11 bytes)
class Wit {
    constructor(onAngle) { this.onAngle = onAngle; this.buf = Buffer.alloc(0); this.packets = 0; this.d = { roll: 0, pitch: 0, yaw: 0, gx: 0, gy: 0, gz: 0, ax: 0, ay: 0, az: 0 }; }
    push(chunk) {
        const b = this.buf = Buffer.concat([this.buf, chunk]);
        let i = 0;
        while (i + 11 <= b.length) {
            if (b[i] === 0x55) {
                let sum = 0; for (let k = 0; k < 10; k++) sum = (sum + b[i + k]) & 0xFF;
                if (sum === b[i + 10]) {
                    const v = (o) => b.readInt16LE(i + o) / 32768.0, D = this.d, t = b[i + 1];
                    if (t >= 0x51 && t <= 0x53) this.packets++;
                    if (t === 0x51) { D.ax = v(2) * 16.0; D.ay = v(4) * 16.0; D.az = v(6) * 16.0; }
                    else if (t === 0x52) { D.gx = v(2) * 2000.0; D.gy = v(4) * 2000.0; D.gz = v(6) * 2000.0; }
                    else if (t === 0x53) {
                        D.roll = parseFloat((v(2) * 180.0).toFixed(2)); D.pitch = parseFloat((v(4) * 180.0).toFixed(2)); D.yaw = parseFloat((v(6) * 180.0).toFixed(2));
                        this.onAngle(D);
                    }
                    i += 11; continue;
                }
            }
            i++;
        }
        if (i > 0) this.buf = b.subarray(i);
    }
}
const witPayload = (d) => ({ Wit_Roll: d.roll, Wit_Pitch: d.pitch, Wit_Yaw: d.yaw, Wit_Gx: d.gx, Wit_Gy: d.gy, Wit_Gz: d.gz });

// ---------------------------------------------------------------- ports
// The descriptor stays open between stty and cat, so macOS keeps the speed.
function openPort(dev, onData, onClose) {
    const c = spawn('/bin/sh', ['-c', 'exec 3<"$1" && stty 115200 raw -echo clocal <&3 && exec cat <&3', 'sh', dev]);
    let err = '';
    c.stdout.on('data', onData); c.stderr.on('data', (d) => { err += d; });
    c.on('error', (e) => { err += e.message; }); c.on('close', () => onClose(err.trim()));
    return c;
}
const listPorts = () => fs.readdirSync('/dev').filter((n) => /^cu\.(usb|wch|SLAB)/i.test(n)).map((n) => '/dev/' + n);

// post(type, payload): to the bridge; out(...): to Max ("serial ...")
function createSerial({ post, out, stateFile, onBand, onWit }) {
    stateFile = stateFile || process.env.MHT_SERIAL_STATE || path.join(os.homedir(), 'Library', 'Application Support', 'MHT', 'serial_state.json');
    let state = {};
    if (fs.existsSync(stateFile)) {
        try { state = JSON.parse(fs.readFileSync(stateFile, 'utf8')); }
        catch (e) { try { fs.copyFileSync(stateFile, stateFile + '.unreadable'); } catch (_) {} out('error', 'state_unreadable_copy_kept'); }
    }
    let latest = {}, dirty = false, lastBody = '', lastSent = 0, lastWit = 0;
    const save = () => {
        try { fs.mkdirSync(path.dirname(stateFile), { recursive: true }); fs.writeFileSync(stateFile + '.tmp', JSON.stringify(band.state())); fs.renameSync(stateFile + '.tmp', stateFile); }
        catch (e) { out('error', 'save_failed', e.code || e.message); }
    };
    const band = new Band({
        payload: (p) => { if (onBand) onBand(band.total); Object.assign(latest, p); dirty = true; },
        gesture: (c) => {
            latest.Band_Gesture = c.index; latest.Band_GestureConf = +c.conf.toFixed(2); dirty = true;
            post('band_gesture', { name: c.name.replace(/\s+/g, '_'), index: c.index, conf: +c.conf.toFixed(2) });
        },
        event: (...a) => out(...a), save: () => save()
    }, state);
    // like the tracker: at most every 33 ms, only when changed, plus a heartbeat once a second -
    // but not when no new sample has arrived, so Max never receives a stale value as if it were live
    const t1 = setInterval(() => {
        if (!dirty) return;
        const body = JSON.stringify(latest), now = performance.now();
        dirty = false;
        if (body === lastBody && now - lastSent < 1000) return;
        lastBody = body; lastSent = now; post('sensors', JSON.parse(body));
    }, 33);
    const t2 = setInterval(() => { if (ports.armband && ports.armband.ok) band.batteryTick(); }, 1000);
    const ports = {};          // kind -> { dev, child, ok }
    let sniffers = [];

    function feeder(kind) {
        if (kind === 'armband') {
            let buf = '';
            return (d, p) => {
                buf += d.toString('latin1'); let nl;
                while ((nl = buf.search(/[\r\n]/)) >= 0) {
                    const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
                    const v = line.trim() ? parseLine(line) : null;
                    if (v) { if (!p.ok) { p.ok = true; out('connected', 'armband', p.dev); } band.process(v); }
                }
                if (buf.length > 4096) buf = buf.slice(-1024);
            };
        }
        const w = new Wit((d) => { if (onWit) onWit(d); if (Date.now() - lastWit > 40) { lastWit = Date.now(); post('sensors', witPayload(d)); } });
        return (d, p) => { w.push(d); if (!p.ok && w.packets) { p.ok = true; out('connected', 'wit', p.dev); } };
    }
    function connect(kind, dev) {
        if (ports[kind]) { out('error', kind, 'already_open'); return; }
        const p = ports[kind] = { dev, ok: false, child: null }, feed = feeder(kind);
        if (kind === 'armband') band.opened();
        p.child = openPort(dev, (d) => feed(d, p), (err) => {
            if (ports[kind] !== p) return;
            delete ports[kind];
            out(p.ok ? 'lost' : 'error', kind, dev, ...(err ? [err.slice(0, 120)] : []));
            if (p.ok && !p.manual) waitBack(kind, dev);
        });
        setTimeout(() => { if (ports[kind] === p && !p.ok) out('error', kind, 'no_readable_data', dev); }, 3000);
    }
    const waiting = {};
    function waitBack(kind, dev) {
        clearInterval(waiting[kind]);
        waiting[kind] = setInterval(() => { if (fs.existsSync(dev)) { clearInterval(waiting[kind]); delete waiting[kind]; if (!ports[kind]) connect(kind, dev); } }, 1000);
    }
    // open each USB serial port for up to 3 s and recognise the device from its data
    function detect() {
        const busy = Object.values(ports).map((p) => p.dev), devs = listPorts().filter((d) => !busy.includes(d));
        if (!devs.length) { out('error', 'no_usb_serial_port'); return; }
        devs.forEach((dev) => {
            let text = '', kind = null; const w = new Wit(() => {});
            const c = openPort(dev, (d) => {
                if (kind) return;
                text = (text + d.toString('latin1')).slice(-4096); w.push(d);
                const full = text.split(/[\r\n]+/).slice(1, -1);
                if (w.packets >= 3) kind = 'wit'; else if (full.filter((l) => parseLine(l)).length >= 3) kind = 'armband';
                if (kind) c.kill();
            }, (err) => {
                clearTimeout(tm); sniffers = sniffers.filter((x) => x !== c);
                if (c.cancelled) return;
                if (kind && !ports[kind]) connect(kind, dev); else if (!kind) out('unknown', dev, ...(err ? [err.slice(0, 120)] : []));
            });
            const tm = setTimeout(() => c.kill(), 3000);
            sniffers.push(c);
        });
    }
    function stop() {
        sniffers.forEach((c) => { c.cancelled = true; c.kill(); });
        Object.keys(waiting).forEach((k) => { clearInterval(waiting[k]); delete waiting[k]; });
        Object.entries(ports).forEach(([k, p]) => { p.manual = true; delete ports[k]; p.child.kill(); out('stopped', k); });
    }
    function serialCmd(cmd, a, b) {
        if (cmd === 'list') { const l = listPorts(); out('ports', ...(l.length ? l : ['none'])); }
        else if (cmd === 'start' && !a) detect();
        else if (cmd === 'start' && (a === 'armband' || a === 'wit') && b) connect(a, String(b));
        else if (cmd === 'stop') stop();
        else if (cmd === 'status') ['armband', 'wit'].forEach((k) => out('state', k, ports[k] ? (ports[k].ok ? 'connected' : 'opening') : 'off'));
        else out('error', 'use: serial list / start / start armband|wit PATH / stop / status');
    }
    function bandCmd(cmd, ...rest) {
        const name = rest.join(' ').trim(), live = () => { if (ports.armband && ports.armband.ok) return true; out('error', 'armband_not_connected'); return false; };
        const keep = () => { try { fs.copyFileSync(stateFile, stateFile + '.bak'); } catch (_) {} };
        if (cmd === 'rest' || cmd === 'max') { if (live()) band.calibrate(cmd); }
        else if (cmd === 'orient') { if (live()) band.orient(); }
        else if (cmd === 'reset') { keep(); band.resetCalibration(); }
        else if (cmd === 'charged') band.charged();
        else if (cmd === 'train') { if (live()) band.train(name); }
        else if (cmd === 'recognition') { band.g.on = !!Number(rest[0]); if (!band.g.on) { band.g.current = { name: 'rest', index: 0, conf: 1 }; band.gestSend(true); } save(); }
        else if (cmd === 'gestures') out('gestures', ...(band.g.order.length ? band.g.order.map((n, i) => `${i + 1}:${n.replace(/\s+/g, '_')}:${band.g.data[n].length}`) : ['none']));
        else if (cmd === 'forget') {
            if (!band.g.data[name]) { out('error', 'no_such_gesture', name); return; }
            keep(); delete band.g.data[name]; band.g.order = band.g.order.filter((n) => n !== name); band.updateReject(); save(); out('forgot', name);
        }
        else if (cmd === 'import') {
            try { const j = JSON.parse(fs.readFileSync(name, 'utf8')); if (j.format !== 'mht-band-gestures' || !Array.isArray(j.order) || !j.data) throw new Error('not_a_gestures_file'); keep(); band.merge(j); out('imported', j.order.length); }
            catch (e) { out('error', 'import', e.message); }
        }
        else if (cmd === 'export') {
            try { fs.writeFileSync(name, JSON.stringify({ format: 'mht-band-gestures', version: 1, order: band.g.order, data: band.g.data }), { flag: 'wx' }); out('exported', name); }
            catch (e) { out('error', 'export', e.message); }
        }
        else out('error', 'use: band rest / max / orient / reset / charged / train NAME / gestures / forget NAME / recognition 0|1 / import FILE / export FILE');
    }
    return { serialCmd, bandCmd, stop, close: () => { stop(); clearInterval(t1); clearInterval(t2); }, band };
}

module.exports = { Band, Wit, witPayload, parseLine, createSerial };
