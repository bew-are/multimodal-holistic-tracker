// ---------------------------------------------------------------------------
// MHT Tracker - Max object [mht]  (prototype)
//
// Loaded by [node.script mht_object.js] inside the abstraction mht.maxpat.
// It does not copy the bridge: it finds the MHT folder (the one that holds
// mht_bridge_max.js, node_modules and the tracker page) and runs that bridge,
// so the object always uses the same code as the rest of the project.
//
// Messages added on top of the bridge:
//   open          open the tracker in Google Chrome (camera, Bluetooth, Web Serial)
//   url           output "url <tracker address>" (used by the jweb view)
//   status        output "bridge <insideMax> <port> <version>" from /bridge/status
//
// Environment (testing only): MHT_PORT (default 8081), MHT_ROOT (MHT folder).
// The tracker page always talks to port 8081, so another port is for tests only.
// ---------------------------------------------------------------------------
const path = require('path');
const fs = require('fs');
const http = require('http');

let maxApi = null;
try { maxApi = require('max-api'); } catch (_) { maxApi = null; }
const post = (...a) => { if (maxApi) { const p = maxApi.post(...a); if (p && p.catch) p.catch(() => {}); } else console.log(...a); };
const out = (...a) => { if (maxApi) { const p = maxApi.outlet(...a); if (p && p.catch) p.catch(() => {}); } else console.log('[outlet]', ...a); };

// --- find the MHT folder: MHT_ROOT, else walk up from this file (symlinks resolved)
function findRoot() {
    if (process.env.MHT_ROOT && fs.existsSync(path.join(process.env.MHT_ROOT, 'mht_bridge_max.js'))) return process.env.MHT_ROOT;
    let d = fs.realpathSync(__dirname);
    for (let i = 0; i < 6; i++) {
        if (fs.existsSync(path.join(d, 'mht_bridge_max.js'))) return d;
        d = path.dirname(d);
    }
    // package copied into ~/Documents/Max 9/Packages: the MHT folder on this Mac (since 2 Dec 2026), else on the Mac mini share
    const home = process.env.HOME || '';
    for (const c of [path.join(home, 'Desktop', 'multimodal-holistic-tracker'), path.join(home, 'Desktop', 'MHT')]) {
        if (fs.existsSync(path.join(c, 'mht_bridge_max.js'))) return c;
    }
    return null;
}
const ROOT = findRoot();
if (!ROOT) {
    post('⚠️ [mht] MHT folder not found: keep the package inside the MHT folder (or link it from there), or set MHT_ROOT.');
    out('status', 'no_mht_folder');
    return;
}

process.env.MHT_PORT = process.env.MHT_PORT || '8081';
process.env.MHT_NO_BROWSER = '1';          // the object opens the tracker only when asked ("open")
const PORT = parseInt(process.env.MHT_PORT, 10);
const PAGE = 'tracker.html';
const TRACKER_URL = `http://localhost:${PORT}/` + encodeURIComponent(PAGE);

post(`[mht] MHT folder: ${ROOT}`);
require(path.join(ROOT, 'mht_bridge_max.js'));

function request(method, p, body) {
    return new Promise((ok) => {
        const data = body ? JSON.stringify(body) : null;
        const r = http.request({ host: '127.0.0.1', port: PORT, path: p, method, timeout: 3000,
            headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} }, (res) => {
            let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => { try { ok(JSON.parse(s)); } catch (_) { ok(null); } });
        });
        r.on('error', () => ok(null)); r.on('timeout', () => { r.destroy(); ok(null); });
        if (data) r.write(data);
        r.end();
    });
}

// ---- multimodal dialogue: camera engine x armband x audio x inertial sensors (mht_multimodal.js)
const multi = require('./mht_multimodal').createMultimodal({
    post: (type, payload) => request('POST', '/data', { type, payload }),
    say: (...v) => out('status', 'multimodal', ...v),
    clock: () => require('perf_hooks').performance.now()
});

// ---- camera engine without the browser (Python + MediaPipe): hands, body, face -> this bridge
const { spawn } = require('child_process');
const ENGINE = path.join(fs.realpathSync(__dirname), '..', 'python', 'mht_engine.py');
const MODELS = path.join(ROOT, 'vendor', 'models');
const ENGINE_PY = process.env.MHT_PYTHON_MP || path.join(process.env.HOME || '', '.venvs', 'mht-mediapipe', 'bin', 'python');
let engine = null;
// dynamics: "dyn SIDE amp V vel V spd V" -> metrics SIDE amp|vel|spd V (not in the bridge: the tracker does not send them).
// At most ~50 messages a second per value; skipped while Max has too many unconfirmed ones, as the bridge does.
let dynPending = 0; const dynLast = new Map();
function dynOut(t) {
    const now = Date.now();
    for (let k = 2; k + 1 < t.length; k += 2) {
        const v = Number(t[k + 1]), key = t[1] + t[k], p = dynLast.get(key);
        if (!Number.isFinite(v) || dynPending > 32 || (p && now - p.t < 20) || (p && p.v === v && now - p.t < 1000)) continue;
        dynLast.set(key, { v, t: now });
        if (!maxApi) { console.log('[outlet] metrics', t[1], t[k], v); continue; }
        const q = maxApi.outlet('metrics', t[1], t[k], v);
        if (q && q.then) { dynPending++; q.then(() => { dynPending--; }, () => { dynPending--; }); }
    }
}
function engineSend(line) {
    if (!engine) { post('[mht] the camera engine is not running: engine start first'); return; }
    engine.stdin.write(line + '\n');
}
function engineStart(opts) {
    if (engine) { post('[mht] camera engine already running'); return; }
    if (!fs.existsSync(ENGINE_PY)) { post(`⚠️ [mht] Python with MediaPipe not found: ${ENGINE_PY} (set MHT_PYTHON_MP)`); out('engine', 'error', 'no_python'); return; }
    const args = ['-u', ENGINE, '--models', MODELS, '--port', String(PORT), ...opts];
    engine = spawn(ENGINE_PY, args);
    engine.stdin.on('error', () => {});
    engine.on('error', (e) => { post(`[mht] camera engine: ${e.message}`); });
    post(`[mht] camera engine started (${opts.join(' ') || 'camera 0, hands pose face'})`);
    let buf = '';
    engine.stdout.on('data', (d) => {
        buf += d; let i;
        while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
            if (line.startsWith('mm ')) { try { multi.frame(JSON.parse(line.slice(3))); } catch (e) { post(`[mht] multimodal: ${e.message}`); } continue; }
            if (line.startsWith('dyn ')) { dynOut(line.split(' ')); continue; }
            if (line) out('engine', ...line.split(/\s+/).map((t) => (isNaN(t) ? t : Number(t))));
        }
    });
    engine.stderr.on('data', (d) => { const s = String(d).trim(); if (s && !/^(W0000|I0000|INFO:|WARNING: All log)/.test(s)) post(`[mht engine] ${s.slice(0, 300)}`); });
    engine.on('close', (code) => { out('engine', 'stopped', code === null ? -1 : code); engine = null; });
}
function engineStop() { if (engine) { engine.kill('SIGTERM'); } }
// ---- serial sensors without the browser: armband and WitMotion (mht_serial.js)
const serial = require('./mht_serial').createSerial({
    post: (type, payload) => request('POST', '/data', { type, payload }),
    out: (...v) => out('serial', ...v),
    onBand: (total) => multi.emg(total),
    onWit: (d) => multi.gyro('witmotion', d)
});
// ---- RPLIDAR (python/mht_lidar.py, standard library only): hands on a surface, feet on a platform.
// Its lines leave outlet 4 as "lidar touch|blob|release|count ..." and the state from outlet 5 as "lidar ...".
const LIDAR = path.join(fs.realpathSync(__dirname), '..', 'python', 'mht_lidar.py');
const LIDAR_DATA = new Set(['touch', 'blob', 'release', 'count']);
let lidar = null;
function lidarStart(opts) {
    if (lidar) { post('[mht] lidar already running'); return; }
    const py = fs.existsSync(ENGINE_PY) ? ENGINE_PY : '/usr/bin/python3';
    lidar = spawn(py, ['-u', LIDAR, ...opts]);
    lidar.stdin.on('error', () => {});
    lidar.on('error', (e) => { post(`[mht] lidar: ${e.message}`); });
    let buf = '';
    lidar.stdout.on('data', (d) => {
        buf += d; let i;
        while ((i = buf.indexOf('\n')) >= 0) {
            const t = buf.slice(0, i).trim().split(/\s+/); buf = buf.slice(i + 1);
            if (!t[0]) continue;
            const v = t.map((x) => (isNaN(x) || x.startsWith('0x') ? x : Number(x)));
            if (LIDAR_DATA.has(t[0])) out('lidar', ...v); else out('status', 'lidar', ...v);
            if (t[0] === 'error' || t[0] === 'port' || t[0] === 'info' || t[0] === 'calib' || t[0] === 'zone') post(`[mht] lidar ${t.join(' ')}`);
        }
    });
    lidar.stderr.on('data', (d) => { const s = String(d).trim(); if (s) post(`[mht lidar] ${s.slice(0, 300)}`); });
    lidar.on('close', (code) => { if (buf.trim()) post(`[mht] lidar ${buf.trim()}`); out('status', 'lidar', 'closed', code === null ? -1 : code); lidar = null; });
}
function lidarCmd(cmd, ...a) {
    if (cmd === 'start') {
        const opts = [];
        for (let k = 0; k < a.length; k++) {
            if (a[k] === 'baud') opts.push('--baud', String(a[++k]));
            else if (a[k] === 'preview') opts.push('--preview');
            else if (String(a[k]).startsWith('/dev/')) opts.push('--port', String(a[k]));
        }
        return lidarStart(opts);
    }
    if (cmd === 'stop') { if (lidar) lidar.stdin.write('quit\n'); return; }
    if (!lidar) { post('[mht] lidar not running: lidar start first'); return; }
    lidar.stdin.write([cmd, ...a].join(' ') + '\n');
}
function lidarStop() { if (lidar) { try { lidar.stdin.write('quit\n'); } catch (_) {} const p = lidar; setTimeout(() => { try { p.kill('SIGTERM'); } catch (_) {} }, 500); } }
function stopAll() { engineStop(); serial.stop(); lidarStop(); }
process.on('exit', stopAll);
['SIGTERM', 'SIGINT', 'SIGHUP'].forEach((s) => process.on(s, () => { stopAll(); process.exit(0); }));

if (maxApi) {
    // engine start [camera N] [parts hands pose face] [preview] [video FILE] [size W H] | engine stop
    // engine ref 0|1 (yellow reference point) | engine point X Y | engine point clear
    maxApi.addHandler('engine', (cmd, ...a) => {
        if (cmd === 'stop') return engineStop();
        if (cmd === 'ref') return engineSend(`ref ${Number(a[0]) ? 1 : 0}`);
        if (cmd === 'point') return engineSend(`point ${a.join(' ')}`);
        if (cmd !== 'start') { post('[mht] use: engine start [camera N] [parts hands pose face] [preview] [video FILE] [size W H] / engine stop / engine ref 0|1 / engine point X Y / engine point clear'); return; }
        const opts = [];
        for (let k = 0; k < a.length; k++) {
            if (a[k] === 'camera') opts.push('--camera', String(a[++k]));
            else if (a[k] === 'video') opts.push('--video', String(a[++k]));
            else if (a[k] === 'size') opts.push('--width', String(a[++k]), '--height', String(a[++k]));
            else if (a[k] === 'preview') opts.push('--preview');
            else if (a[k] === 'parts') { const ps = []; while (k + 1 < a.length && ['hands', 'pose', 'face'].includes(a[k + 1])) ps.push(a[++k]); if (ps.length) opts.push('--parts', ps.join(',')); }
        }
        engineStart(opts);
    });
    // serial list | start | start armband|wit PATH | stop | status        band rest | max | orient | train NAME | ...
    maxApi.addHandler('serial', serial.serialCmd);
    maxApi.addHandler('multimodal', multi.cmd);   // multimodal kinetic|sound|spatial|timbral|gyro 0|1 | arm | gyros | status | off
    maxApi.addHandler('band', serial.bandCmd);
    // lidar start [/dev/cu.xxx] [baud N] [preview] | stop | calib [S] | zone X0 Y0 X1 Y1 | zone learn [S] | zone clear
    // | preset hands|feet | param NAME V | rotate 0|90|180|270 | mirror 0|1 | status
    maxApi.addHandler('lidar', lidarCmd);
    // audio analysed in Max ([v8 mht_audio.js]): same message as the tracker, so ROUTING applies
    const AUDIO_KEYS = ['loudness', 'pitch', 'centroid', 'spread', 'skewness', 'kurtosis', 'rolloff', 'flatness', 'crest'];
    let audioBusy = 0;
    maxApi.addHandler('audio_frame', (...v) => {
        if (v.length !== 11 || !v.every(Number.isFinite)) return;
        multi.audio(v[9], v[10]);
        if (audioBusy > 4) return;
        audioBusy++;
        request('POST', '/data', { type: 'audio', payload: Object.fromEntries(AUDIO_KEYS.map((k, i) => [k, v[i]])) }).then(() => { audioBusy--; });
    });
    maxApi.addHandler('open', async () => {
        const r = await request('POST', '/open-in-chrome', { page: PAGE });
        if (!r || !r.ok) post('⚠️ [mht] could not open the tracker (is the bridge listening?)');
    });
    maxApi.addHandler('url', () => out('url', TRACKER_URL));
    maxApi.addHandler('status', async () => {
        const s = await request('GET', '/bridge/status');
        if (s) out('bridge', s.insideMax ? 1 : 0, s.port, s.version);
        else out('bridge', 'offline');
    });
}
