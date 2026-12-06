let max;
let isInsideMax = false;
let rawMax = null;
try {
    rawMax = require('max-api');
    isInsideMax = true;
} catch (e) {
    rawMax = null;
}

// ---------------------------------------------------------------------------
// FIX TIMEOUT: max.outlet / max.post restituiscono una Promise che viene
// rifiutata ("Max API Message Request timed out") se Max non conferma in
// tempo. Una Promise rifiutata e non gestita fa terminare il processo Node.
// Qui ogni chiamata viene resa "sicura": gli errori vengono contati e
// segnalati al massimo una volta ogni 5 secondi, senza far cadere il bridge.
// ---------------------------------------------------------------------------
let maxDropped = 0;
let lastDropReport = 0;
function onMaxError(err) {
    maxDropped++;
    const now = Date.now();
    if (now - lastDropReport > 5000) {
        lastDropReport = now;
        const msg = `⚠️ MHT Bridge: ${maxDropped} messages to Max dropped (timeout/queue full). Last: ${err && err.message ? err.message : err}`;
        console.error(msg);
        maxDropped = 0;
    }
}
function safeCall(fn, ctx) {
    return (...args) => {
        try {
            const p = fn.apply(ctx, args);
            if (p && typeof p.catch === 'function') p.catch(onMaxError);
            return p;
        } catch (err) {
            onMaxError(err);
        }
    };
}

if (rawMax) {
    max = {
        post: safeCall(rawMax.post, rawMax),
        outlet: safeCall(rawMax.outlet, rawMax),
        addHandler: rawMax.addHandler.bind(rawMax)
    };
    max.post("✅ MHT Bridge started inside Max (max-api active)");
} else {
    max = {
        post: console.log,
        outlet: () => {}
    };
    console.log("ℹ️ MHT Bridge started standalone (outside Max)");
}

// Rete di sicurezza: nessuna Promise rifiutata deve terminare il bridge.
process.on('unhandledRejection', (reason) => onMaxError(reason));
process.on('uncaughtException', (err) => {
    if (err && /Max API Message Request timed out/.test(err.message || '')) {
        onMaxError(err);
        return;
    }
    // Altri errori: comportamento originale (il processo termina)
    console.error('⚠️ MHT Bridge uncaughtException:', err);
    process.exit(1);
});

const modcache = require('./mht_modcache')(module);   // local copy of node_modules: fast start from a network folder
const express = require('express');
const cors = require('cors');
const { spawn, execSync } = require('child_process');
const path = require('path');
const http = require('http');

const app = express();
const PORT = parseInt(process.env.MHT_PORT || '8081', 10); // default 8081 (MHT_PORT only for testing)

// Free port 8081 only from stale copies of THIS bridge started from a terminal.
// Any other program on the port (e.g. the bridge running inside Max) is left alone:
// the server then reports "port busy" instead of killing it.
try {
    const pids = execSync(`lsof -ti tcp:${PORT} -sTCP:LISTEN 2>/dev/null`).toString().trim().split('\n').filter(Boolean);
    for (const p of pids) {
        const pidNum = parseInt(p, 10);
        if (!pidNum || pidNum === process.pid) continue;
        let cmd = '';
        try { cmd = execSync(`ps -p ${pidNum} -o command=`).toString(); } catch (_) {}
        if (/mht_bridge_max\.js/.test(cmd) && !/Max\.app/.test(cmd)) {
            try { process.kill(pidNum, 'SIGKILL'); } catch (_) {}
        }
    }
} catch (_) {}

app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.static(__dirname));

const f = (v) => parseFloat(v) || 0.0;

// Python used for the Luxonis OAK camera: MHT_PYTHON, else the first python3 found
const PYTHON_BIN = process.env.MHT_PYTHON || [
    '/Library/Frameworks/Python.framework/Versions/3.13/bin/python3',
    '/opt/homebrew/bin/python3', '/usr/local/bin/python3', '/usr/bin/python3'
].find(p => { try { return require('fs').existsSync(p); } catch (_) { return false; } }) || 'python3';

let luxonisProcess = null;

// ---- Open the tracker in Google Chrome (Web Bluetooth / Web Serial work only there) ----
const TRACKER_PAGE = 'tracker.html';
function chromeAppPath() {
    return ['/Applications/Google Chrome.app', path.join(process.env.HOME || '', 'Applications/Google Chrome.app')]
        .find(p => fs.existsSync(p));
}
// Reuses a tracker tab that is already open in Chrome (no duplicate camera tabs), else opens a new one.
function openInChrome(page) {
    if (process.platform !== 'darwin') return false;
    const url = `http://localhost:${PORT}/` + encodeURIComponent(page || TRACKER_PAGE).replace(/%2F/g, '/');
    const chrome = chromeAppPath();
    if (!chrome) { spawn('open', [url], { detached: true, stdio: 'ignore' }).unref(); return false; }
    const script = `
        set u to "${url}"
        tell application "Google Chrome"
            if it is running then
                repeat with w in windows
                    set i to 0
                    repeat with t in tabs of w
                        set i to i + 1
                        if URL of t starts with u then
                            set active tab index of w to i
                            set index of w to 1
                            activate
                            return "reused"
                        end if
                    end repeat
                end repeat
            end if
        end tell
        return "none"`;
    const p = spawn('osascript', ['-e', script]);
    let out = '';
    p.stdout.on('data', d => { out += d; });
    p.on('error', () => spawn('open', ['-a', chrome, url]));
    p.on('close', () => { if (!/reused/.test(out)) spawn('open', ['-a', chrome, url], { detached: true, stdio: 'ignore' }).unref(); });
    return true;
}
// Called by a tracker page opened in another browser (Zen, Firefox, Safari): hand it over to Chrome.
app.post('/open-in-chrome', (req, res) => {
    const origin = req.get('origin') || '';
    if (origin && !/^https?:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin) && origin !== 'null') return res.status(403).json({ ok: false });
    const page = String((req.body && req.body.page) || TRACKER_PAGE);
    if (!/^[\w .-]+\.html$/.test(page) || !fs.existsSync(path.join(__dirname, page))) return res.status(400).json({ ok: false });
    const chrome = openInChrome(page);
    res.json({ ok: true, chrome });
});

// Stato del bridge e di Max
// Bump when the tracker needs something new from the bridge: the tracker warns when Max runs an older one
const BRIDGE_VERSION = '2026-11-26a';
// Level of the audio that the sound patch sends to [send~ mht_rec_L] (peakamp~ in HOLISTIC-PARTICELLS, 4 per second)
const recLevel = { lastMsg: 0, lastSound: 0, peak: 0 };
app.get('/bridge/status', (req, res) => {
    const now = Date.now();
    res.json({ insideMax: isInsideMax, port: PORT, version: BRIDGE_VERSION, recDir: REC_DIR, flow: flow.last,
        recLevel: { msgAgoMs: recLevel.lastMsg ? now - recLevel.lastMsg : null, soundAgoMs: recLevel.lastSound ? now - recLevel.lastSound : null, peak: recLevel.peak } });
});

// ---- Max audio recording, started / stopped by REC in the tracker ----
// The patch has [route rec_audio] -> [sfrecord~ 2] fed by [receive~ mht_rec_L] [receive~ mht_rec_R].
// The WAV is only an intermediate file: it goes to a local temp folder (never stream audio to a
// network share) and, when REC stops, POST /mux puts it into the tracker's video and deletes it.
const REC_DIR = process.env.MHT_REC_DIR || path.join(require('os').tmpdir(), 'mht_rec');
const DOWNLOADS = path.join(require('os').homedir(), 'Downloads');
const FFMPEG = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'].find(p => { try { return require('fs').existsSync(p); } catch (_) { return false; } }) || 'ffmpeg';
const recName = (n) => { const s = String(n || ''); return /^mht_audio_[\w-]+\.wav$/.test(s) ? s : null; };

// The WAV is complete when Max has closed it: its size stops changing
async function waitWavDone(file, maxMs = 6000) {
    let last = -1, same = 0;
    for (let t = 0; t < maxMs; t += 200) {
        let size = -1;
        try { size = fs.statSync(file).size; } catch (_) {}
        if (size > 44 && size === last) { if (++same >= 2) return true; } else same = 0;
        last = size;
        await new Promise(r => setTimeout(r, 200));
    }
    return last > 44;
}
// Keep the WAV (moved to Downloads) when it cannot go into a video
function keepWav(file) {
    try { const dst = path.join(DOWNLOADS, path.basename(file)); fs.renameSync(file, dst); return dst; }
    catch (_) { try { const dst = path.join(DOWNLOADS, path.basename(file)); fs.copyFileSync(file, dst); fs.unlinkSync(file); return dst; } catch (__) { return file; } }
}

// POST /mux?name=mht_audio_....wav&offset=<ms>   body = the tracker's WebM video
// Returns the same video with the Max audio (Opus) added; offset = how much later the audio started.
app.post('/mux', async (req, res) => {
    const name = recName(req.query.name);
    if (!name) return res.status(400).json({ error: 'bad name' });
    const wav = path.join(REC_DIR, name);
    const stamp = name.replace(/^mht_audio_|\.wav$/g, '');
    const vin = path.join(REC_DIR, `in_${stamp}.webm`), vout = path.join(REC_DIR, `mht_video_${stamp}.webm`);
    const clean = () => { [vin, vout].forEach(f => { try { fs.unlinkSync(f); } catch (_) {} }); };
    try {
        fs.mkdirSync(REC_DIR, { recursive: true });
        await new Promise((ok, ko) => { const w = fs.createWriteStream(vin); req.pipe(w); w.on('finish', ok); w.on('error', ko); req.on('error', ko); });
        if (!(await waitWavDone(wav))) { clean(); return res.status(500).json({ error: 'no audio from Max (is DSP on and are the send~ mht_rec_L / mht_rec_R connected?)' }); }
        const off = Math.max(-2000, Math.min(2000, parseFloat(req.query.offset) || 0)) / 1000;
        const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', vin];
        if (off >= 0) args.push('-itsoffset', off.toFixed(3), '-i', wav); else args.push('-ss', (-off).toFixed(3), '-i', wav);
        args.push('-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'libopus', '-b:a', '192k', vout);
        const err = await new Promise((ok) => {
            let e = '';
            const p = spawn(FFMPEG, args);
            p.stderr.on('data', d => { e += d; });
            p.on('error', x => ok(x.message));
            p.on('close', code => ok(code === 0 ? null : (e.trim().split('\n').pop() || 'ffmpeg exit ' + code)));
        });
        if (err) { const kept = keepWav(wav); clean(); return res.status(500).json({ error: 'ffmpeg: ' + err, kept }); }
        res.setHeader('Content-Type', 'video/webm');
        // The WAV is also kept (Downloads) for the analysis: the tracker renames it after the session
        res.setHeader('X-MHT-Wav', path.basename(keepWav(wav)));
        res.sendFile(vout, () => { clean(); });
    } catch (e) {
        const kept = fs.existsSync(wav) ? keepWav(wav) : null;
        clean();
        res.status(500).json({ error: e.message, kept });
    }
});
// No video to put it in (e.g. Luxonis camera): keep the WAV in Downloads
app.post('/rec_audio/keep', async (req, res) => {
    const name = recName(req.query.name);
    if (!name) return res.status(400).json({ error: 'bad name' });
    const wav = path.join(REC_DIR, name);
    await waitWavDone(wav);
    res.json({ kept: fs.existsSync(wav) ? keepWav(wav) : null });
});
// POST /rec_audio/rename?name=mht_audio_....wav&to=mht_maxaudio_<subject>_<stamp>.wav  (both in Downloads)
app.post('/rec_audio/rename', async (req, res) => {
    const name = recName(req.query.name);
    const to = String(req.query.to || '');
    if (!name || !/^mht_maxaudio_[\w-]+\.wav$/.test(to)) return res.status(400).json({ error: 'bad name' });
    const src = path.join(DOWNLOADS, name), dst = path.join(DOWNLOADS, to);
    for (let t = 0; t < 15000 && !fs.existsSync(src); t += 250) await new Promise(r => setTimeout(r, 250));
    if (!fs.existsSync(src)) return res.status(404).json({ error: 'Max audio file not found' });
    try { fs.renameSync(src, dst); res.json({ file: to }); } catch (e) { res.status(500).json({ error: e.message }); }
});
function recAudio(payload) {
    if (payload.state === 'start') {
        const name = recName(payload.name);
        if (!name) return;
        try { fs.mkdirSync(REC_DIR, { recursive: true }); } catch (_) {}
        emit('rec_audio', 'Recording', 'open', path.join(REC_DIR, name));
        emit('rec_audio', 'Recording', 1);
    } else {
        emit('rec_audio', 'Recording', 0);
    }
}

// Verifica disponibilità hardware fotocamera Luxonis OAK via USB
// macOS: read the USB tree (a few ms, never blocks the bridge). OAK cameras use the Intel Movidius vendor id 0x03E7 (999).
// Elsewhere: ask depthai, without blocking.
const { exec } = require('child_process');
app.get('/luxonis/devices', (req, res) => {
    if (luxonisProcess) return res.json({ available: true, count: 1, running: true });
    if (process.platform === 'darwin') {
        exec('ioreg -r -c IOUSBHostDevice -l -w0', { maxBuffer: 8 * 1024 * 1024, timeout: 3000 }, (err, out) => {
            const s = String(out || '');
            const count = (s.match(/"idVendor" = 999\b/g) || []).length || (/Movidius|Luxonis|OAK-|Myriad/i.test(s) ? 1 : 0);
            res.json({ available: count > 0, count });
        });
        return;
    }
    exec(`"${PYTHON_BIN}" -c "import depthai as dai; print(len(dai.Device.getAllAvailableDevices()))"`, { timeout: 8000 }, (err, out) => {
        const count = parseInt(String(out || '').trim(), 10) || 0;
        res.json({ available: count > 0, count });
    });
});

// Proxy a bassa latenza per lo stream Luxonis OAK da porta 8090 a porta 8081
app.get('/video_feed', (req, res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, pre-check=0, post-check=0, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    const proxyReq = http.get('http://localhost:8090/video_feed', (proxyRes) => {
        if (proxyRes.socket) proxyRes.socket.setNoDelay(true);
        if (res.socket) res.socket.setNoDelay(true);
        res.writeHead(proxyRes.statusCode, proxyRes.headers);
        proxyRes.pipe(res);
    });
    proxyReq.setNoDelay(true);
    proxyReq.on('error', (err) => {
        if (!res.headersSent) {
            res.status(502).send('Luxonis stream unavailable');
        }
    });
    req.on('close', () => {
        proxyReq.destroy();
    });
});

// ROUTE PER AVVIARE / FERMARE LA LUXONIS VIA PYTHON DA SITO WEB
app.post('/luxonis/start', async (req, res) => {
    if (luxonisProcess) {
        return res.json({ success: true, status: 'already_running' });
    }

    try {
        execSync('pkill -f luxonis_uvc.py 2>/dev/null || true');
    } catch (e) {}

    const scriptPath = path.join(__dirname, 'luxonis_uvc.py');
    const pythonBin = PYTHON_BIN;

    let earlyError = '';
    let exited = false;

    const forceUsb2 = (req.body && (req.body.usb2 === true || req.body.forceUsb2 === true)) ||
                      req.query.usb2 === '1' || req.query.usb2 === 'true';
    const args = [scriptPath];
    if (forceUsb2) args.push('--usb2');

    const env = { ...process.env };
    if (forceUsb2) env.LUXONIS_USB2 = '1';

    luxonisProcess = spawn(pythonBin, args, { env });

    luxonisProcess.stdout.on('data', (data) => {
        max.post(`[Luxonis Python]: ${data.toString().trim()}`);
    });
    luxonisProcess.stderr.on('data', (data) => {
        const s = data.toString().trim();
        earlyError += s + '\n';
        max.post(`[Luxonis Python Err]: ${s}`);
    });
    luxonisProcess.on('close', (code) => {
        exited = true;
        max.post(`Luxonis Python exited (code ${code})`);
        luxonisProcess = null;
    });

    // Attende che lo stream MJPEG risponda davvero sulla porta 8090 (max ~12s).
    // Se il processo Python crasha subito (es. OAK scollegata, depthai assente),
    // restituisce un errore invece di un falso "started".
    const tryHead = () => new Promise((resolve) => {
        const r = http.request(
            { host: 'localhost', port: 8090, path: '/video_feed', method: 'HEAD', timeout: 1000 },
            (resp) => { resp.resume(); resolve(resp.statusCode === 200); }
        );
        r.on('error', () => resolve(false));
        r.on('timeout', () => { r.destroy(); resolve(false); });
        r.end();
    });

    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
        if (exited) {
            return res.status(500).json({
                success: false,
                status: 'crashed',
                error: earlyError.slice(-500) || 'The Python process exited immediately. Check that the OAK is connected via USB.'
            });
        }
        if (await tryHead()) {
            return res.json({ success: true, status: 'started' });
        }
        await new Promise(r => setTimeout(r, 500));
    }

    res.status(504).json({
        success: false,
        status: 'timeout',
        error: 'Lo stream non risponde sulla porta 8090 entro 12s. Verifica il collegamento USB della OAK.'
    });
});

app.post('/luxonis/stop', (req, res) => {
    if (luxonisProcess) {
        luxonisProcess.kill('SIGINT');
        luxonisProcess = null;
        return res.json({ success: true, status: 'stopped' });
    }
    res.json({ success: true, status: 'not_running' });
});

app.get('/luxonis/status', (req, res) => {
    res.json({ running: luxonisProcess !== null });
});

// ---------------------------------------------------------------------------
// LIMITAZIONE FREQUENZA: il tracker invia molti frame al secondo e ogni frame
// produce decine di max.outlet. Teniamo solo l'ultimo payload per tipo (e per
// lato, nelle mani) e lo inoltriamo a Max al massimo ogni DATA_FLUSH_MS.
// I frame intermedi vengono sostituiti dal più recente (nessuna coda infinita).
// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// ROUTING: every message to Max goes through emit(). The routing table
// (routing.json, next to this file) can rename or mute any message. The
// tracker's ROUTING panel reads and edits it through GET/POST /routing.
// ---------------------------------------------------------------------------
const fs = require('fs');
const ROUTING_FILE = path.join(__dirname, 'routing.json');
let routingMap = {};            // defaultAddress -> { to: "custom address", mute: bool }
try { routingMap = JSON.parse(fs.readFileSync(ROUTING_FILE, 'utf8')) || {}; } catch (_) { routingMap = {}; }
const routeStats = new Map();   // defaultAddress -> { last: [...], count, t }

const HAND_KEYS = ['y', 'x', 'fingers', 'pron', 'wflex', 'sabd', 'eflex', 'knee', 'gesture_creature', 'gesture', 'pinch', 'gesture_pinch', 'index'];
const HEAD_KEYS = ['head_lat', 'head_flex', 'head_rot', 'spine_lat', 'spine_flex', 'spine_rot'];
const AUDIO_KEYS = ['loudness', 'pitch', 'centroid', 'spread', 'skewness', 'kurtosis', 'rolloff', 'flatness', 'crest'];
const COORD_KEYS = ['nose', 'left_shoulder', 'right_shoulder', 'left_wrist', 'right_wrist', 'left_hip', 'right_hip', 'left_foot', 'right_foot', 'refPoint'];
const BOARD_AXES = ['Accel_X', 'Accel_Y', 'Accel_Z', 'Gyro_X', 'Gyro_Y', 'Gyro_Z'];
// Colmi ring uses the bare names; ESP32 and Arduino Nano 33 BLE are prefixed so they never collide
const SENSOR_KEYS = [...BOARD_AXES, ...BOARD_AXES.map(k => 'ESP32_' + k), ...BOARD_AXES.map(k => 'Nano_' + k), 'EMG', 'EMG_Norm', 'EMG_Raw', 'HeartRate', 'SpO2', 'Wit_Roll', 'Wit_Pitch', 'Wit_Yaw', 'Wit_Gx', 'Wit_Gy', 'Wit_Gz',
    ...Array.from({ length: 12 }, (_, i) => 'Band_' + (i + 1)), 'Band_Total',
    'Band_Angle', 'Band_Focus', 'Band_Flex', 'Band_Ext', 'Band_Balance', 'Band_CoContraction', 'Band_Onset',
    'Band_Gesture', 'Band_GestureConf'];  // EMG armband, 0..1 per channel
// Luxonis stereo depth of the key body points (metres from the camera)
const DEPTH_KEYS = ['nose', 'left_shoulder', 'right_shoulder', 'left_wrist', 'right_wrist', 'left_hip', 'right_hip', 'left_foot', 'right_foot'];
const MULTIMODAL_KEYS = ['kineticEnergy', 'stiffnessIndex', 'soundCoupling', 'onsetLeadMs', 'targetVector', 'microImpulse', 'timbralEfficiency', 'timbralResistance', 'jointFlexionAngle', 'axialTwist', 'kineticChainSync'];

// Static catalogue: every message the bridge can send (dynamic ones are added when first seen)
function buildCatalogue() {
    const c = [];
    const add = (group, address, args) => c.push({ group, address, args });
    ['left', 'right'].forEach(side => HAND_KEYS.forEach(k => add(`Hand ${side}`, `metrics ${side} ${k}`, k === 'index' ? 'x y' : 'value')));
    HEAD_KEYS.forEach(k => add('Head & spine', k, 'value'));
    COORD_KEYS.forEach(k => add('Body coordinates', k, 'x y'));
    add('Face', 'emotion', 'name value');
    add('Face', 'leftEyeClosed', 'value');
    add('Face', 'rightEyeClosed', 'value');
    AUDIO_KEYS.forEach(k => add('Audio', k, 'value'));
    SENSOR_KEYS.forEach(k => add('Sensors', `sensor ${k}`, 'value'));
    add('Sensors', 'band_gesture', 'name number confidence');
    add('Recording', 'rec_audio', 'open path / 1 start / 0 stop');
    DEPTH_KEYS.forEach(k => add('Depth', `depth ${k}`, 'metres'));
    MULTIMODAL_KEYS.forEach(k => add('Multimodal', `multimodal ${k}`, k === 'targetVector' ? 'x y z' : 'value'));
    return c;
}
const CATALOGUE = buildCatalogue();
const catalogueIndex = new Map(CATALOGUE.map(e => [e.address, e]));

// ---- Flow control towards Max --------------------------------------------------------------
// Every max.outlet waits for Max to confirm it. If more messages are sent than Max confirms,
// they queue up and everything reaches Max later and later. So:
//  - a value identical to the last one sent on that address is repeated at most once a second;
//  - while too many messages are still unconfirmed, new ones are skipped (the next flush brings
//    the newest value anyway): the delay stays at a few milliseconds instead of growing.
const MAX_PENDING = 64;
const lastSent = new Map();          // address -> { sig, t }
const flow = { pending: 0, sent: 0, same: 0, skipped: 0, requests: 0, t0: Date.now(), last: null };
// Events that must not be lost (lidar touch / release): never skipped, never merged with the previous one
let emitForced = false;
function emitEvent(address, group, ...values) {
    lastSent.delete(address);
    emitForced = true;
    try { emit(address, group, ...values); } finally { emitForced = false; }
}
function emit(address, group, ...values) {
    const r = routingMap[address];
    const st = routeStats.get(address) || { count: 0 };
    st.last = values; st.count++; st.t = Date.now();
    routeStats.set(address, st);
    if (!catalogueIndex.has(address)) {
        const e = { group, address, args: values.length > 1 ? values.map((_, i) => `v${i + 1}`).join(' ') : 'value', dynamic: true };
        CATALOGUE.push(e); catalogueIndex.set(address, e);
    }
    if (r && r.mute) return;
    const sig = values.join(' '), prev = lastSent.get(address), now = st.t;
    if (prev && prev.sig === sig && now - prev.t < 1000) { flow.same++; return; }
    if (!emitForced && isInsideMax && flow.pending > MAX_PENDING) { flow.skipped++; return; }
    lastSent.set(address, { sig, t: now });
    const tokens = (r && r.to && r.to.trim()) ? r.to.trim().split(/\s+/) : address.split(' ');
    flow.sent++;
    flow.pending++;
    const p = max.outlet(...tokens, ...values);
    if (p && typeof p.then === 'function') p.then(() => { flow.pending--; }, () => { flow.pending--; });
    else flow.pending--;
}
// per-second figures, refreshed every 2 s (GET /bridge/status -> flow)
setInterval(() => {
    const dt = (Date.now() - flow.t0) / 1000;
    flow.last = { sentPerSec: Math.round(flow.sent / dt), unchangedPerSec: Math.round(flow.same / dt),
                  skippedPerSec: Math.round(flow.skipped / dt), requestsPerSec: Math.round(flow.requests / dt), pending: flow.pending };
    flow.sent = flow.same = flow.skipped = flow.requests = 0; flow.t0 = Date.now();
}, 2000);

app.get('/routing', (req, res) => {
    const now = Date.now();
    res.json({
        file: ROUTING_FILE,
        routes: CATALOGUE.map(e => {
            const st = routeStats.get(e.address);
            const r = routingMap[e.address] || {};
            return {
                group: e.group, address: e.address, args: e.args, dynamic: !!e.dynamic,
                to: r.to || '', mute: !!r.mute,
                last: st ? st.last : null, live: !!(st && now - st.t < 1500)
            };
        })
    });
});

app.post('/routing', (req, res) => {
    const incoming = (req.body && req.body.map) || {};
    const clean = {};
    for (const [addr, r] of Object.entries(incoming)) {
        if (!r) continue;
        const to = typeof r.to === 'string' ? r.to.trim().replace(/\s+/g, ' ') : '';
        const mute = !!r.mute;
        if ((to && to !== addr) || mute) clean[addr] = { to: to === addr ? '' : to, mute };
    }
    routingMap = clean;
    try {
        fs.writeFileSync(ROUTING_FILE, JSON.stringify(routingMap, null, 2));
        res.json({ success: true, saved: Object.keys(routingMap).length });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

const DATA_FLUSH_MS = 20; // ~50 Hz verso Max
const pendingData = new Map();

let lidarSeq = 0;
app.post('/data', (req, res) => {
    const { type, payload } = req.body || {};
    if (type === 'rec_audio' && payload) { try { recAudio(payload); } catch (err) { onMaxError(err); } return res.sendStatus(200); }
    flow.requests++;
    if (type && payload) {
        // lidar: every rotation is kept, in order (its touch and release events must not be merged away)
        const key = type === 'hand_metrics' ? `${type}:${payload.side}` : type === 'lidar' ? `lidar:${++lidarSeq}` : type;
        // merge with what is still waiting for this flush (e.g. knee + hand metrics of the same side)
        const prev = pendingData.get(key);
        const merged = prev && typeof prev.payload === 'object' && typeof payload === 'object' && !Array.isArray(payload)
            ? { ...prev.payload, ...payload } : payload;
        pendingData.set(key, { type, payload: merged });
    }
    res.sendStatus(200);
});

setInterval(() => {
    if (pendingData.size === 0) return;
    const batch = Array.from(pendingData.values());
    pendingData.clear();
    for (const { type, payload } of batch) {
        try {
            dispatchData(type, payload);
        } catch (err) {
            onMaxError(err);
        }
    }
}, DATA_FLUSH_MS);

function dispatchData(type, payload) {
    if (!type || !payload) return;
    if (type === 'head_spine') {
        HEAD_KEYS.forEach(k => { if (payload[k] !== undefined) emit(k, 'Head & spine', f(payload[k])); });
    }
    else if (type === 'audio') {
        AUDIO_KEYS.forEach(k => { if (payload[k] !== undefined) emit(k, 'Audio', f(payload[k])); });
    }
    else if (type === 'coordinates') {
        COORD_KEYS.forEach(k => { if (payload[k]) emit(k, 'Body coordinates', f(payload[k].x), f(payload[k].y)); });
        if (payload.emotion) emit('emotion', 'Face', payload.emotion.name, f(payload.emotion.val));
        if (payload.emotions) {
            Object.entries(payload.emotions).forEach(([name, val]) => emit(name, 'Face (emotions)', f(val)));
        }
        HEAD_KEYS.forEach(k => { if (payload[k] !== undefined) emit(k, 'Head & spine', f(payload[k])); });
        if (payload.leftEyeClosed !== undefined) emit('leftEyeClosed', 'Face', f(payload.leftEyeClosed));
        if (payload.rightEyeClosed !== undefined) emit('rightEyeClosed', 'Face', f(payload.rightEyeClosed));
        if (payload.customPoints && Array.isArray(payload.customPoints)) {
            payload.customPoints.forEach((pt, idx) => emit(`customPoint_${idx}`, 'Custom points', f(pt.x), f(pt.y)));
        }
    }
    else if (type === 'hand_metrics') {
        const side = payload.side;
        if (side) {
            HAND_KEYS.forEach(k => {
                if (k === 'index') {
                    if (payload.index) emit(`metrics ${side} index`, `Hand ${side}`, f(payload.index.x), f(payload.index.y));
                } else if (payload[k] !== undefined) {
                    emit(`metrics ${side} ${k}`, `Hand ${side}`, f(payload[k]));
                }
            });
        }
    }
    else if (type === 'sensors') {
        SENSOR_KEYS.forEach(k => { if (payload[k] !== undefined) emit(`sensor ${k}`, 'Sensors', f(payload[k])); });
    }
    else if (type === 'depth') {
        DEPTH_KEYS.forEach(k => { if (payload[k] !== undefined) emit(`depth ${k}`, 'Depth', f(payload[k])); });
    }
    else if (type === 'lidar') {
        // RPLIDAR (tracker, Web Serial): hands on a surface / feet on a platform, once per rotation.
        // lidar release ID MS · lidar touch ID X Y · lidar blob ID X Y Xmm Ymm VX VY SPEED SIZE · lidar count N
        const id = (v) => Math.max(0, parseInt(v, 10) || 0);
        const list = (a) => (Array.isArray(a) ? a.slice(0, 16).filter(Array.isArray) : []);
        list(payload.release).forEach(r => emitEvent('lidar release', 'Lidar', id(r[0]), id(r[1])));
        list(payload.touch).forEach(t => emitEvent('lidar touch', 'Lidar', id(t[0]), f(t[1]), f(t[2])));
        list(payload.blobs).filter(b => b.length >= 9).forEach(b => emit(`lidar blob ${id(b[0])}`, 'Lidar', ...b.slice(1, 9).map(f)));
        if (payload.count !== undefined) emitEvent('lidar count', 'Lidar', id(payload.count));
    }
    else if (type === 'gesture') {
        // trained gestures (GESTURES panel): gesture NAME NUMBER PROBABILITY (none 0 0) · gesture progress · gesture speed · gesture prob NAME P
        const nm = (v) => String(v || 'none').replace(/\s+/g, '_').slice(0, 40);
        emit('gesture', 'Gestures', nm(payload.name), parseInt(payload.index, 10) || 0, f(payload.prob));
        if (payload.progress !== undefined) emit('gesture progress', 'Gestures', f(payload.progress));
        if (payload.speed !== undefined) emit('gesture speed', 'Gestures', f(payload.speed));
        if (payload.all && typeof payload.all === 'object') Object.entries(payload.all).slice(0, 32).forEach(([n, g]) => emit('gesture prob ' + nm(n), 'Gestures', f(g && g.prob)));
    }
    else if (type === 'gesture_net') {
        // gesture network (GESTURES panel, NETWORK): gesture_net NAME NUMBER PROBABILITY · gesture_net prob NAME P
        const nm = (v) => String(v || 'none').replace(/\s+/g, '_').slice(0, 40);
        emit('gesture_net', 'Gestures', nm(payload.name), parseInt(payload.index, 10) || 0, f(payload.prob));
        if (payload.all && typeof payload.all === 'object') Object.entries(payload.all).slice(0, 32).forEach(([n, v]) => emit('gesture_net prob ' + nm(n), 'Gestures', f(v)));
    }
    else if (type === 'band_gesture') {
        // EMG armband gesture: name (no spaces), number (0 rest, -1 unknown, 1..n trained), confidence 0..1
        const name = String(payload.name || 'rest').replace(/\s+/g, '_').slice(0, 40);
        emit('band_gesture', 'Sensors', name, parseInt(payload.index, 10) || 0, f(payload.conf));
    }
    else if (type === 'multimodal_dialogue') {
        MULTIMODAL_KEYS.forEach(k => {
            if (k === 'targetVector') {
                if (payload.targetVector) emit('multimodal targetVector', 'Multimodal', f(payload.targetVector.x), f(payload.targetVector.y), f(payload.targetVector.z));
            } else if (payload[k] !== undefined) {
                emit(`multimodal ${k}`, 'Multimodal', f(payload[k]));
            }
        });
    }
}

// ROUTE HTTP PER CONTROLLI VISUALI (Inoltro al Visual Bridge su porta 3000)
function forwardToVisualBridge(payload) {
    if (!payload || typeof payload !== 'object') return;
    try {
        const postData = JSON.stringify(payload);
        const req = http.request({
            host: 'localhost',
            port: 3000,
            path: '/visual',
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(postData)
            }
        });
        req.on('error', () => {});
        req.write(postData);
        req.end();
    } catch (_) {}
}

app.post('/visual', (req, res) => {
    forwardToVisualBridge(req.body);
    res.json({ success: true, forwarded: req.body });
});

app.get('/visual', (req, res) => {
    const query = req.query || {};
    forwardToVisualBridge(query);
    res.json({ success: true, forwarded: query });
});

// HANDLER MAX-API (Se l'utente collega i messaggi a questo node.script in Max MSP)
if (typeof max.addHandler === 'function') {
    max.addHandler('rec_level', (v) => {
        const peak = Math.abs(Number(v) || 0);
        recLevel.lastMsg = Date.now(); recLevel.peak = peak;
        if (peak > 0.001) recLevel.lastSound = recLevel.lastMsg;   // above -60 dBFS
    });

    max.addHandler('sendToWeb', (...args) => {
        if (args.length === 0) return;
        const first = args[0];
        if (typeof first === 'object' && first !== null) {
            forwardToVisualBridge(first);
        } else if (typeof first === 'string') {
            const key = first;
            const val = args.length > 2 ? args.slice(1) : (args.length === 2 ? args[1] : true);
            forwardToVisualBridge({ [key]: val });
        }
    });

    max.addHandler('visual', (key, ...val) => {
        if (!key) return;
        const v = val.length === 1 ? val[0] : (val.length === 0 ? true : val);
        forwardToVisualBridge({ [key]: v });
    });

    max.addHandler('set', (key, ...val) => {
        if (!key) return;
        const v = val.length === 1 ? val[0] : (val.length === 0 ? true : val);
        forwardToVisualBridge({ [key]: v });
    });

    const visualParamNames = [
        'videoFilter', 'filter', 'filtro',
        'showVideoBackground', 'videoBg', 'fondo', 'blackout',
        'spatialDelay', 'delay', 'delayMode',
        'grid10Order', 'order',
        'grid10StepMs', 'grid10Step', 'stepMs',
        'grid10Reverse', 'reverse',
        'grid10Grouped', 'grouped',
        'flowMode', 'flow', 'flusso',
        'attractionMode', 'actractionMode', 'actactionMode', 'attraction', 'attrazione', 'formula',
        'enableAttractor', 'enableattractor', 'enableAttraction', 'attractor', 'attractors', 'attrattore', 'attrattori', 'attractionEnabled',
        'gestureCreature', 'gesto',
        'pinch', 'gesturePinch', 'gesture_pinch', 'indicePollice', 'indice_pollice', 'thumbIndex',
        'showPoints', 'points', 'punti',
        'performance', 'performanceMode', 'fullscreen',
        'overlay', 'split',
        'particles', 'particelle', 'particle', 'particlesEnabled', 'enableParticles',
        'particleCount', 'count',
        'baseSpeed', 'speed',
        'attractorForce', 'attractionForce', 'force',
        'strokeWidth',
        'alpha', 'trail',
        'color', 'colorR', 'colorG', 'colorB', 'dynamicColor',
        'noiseScale', 'noiseStrength',
        'soundAmp', 'kick',
        'fingerAttractors'
    ];

    visualParamNames.forEach(paramName => {
        max.addHandler(paramName, (...val) => {
            const v = val.length === 1 ? val[0] : (val.length === 0 ? true : val);
            forwardToVisualBridge({ [paramName]: v });
        });
    });
}

// Listen on this computer only: the tracker and Max run on the same machine.
const server = app.listen(PORT, '127.0.0.1', (err) => {
    if (err) return;   // Express 5 also calls this on errors (port busy): reported by server.on('error') below
    modcache.refresh();
    max.post(`MHT Bridge listening on port ${PORT} (routing table: ${ROUTING_FILE})`);
    max.outlet('status', 'server_ready');
    // Opening the Max patch is enough: the tracker opens in Chrome by itself (MHT_NO_BROWSER=1 turns this off)
    if (process.env.MHT_NO_BROWSER !== '1') setTimeout(() => openInChrome(TRACKER_PAGE), 800);
});

server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
        max.post(`⚠️ ERROR: port ${PORT} is already in use (another bridge is running, maybe inside Max).`);
    } else {
        max.post(`⚠️ Node server ERROR: ${err.message}`);
    }
});
