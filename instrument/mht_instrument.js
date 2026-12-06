/* MHT OUTPUT - panel inside the tracker.
   EXTERNAL: the data go to Max as always. MHT: the sound is processed here (one modulator -> one parameter, 0 = min, 1 = max). */
(function () {
    const M = window.MHTMap, KEY = 'mht_output_v3', STALE = 600, OFFER = 5000;
    const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const PARAMS = M.ALGORITHMS.flatMap(a => a.params), byId = Object.fromEntries(PARAMS.map(p => [p.id, p]));
    const SHAPES = [['sine', 'Sine'], ['triangle', 'Triangle'], ['sawtooth', 'Sawtooth'], ['square', 'Square'], ['pulse', 'Pulse'], ['noise', 'Noise']];
    const ALGO = Object.fromEntries(M.ALGORITHMS.map(a => [a.id, a]));
    const FX = M.ALGORITHMS.map(a => a.id), DMIN = -70, INMAX = 20, OUTMAX = 6;      // input: +20 dB = x10
    const CURVES = ['lin', 'exp', 'log'], curveOf = (m, p) => m.curve || p.curve;
    const lin = db => db <= DMIN ? 0 : Math.pow(10, db / 20), dB = v => v > 0 ? 20 * Math.log10(v) : -200;

    // ---------------------------------------------------------------- state (kept in this browser)
    const blank = () => ({ out: 'ext', src: { mic: true, wave: false, sample: false }, shape: 'sine', wave: 220, master: -6, input: 0, order: FX.slice(), area: { L: { ...M.FULL }, R: { ...M.FULL } }, on: {}, opt: { mode: 'shift', ftype: 'lowpass' }, cal: {},
        map: Object.fromEntries(PARAMS.map(p => [p.id, { src: '', min: p.min, max: p.max, pos: p.def, inv: false }])) });
    const num = (v, a, b, d) => typeof v === 'number' && isFinite(v) ? M.clamp(v, a, b) : d;
    function sane(s) {
        const b = blank(); if (!s || typeof s !== 'object') return b;
        if (s.src && typeof s.src === 'object') for (const k in b.src) b.src[k] = !!s.src[k]; else if (['mic', 'wave', 'sample'].includes(s.source)) for (const k in b.src) b.src[k] = k === s.source;
        if (SHAPES.some(x => x[0] === s.shape)) b.shape = s.shape;
        b.wave = num(s.wave, 20, 4000, 220); b.master = num(s.master, DMIN, OUTMAX, -6); b.input = num(s.input, DMIN, INMAX, 0);
        if (s.out === 'mht') b.out = 'mht';
        if (Array.isArray(s.order)) { const o = s.order.filter((f, i) => FX.includes(f) && s.order.indexOf(f) === i); b.order = FX.filter(f => !o.includes(f)).concat(o); }   // a new effect goes first
        for (const h of ['L', 'R']) for (const k in M.FULL) b.area[h][k] = num(s.area && s.area[h] && s.area[h][k], 0, 1, M.FULL[k]);
        for (const a of M.ALGORITHMS) { b.on[a.id] = !!(s.on && s.on[a.id]); if (a.opt && s.opt && a.opt.values.some(v => v[0] === s.opt[a.opt.id])) b.opt[a.opt.id] = s.opt[a.opt.id]; }
        for (const k in (s.cal || {})) { const c = s.cal[k]; if (Array.isArray(c) && isFinite(c[0]) && isFinite(c[1]) && c[0] !== c[1]) b.cal[k] = [+c[0], +c[1]]; }
        for (const p of PARAMS) { const q = s.map && s.map[p.id], o = b.map[p.id]; if (!q) continue;
            if (typeof q.src === 'string') o.src = q.src; o.min = num(q.min, p.lo, p.hi, p.min); o.max = num(q.max, p.lo, p.hi, p.max); o.pos = num(q.pos, 0, 1, p.def); o.inv = !!q.inv; if (CURVES.includes(q.curve)) o.curve = q.curve; }
        return b;
    }
    let S; try { S = sane(JSON.parse(localStorage.getItem(KEY))); } catch (_) { S = blank(); }
    let saveT; const save = () => { clearTimeout(saveT); saveT = setTimeout(() => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (_) { } }, 250); };

    // ---------------------------------------------------------------- gestures
    const G = new Map(); let listSig = '', open = false;
    const active = () => S.out === 'mht' && (open || !!ctx) || pinOn;
    const vel = M.velocity();
    function put(k, v) {
        if (typeof v !== 'number' || !isFinite(v)) return;
        let g = G.get(k); if (!g) { g = { grp: M.groupOf(k), a: v, b: v }; G.set(k, g); }
        if (!g.grp) return; g.v = v; g.t = performance.now(); if (v < g.a) g.a = v; if (v > g.b) g.b = v;
        if (learning === k) { learn.a = Math.min(learn.a, v); learn.b = Math.max(learn.b, v); }
    }
    const range = (k, g) => S.cal[k] || M.knownRange(k) || [g.a, g.b];       // learned, known, or what has been seen so far
    let learning = null, learn = null, lastAudio = null;
    const api = window.MHTInstr = {
        feed(o) {
            if (!active()) return; const now = performance.now();
            for (const k in o) { put(k, o[k]); if (M.VEL_OF.test(k) && typeof o[k] === 'number' && isFinite(o[k])) put('vel.' + k, vel.joint(k, now, o[k])); }
        },
        sensors(list) { if (active()) for (const s of list) put('sensor.' + s.name, Number(s.value)); },
        hand(h, lm, asp, pose) {
            if (!active()) return; const s = h === 'Left' ? 'L' : 'R', f = M.handFeatures(lm, s, asp, pose), t = lm[8];
            const hx = 1 - t.x, vy = 1 - t.y, a = M.inArea(hx, vy, S.area[s]);      // the picture on screen is mirrored
            f[s + '.horizontal position'] = a.h; f[s + '.vertical position'] = a.v; pinHand[s] = { x: hx, y: vy, h: a.h, v: a.v, t: performance.now() };
            api.feed(f);
            const d = (i, j) => Math.hypot((lm[i].x - lm[j].x) * asp, lm[i].y - lm[j].y, (lm[i].z - lm[j].z) * asp);
            api.feed(vel(s, performance.now(), { x: t.x * asp, y: t.y }, (d(0, 5) + d(0, 9) + d(0, 17) + d(5, 17)) / 4));
        },
        face(cats) { if (active()) api.feed(M.faceFeatures(cats)); },
        // replay of a recorded session: hand position inside the PIN area from the index fingertip (image coordinates)
        point(s, x, y) {
            if (!active() || typeof x !== 'number' || typeof y !== 'number') return; const hx = 1 - x, vy = 1 - y, a = M.inArea(hx, vy, S.area[s]);
            pinHand[s] = { x: hx, y: vy, h: a.h, v: a.v, t: performance.now() }; api.feed({ [s + '.horizontal position']: a.h, [s + '.vertical position']: a.v });
        },
        pinArea: () => pinOn && pinMode === 'area',
        pin(v) { pinOn = v; drawPin(); },
        pose(lm, asp) { if (active()) api.feed(M.poseFeatures(lm, asp)); },
        recTrack: () => recTrack(), mht: () => S.out === 'mht', state: () => JSON.parse(JSON.stringify(S)),
        toggle
    };
    function soundIn() {
        if (window._mhtReplay) return;   // a replayed session brings its own sound analysis
        const m = window._latestAudioMetrics; if (!m || m === lastAudio) return; lastAudio = m;
        if ((document.getElementById('adcBtn') || { classList: { contains: () => 0 } }).classList.contains('active')) { for (const k in m) put('audio.' + k, m[k]); for (const k of ['skewness', 'kurtosis', 'crest']) { const e = document.getElementById('audio-val-' + k); if (e) put('audio.' + k, parseFloat(e.innerText)); } }
    }

    // ---------------------------------------------------------------- mapping
    const R = Object.fromEntries(PARAMS.map(p => [p.id, { x: null, val: 0, lost: false }])); let lastT = performance.now();
    function tick() {
        if (S.out !== 'mht' || !active()) return; soundIn();
        const now = performance.now(), dt = Math.min(500, now - lastT), out = { 'wave.freq': S.wave, master: lin(S.master), ingain: lin(S.input) }; lastT = now;
        for (const p of PARAMS) {
            const m = S.map[p.id], r = R[p.id], g = m.src ? G.get(m.src) : null;
            r.lost = !!m.src && (!g || !g.t || now - g.t > STALE);
            if (!m.src) r.x = m.pos; else if (!r.lost) { const c = range(m.src, g); r.x = M.smooth(r.x, m.rel ? relX(m.rel, r, g.v, c, dt) : M.normalise(g.v, c[0], c[1], m.inv), dt, 50); } else if (r.x === null) r.x = m.pos;   // lost: keep the last value
            out[p.id] = r.val = M.clamp(M.toValue(r.x, m.min, m.max, curveOf(m, p)), p.lo, p.hi);
        }
        // KNUCKLE HIT: armed while the right hand is turned past 90° (palm up), as the knuckle hit of task 1
        const rot = G.get('R.pron'); arm = !!rot && !!rot.t && now - rot.t < STALE && rot.v < 0.5;
        if (node) node.port.postMessage({ set: out, arm });
    }
    let arm = false;
    // A gesture measured from the performer's own rest (hand on the table, palm down, relaxed): rest = 0, rest + span = 1.
    // The rest follows the gesture at once towards that end and drifts back slowly. Units: fractions of the range of the feature.
    function relX(q, r, v, c, dt) {
        const w = Math.max(1e-9, c[1] - c[0]), hi = q.rest === 'high';
        r.vs = r.vs == null ? v : r.vs + (v - r.vs) * Math.min(1, dt / 80);          // no single wrong frame moves the rest
        const d = q.drift * w * dt / 1000;
        if (r.rest == null) r.rest = r.vs; else r.rest = hi ? Math.max(r.vs, r.rest - d) : Math.min(r.vs, r.rest + d);
        const span = q.span === 'range' ? Math.max(0.05, (c[1] - r.rest) / w * 0.6) : q.span;
        return M.clamp(((hi ? r.rest - v : v - r.rest) / w - q.dead) / span, 0, 1);
    }
    setInterval(tick, 20);

    // ---------------------------------------------------------------- audio
    let ctx = null, node = null, stream = null, micSrc = null, au = {}, busy = false, token = 0, dest = null;
    let gMic = null, gDirect = null, bus = null;        // microphone in, samples heard directly, samples for the CONVOLUTION
    const samples = [];                                 // up to two, looping: { name, buf, gain, node }
    const MAXS = 2;
    function push() { if (node) node.port.postMessage({ on: Object.fromEntries(FX.map(f => [f, !!S.on[f]])),      // all of them: an effect of the previous task must switch off
        mode: S.opt.mode, ftype: S.opt.ftype, wave: S.src.wave, only: S.src.wave && !S.src.mic && !S.src.sample, shape: S.shape, order: S.order }); }
    // MHT mode: nothing is sent to Max (except the start / stop of its audio recording)
    const netFetch = window.fetch;
    window.fetch = function (u, o) {
        if (S.out === 'mht' && typeof u === 'string' && /:\d+\/data$/.test(u) && o && o.method === 'POST' && !/"type":"rec_audio"/.test(o.body || '')) return Promise.resolve(new Response('{}', { headers: { 'Content-Type': 'application/json' } }));
        return netFetch.apply(this, arguments);
    };
    function setOut(v) { if (S.out === v) return; S.out = v; if (v === 'ext') stop(); save(); render(); }
    const ramp = (g, v) => { if (g) g.gain.setTargetAtTime(v, ctx.currentTime, 0.02); };
    function dropMic() { if (stream && stream !== window._mhtCallAudio) stream.getTracks().forEach(t => t.stop()); stream = null; if (micSrc) micSrc.disconnect(); micSrc = null; }
    // ---------------------------------------------------------------- devices: where the sound goes (Output, Also to) and where MIC comes from (microphone or the video call)
    const DEV = { out: 'mht_out_device', send: 'mht_send_device', from: 'mht_mic_from', voice: 'mht_voice_to_call' };
    const dget = k => { try { return localStorage.getItem(DEV[k]) || ''; } catch (_) { return ''; } }, dset = (k, v) => { try { localStorage.setItem(DEV[k], v); } catch (_) { } };
    let outs = [], sendDest = null, sendEl = null, voice = null;
    const callAudio = () => { const a = window._mhtCallAudio; return a && a.getAudioTracks().some(t => t.readyState === 'live') ? a : null; };
    async function listOuts() {
        try { outs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'audiooutput' && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications'); } catch (_) { outs = []; }
        devSig = ''; drawDevs();
    }
    async function applyOut() {                         // Output: the device of the audio engine itself
        if (!ctx) return; const id = dget('out');
        if (!ctx.setSinkId) { if (id) say('This browser cannot choose the output: it plays on the system output. Use Chrome or Edge.'); return; }
        try { if ((ctx.sinkId || '') !== id) await ctx.setSinkId(id); } catch (e) { say('Output not available (' + e.name + '): playing on the system output.'); try { await ctx.setSinkId(''); } catch (_) { } }
    }
    function dropVoice() { if (voice) { voice.st.getTracks().forEach(t => t.stop()); voice.src.disconnect(); } voice = null; }
    async function applyVoice() {                       // Voice too: the microphone of the Setup, unprocessed, added to Also to (the person in the call hears the sound and you)
        if (!(ctx && sendDest && dget('voice') === '1')) return dropVoice();
        if (voice) return;
        let id = ''; try { id = localStorage.getItem('mht_audio_device') || ''; } catch (_) { }
        const c = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
        try {
            const st = await navigator.mediaDevices.getUserMedia({ audio: id ? { ...c, deviceId: { exact: id } } : c }).catch(e => { if (id) return navigator.mediaDevices.getUserMedia({ audio: c }); throw e; });
            if (!ctx || !sendDest) return st.getTracks().forEach(t => t.stop());
            const src = ctx.createMediaStreamSource(st); src.connect(sendDest); voice = { st, src };
        } catch (e) { say('Voice not sent: microphone not available (' + e.name + ').'); }
    }
    async function applySend() {                        // Also to: a copy of the output on a second device (for instance the virtual microphone of a video call)
        const id = dget('send');
        if (!ctx || !id) { dropVoice(); if (sendEl) { sendEl.pause(); sendEl.srcObject = null; } sendEl = null; if (sendDest && node) { try { node.disconnect(sendDest); } catch (_) { } } sendDest = null; return; }
        if (!sendDest) { sendDest = ctx.createMediaStreamDestination(); node.connect(sendDest); }
        if (!sendEl) { sendEl = new Audio(); sendEl.autoplay = true; }
        try { if (sendEl.setSinkId) await sendEl.setSinkId(id); else throw new Error('setSinkId'); sendEl.srcObject = sendDest.stream; await sendEl.play(); }
        catch (e) { say('Cannot send the sound to that device (' + (e.name || e.message) + ').'); }
        await applyVoice();
    }
    let devSig = '';
    function drawDevs() {                               // only when something changed, so that an open menu is not closed
        const box = root && $('[data-devs]'); if (!box) return;
        const o = dget('out'), sd = dget('send'), call = !!callAudio(), from = dget('from') === 'call' ? 'call' : 'mic';
        const vo = dget('voice') === '1'; const sig = [o, sd, vo, call, from, outs.map(d => d.deviceId + d.label).join()].join('|'); if (sig === devSig) return; devSig = sig;
        const opts = (sel, none) => `<option value="">${none}</option>` + outs.map((d, i) => `<option value="${esc(d.deviceId)}" ${d.deviceId === sel ? 'selected' : ''}>${esc(d.label || 'Output ' + (i + 1))}</option>`).join('')
            + (sel && !outs.some(d => d.deviceId === sel) ? `<option value="${esc(sel)}" selected>(not connected)</option>` : '');
        box.innerHTML = `<div class="x"><label>Output</label><select data-dev="out" aria-label="Audio output">${opts(o, 'System output')}</select></div>
<div class="x"><label>Also to</label><select data-dev="send" aria-label="Copy of the output to a second device">${opts(sd, 'Nothing')}</select></div>
${sd ? `<div class="x"><label>Voice too</label><select data-dev="voice" aria-label="Your voice to the second device"><option value="" ${vo ? '' : 'selected'}>No</option><option value="1" ${vo ? 'selected' : ''}>Yes: my microphone, unprocessed</option></select></div>` : ''}
<div class="x"><label>MIC from</label><select data-dev="from" aria-label="Where MIC comes from"><option value="mic" ${from === 'mic' ? 'selected' : ''}>Microphone (Setup)</option><option value="call" ${from === 'call' ? 'selected' : ''} ${call ? '' : 'disabled'}>Video call${call ? '' : ' (no call audio)'}</option></select></div>
${outs.length && !outs.some(d => d.label) ? '<p style="color:#8a8a8a;margin:0 0 6px">Switch the DAC on to see the names of the outputs.</p>' : ''}${from === 'call' && !call ? '<p style="color:#8a8a8a;margin:0 0 6px">No audio from the video call: MIC uses the microphone.</p>' : ''}`;
    }
    if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) navigator.mediaDevices.addEventListener('devicechange', listOuts);
    window.addEventListener('mht-call', () => { devSig = ''; drawDevs(); if (ctx && S.src.mic) { dropMic(); connect(); } });
    function playSamples() {                            // (re)start every sample, all from the beginning
        if (!ctx) return; for (const x of samples) { if (x.node) { try { x.node.stop(); } catch (_) { } x.node.disconnect(); }
            const b = ctx.createBufferSource(), g = ctx.createGain(); b.buffer = x.buf; b.loop = true; g.gain.value = x.gain; b.connect(g).connect(bus); b.start(); x.node = b; }
    }
    async function connect() {                          // apply the sources: on / off with a short fade, the microphone is opened once
        push(); if (!ctx) return; say(''); const t = ++token;
        ramp(gDirect, S.src.sample ? 1 : 0);
        if ((S.src.sample || S.on.conv || S.on.knock) && !samples.length) say(S.on.conv || S.on.knock ? 'CONVOLUTION and KNUCKLE HIT work with the samples: load one or two in SAMPLE.' : 'Load a sample: press LOAD or drop an audio file here.');
        if (!S.src.mic) return ramp(gMic, 0);
        const ca = dget('from') === 'call' ? callAudio() : null;
        if (stream && stream !== ca && (ca || stream === window._mhtCallAudio)) dropMic();       // the source changed
        if (!stream && ca) { stream = ca; micSrc = ctx.createMediaStreamSource(ca); micSrc.connect(gMic); }
        if (!stream) {
            let id = ''; try { id = localStorage.getItem('mht_audio_device') || ''; } catch (_) { }       // same input chosen in Setup for the ADC
            const raw = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
            try {
                const st = await navigator.mediaDevices.getUserMedia({ audio: id ? { ...raw, deviceId: { exact: id } } : raw })
                    .catch(e => { if (id && /Overconstrained|NotFound/.test(e.name)) return navigator.mediaDevices.getUserMedia({ audio: raw }); throw e; });
                if (t !== token || !ctx) return st.getTracks().forEach(x => x.stop());        // changed meanwhile
                stream = st; micSrc = ctx.createMediaStreamSource(st); micSrc.connect(gMic);
            } catch (e) { if (t === token) say('Microphone not available (' + e.name + '): allow it for this page, or use WAVE / SAMPLE.'); return; }
        }
        ramp(gMic, S.src.mic ? 1 : 0);
    }
    async function start() {
        if (busy || ctx || S.out !== 'mht') return; busy = true;
        try {
            ctx = new AudioContext({ latencyHint: 'interactive' }); await ctx.audioWorklet.addModule('instrument/mht_dsp.js?t=' + Date.now());
            node = new AudioWorkletNode(ctx, 'mht-dsp', { numberOfInputs: 2, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers' });
            node.port.onmessage = e => { au = e.data; }; node.onprocessorerror = () => { stop(); say('The audio engine stopped: switch the DAC on again.'); };
            gMic = ctx.createGain(); gMic.gain.value = 0; gMic.connect(node, 0, 0);
            bus = ctx.createGain(); bus.connect(node, 0, 1); gDirect = ctx.createGain(); gDirect.gain.value = 0; bus.connect(gDirect).connect(node, 0, 0);
            playSamples(); push(); tick(); node.connect(ctx.destination); if (dest) node.connect(dest); await applyOut(); await ctx.resume(); await connect(); await applySend(); listOuts();
        } catch (e) { stop(); say('Audio not started: ' + e.message + ' (open the tracker from http://localhost:8081).'); }
        busy = false; paint();
    }
    function stop() { token++; dropMic(); dropVoice(); if (sendEl) { sendEl.pause(); sendEl.srcObject = null; } sendEl = null; sendDest = null; for (const x of samples) x.node = null; if (ctx) ctx.close(); ctx = node = gMic = gDirect = bus = dest = null; au = {}; paint(); }
    async function decode(data) { const c = ctx || new OfflineAudioContext(2, 1, 48000); return c.decodeAudioData(data); }
    async function loadSample(f) {
        if (!f) return; if (samples.length >= MAXS) return say('Two samples at most: remove one first (✕).');
        try { samples.push({ name: f.name, buf: await decode(await f.arrayBuffer()), gain: 1 }); if (!S.on.conv && !S.on.knock) S.src.sample = true; save(); playSamples(); render(); connect(); }
        catch (_) { say('"' + f.name + '" is not an audio file this browser can read.'); }
    }
    function dropSample(i) { const x = samples.splice(i, 1)[0]; if (x && x.node) { try { x.node.stop(); } catch (_) { } x.node.disconnect(); } render(); connect(); }
    // the sound of the output, for the video recorded by the tracker (MHT mode only)
    function recTrack() { if (!ctx || S.out !== 'mht') return null; if (!dest) { dest = ctx.createMediaStreamDestination(); node.connect(dest); } return dest.stream.getAudioTracks()[0] || null; }


    // ---------------------------------------------------------------- panel
    const $ = (s, r) => (r || root).querySelector(s); let root = null, els = {};
    const css = `
#instrumentPanel{width:0;opacity:0;overflow:hidden auto;background:var(--surface);border-left:0 solid #333;flex-shrink:0;transition:width .3s,opacity .3s;font-size:.7rem;color:var(--text);box-sizing:border-box}
#instrumentPanel.open{width:340px;opacity:1;padding:10px;border-left-width:1px}
#instrumentPanel:not(.open){visibility:hidden}
#instrumentPanel .w{width:318px;max-width:100%}
#instrumentPanel button,#instrumentPanel select,#instrumentPanel input[type=number]{font:inherit;font-weight:600;padding:5px 6px;background:#000;color:#e8e8e8;border:1px solid #3a3a3a;min-width:0}
#instrumentPanel button{cursor:pointer}#instrumentPanel button:hover{background:#fff;color:#000;border-color:#fff}
#instrumentPanel button.sel{background:#fff;color:#000;border-color:#fff}
#instrumentPanel :focus-visible{outline:1px solid #fff;outline-offset:1px}
#instrumentPanel .t{display:flex;align-items:center;gap:6px;margin:12px 0 6px;color:#d8d8d8;font-weight:700;letter-spacing:.06em}
#instrumentPanel .t:first-child{margin-top:0}
#instrumentPanel .x{display:flex;gap:4px;align-items:center;margin-bottom:6px}#instrumentPanel .x>*{flex:1}
#instrumentPanel .x>label{flex:0 0 46px;color:#8a8a8a}#instrumentPanel .x output{flex:0 0 52px;text-align:right;font-family:var(--font-data)}
#instrumentPanel input[type=range]{width:100%;min-width:0;margin:0}
#instrumentPanel .bar{height:4px;background:#222;overflow:hidden}#instrumentPanel .bar i{display:block;height:100%;width:0;background:#fff}
#instrumentPanel .say{color:#fff;border:1px solid #666;padding:6px;margin:6px 0;display:none}
#instrumentPanel .al{border-top:1px solid #2a2a2a;padding:7px 0}
#instrumentPanel .ah{display:flex;gap:6px;align-items:center}#instrumentPanel .ah .tg{flex:1;text-align:left}#instrumentPanel .ah select{flex:0 1 130px}
#instrumentPanel .pr{padding:8px 0 2px}#instrumentPanel .pn{display:flex;justify-content:space-between;color:#8a8a8a;margin-bottom:4px}#instrumentPanel .pn b{color:#fff;font-family:var(--font-data);font-weight:500}
#instrumentPanel .pr.lost .pn b{color:#8a8a8a}
#instrumentPanel .pg{display:grid;grid-template-columns:minmax(0,1fr) 58px 58px;gap:4px;margin-bottom:5px}
#instrumentPanel .pc{display:flex;gap:4px;align-items:center}#instrumentPanel .pc .bar{flex:1;height:6px}#instrumentPanel .pc button{padding:2px 6px;font-size:.62rem}
#instrumentPanel .mo{background:none!important;border:0!important;color:#8a8a8a!important;padding:4px 0!important;text-decoration:underline}
#instrumentPanel .lg{margin:0 0 10px}#instrumentPanel .lgh{display:flex;justify-content:space-between;color:#8a8a8a;margin-bottom:3px}#instrumentPanel .lgh output{color:#fff;font-family:var(--font-data)}
#instrumentPanel .lgt{position:relative;height:20px;background:#1a1a1a;border:1px solid #3a3a3a;cursor:ew-resize;touch-action:none}#instrumentPanel .lgt i{position:absolute;left:0;height:8px;width:0;background:#bdbdbd}#instrumentPanel .lgt i:nth-child(1){top:1px}#instrumentPanel .lgt i:nth-child(2){top:9px}#instrumentPanel .lgt.hot i{background:#fff}
#instrumentPanel .lgt b{position:absolute;top:-2px;bottom:-2px;width:8px;margin-left:-4px;background:#000;border:2px solid #fff}
#instrumentPanel .lgs{position:relative;height:13px;color:#8a8a8a;font-size:.58rem;font-family:var(--font-data)}#instrumentPanel .lgs span{position:absolute;transform:translateX(-50%)}
#instrumentPanel .ah .hd{cursor:grab;color:#8a8a8a;padding:0 2px;user-select:none}#instrumentPanel .ah .mv{flex:0 0 24px;padding:5px 0}#instrumentPanel .ah .mv:disabled{opacity:.25}#instrumentPanel .al.over{border-top-color:#fff}
#instrumentPanel .mg{display:flex;justify-content:space-between;width:100%;text-align:left;margin-bottom:3px}#instrumentPanel .ml{display:grid;grid-template-columns:minmax(0,1fr) 70px 46px;gap:6px;align-items:center;padding:2px 4px;color:#bdbdbd}#instrumentPanel .ml em{font:500 .62rem var(--font-data);text-align:right}
#mhtPin{position:absolute;inset:0;z-index:1500;pointer-events:none;display:none;font:600 .65rem var(--font-ui);color:#fff}#mhtPin.on{display:block}
#mhtPin .pb{position:absolute;top:8px;left:50%;transform:translateX(-50%);display:flex;gap:4px;pointer-events:auto;background:#000c;padding:5px;border:1px solid #3a3a3a;white-space:nowrap}#mhtPin .pb button{font:inherit;padding:4px 8px;background:#000;color:#e8e8e8;border:1px solid #444;cursor:pointer}#mhtPin .pb button.sel{background:#fff;color:#000}
#mhtPin .ln{position:absolute;pointer-events:auto;touch-action:none}#mhtPin .ln::before{content:'';position:absolute;background:#fff;box-shadow:0 0 0 1px #000a}#mhtPin .ln.h{width:22px;margin-left:-11px;cursor:ew-resize}#mhtPin .ln.h::before{left:10px;width:2px;top:0;bottom:0}#mhtPin .ln.v{height:22px;margin-top:-11px;cursor:ns-resize}#mhtPin .ln.v::before{top:10px;height:2px;left:0;right:0}
#mhtPin .ln span{position:absolute;background:#000;border:1px solid #fff;padding:1px 4px;white-space:nowrap}#mhtPin .ln:focus-visible{outline:2px solid #fff}
#mhtPin .dt{position:absolute;width:10px;height:10px;margin:-5px 0 0 -5px;border:2px solid #fff;border-radius:50%!important;background:#000}#mhtPin .dt span{position:absolute;left:12px;top:-4px;background:#000;padding:1px 4px;white-space:nowrap;font-family:var(--font-data)}
#instrumentPanel .tst{color:#000;background:#fff;padding:6px;margin:0 0 6px;font-weight:600}
#instrumentPanel.drop{outline:2px dashed #fff;outline-offset:-4px}`;

    function say(t) { const e = root && $('.say'); if (e) { e.textContent = t; e.style.display = t ? 'block' : 'none'; } }
    const fmt = v => Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2);
    const more = {};
    function paramHtml(p) {
        const m = S.map[p.id];
        return `<div class="pr" data-p="${p.id}"><div class="pn"><span>${p.name}</span><b></b></div>
<div class="pg"><select data-k="src" aria-label="Gesture for ${p.name}"></select><input type="number" step="any" data-k="min" value="${+m.min.toFixed(4)}" title="Value when the gesture is 0 (${p.lo} to ${p.hi} ${p.unit})" aria-label="Value at 0"><input type="number" step="any" data-k="max" value="${+m.max.toFixed(4)}" title="Value when the gesture is 1 (${p.lo} to ${p.hi} ${p.unit})" aria-label="Value at 1"></div>
${m.src ? `<div class="pc"><div class="bar"><i></i></div><button data-curve title="Scale between 0 and 1: linear, exponential, logarithmic">${curveOf(m, p).toUpperCase()}</button><button data-inv class="${m.inv ? 'sel' : ''}" title="Swap 0 and 1">INVERT</button><button data-learn title="Move through your whole range for 5 seconds">LEARN</button></div>` : `<input type="range" min="0" max="1" step="0.001" data-k="pos" value="${m.pos}" aria-label="${p.name}">`}</div>`;
    }
    const isOn = (c) => c ? 'sel' : '';
    // gain with the meter inside, like live.gain~ : drag, shift = fine, double click = 0 dB, arrows = 0.5 dB
    const LG = { input: { name: 'Input', max: INMAX }, master: { name: 'Master', max: OUTMAX } };
    const toX = (db, max) => Math.pow(M.clamp((db - DMIN) / (max - DMIN), 0, 1), 2), fromX = (x, max) => DMIN + (max - DMIN) * Math.sqrt(M.clamp(x, 0, 1));
    const dbTxt = v => v <= DMIN ? '-inf dB' : (v > 0 ? '+' : '') + v.toFixed(1) + ' dB';
    const gainHtml = k => `<div class="lg"><div class="lgh"><span>${LG[k].name}</span><output data-go="${k}"></output></div><div class="lgt" data-lg="${k}" role="slider" tabindex="0" aria-label="${LG[k].name}" aria-valuemin="${DMIN}" aria-valuemax="${LG[k].max}" title="Drag · shift = fine · double click = 0 dB"><i></i><i></i><b></b></div><div class="lgs">${[-40, -24, -12, 0, LG[k].max].map(d => `<span style="left:${100 * toX(d, LG[k].max)}%${d === LG[k].max ? ';transform:translateX(-100%)' : ''}">${d > 0 ? '+' + d : d}</span>`).join('')}</div></div>`;
    function setGain(k, v) { S[k] = M.clamp(Math.round(v * 10) / 10, DMIN, LG[k].max); save(); paintGain(); }
    function paintGain() {
        for (const k in LG) { const t = root && $(`[data-lg=${k}]`); if (!t) continue; $('b', t).style.left = 100 * toX(S[k], LG[k].max) + '%'; t.setAttribute('aria-valuenow', S[k]); t.setAttribute('aria-valuetext', dbTxt(S[k]));
            $(`[data-go=${k}]`).textContent = dbTxt(S[k]) + (k === 'input' ? ' · ×' + lin(S[k]).toFixed(2) : '') + (k === 'master' && au.redu < 0.97 ? ' · LIMIT' : ''); }
    }
    const lv = { in: -200, l: -200, r: -200 };
    function meters() {
        const fall = 2; lv.in = Math.max(dB(au.inPk), lv.in - fall); lv.l = Math.max(dB(au.outL), lv.l - fall); lv.r = Math.max(dB(au.outR), lv.r - fall);
        const put2 = (k, a, b) => { const t = $(`[data-lg=${k}]`); if (!t) return; const i = t.querySelectorAll('i'); i[0].style.width = 100 * toX(a, LG[k].max) + '%'; i[1].style.width = 100 * toX(b, LG[k].max) + '%'; t.classList.toggle('hot', Math.max(a, b) > -1); };
        put2('input', lv.in, lv.in); put2('master', lv.l, lv.r);
    }
    const openG = {};
    function render() {
        if (!root) return; const ext = S.out === 'ext', y = root.scrollTop;
        $('.w').innerHTML = `
<div class="t"><span style="flex:1">OUTPUT</span><button data-close title="Close (the sound goes on)">✕</button></div>
<div class="x"><button data-out="ext" class="${isOn(ext)}" aria-pressed="${ext}">EXTERNAL</button><button data-out="mht" class="${isOn(!ext)}" aria-pressed="${!ext}">MHT</button></div>
<div class="say" role="status"></div>` + (ext ? `<p style="color:#bdbdbd;line-height:1.5">Every parameter is sent to Max, as always: the sound is processed in the patch.</p>` : `
<div class="x"><button data-dac aria-pressed="false"></button></div>
<div data-devs></div>
<div class="t">SOUND</div>
<div class="x">${[['mic', 'MIC'], ['wave', 'WAVE'], ['sample', 'SAMPLE']].map(([k, n]) => `<button data-src="${k}" class="${isOn(S.src[k])}" aria-pressed="${S.src[k]}">${n}</button>`).join('')}</div>
${S.src.wave ? `<div class="x"><select data-shape aria-label="Waveform">${SHAPES.map(s => `<option value="${s[0]}" ${s[0] === S.shape ? 'selected' : ''}>${s[1]}</option>`).join('')}</select></div><div class="x"><label>Freq</label><input type="range" data-s="wave" min="0" max="1" step="0.001" value="${Math.log(S.wave / 20) / Math.log(200)}" aria-label="Frequency"><output data-o="wave"></output></div>` : ''}
${S.src.sample || S.on.conv || S.on.knock ? samples.map((x, i) => `<div class="x"><span style="flex:2;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#bdbdbd">${esc(x.name)}${x.gain !== 1 ? ' · ×' + x.gain : ''}</span><button data-drop="${i}" style="flex:0 0 28px" aria-label="Remove ${esc(x.name)}">✕</button></div>`).join('') + (samples.length < MAXS ? `<div class="x"><button data-load>LOAD</button><span style="flex:2;color:#8a8a8a">${samples.length ? 'a second sample, or drop it here' : 'or drop an audio file here'}</span></div>` : '') + (S.on.conv || S.on.knock ? `<p style="color:#8a8a8a;margin:0 0 6px">${S.on.conv && S.on.knock ? 'CONVOLUTION and KNUCKLE HIT use' : S.on.conv ? 'CONVOLUTION uses' : 'KNUCKLE HIT uses'} these samples${S.src.sample ? '; SAMPLE also lets you hear them directly' : ''}.</p>` : '') : ''}${S.on.conv || S.on.knock ? '<p data-o="hits" style="color:#8a8a8a;margin:0 0 6px"></p>' : ''}
${gainHtml('input')}${gainHtml('master')}
<div class="t"><span style="flex:1">PROCESSING</span><span style="color:#8a8a8a;font-weight:400;letter-spacing:0;width:58px">0 =</span><span style="color:#8a8a8a;font-weight:400;letter-spacing:0;width:58px">1 =</span></div>
${S.order.map((f, n) => { const a = ALGO[f], on = S.on[f], main = a.params.filter(p => p.main), rest = a.params.filter(p => !p.main);
            return `<div class="al" data-a="${f}"><div class="ah"><span class="hd" draggable="true" title="Drag to change the order">≡</span><button class="tg ${isOn(on)}" data-on aria-pressed="${!!on}">${n + 1} · ${a.name}</button>${on && a.opt ? `<select data-opt="${a.opt.id}" aria-label="${a.name} type">${a.opt.values.map(v => `<option value="${v[0]}" ${S.opt[a.opt.id] === v[0] ? 'selected' : ''}>${v[1]}</option>`).join('')}</select>` : ''}<button class="mv" data-mv="-1" ${n ? '' : 'disabled'} aria-label="${a.name}: earlier">▲</button><button class="mv" data-mv="1" ${n < FX.length - 1 ? '' : 'disabled'} aria-label="${a.name}: later">▼</button></div>${on ? main.map(paramHtml).join('') + (rest.length ? (more[f] ? rest.map(paramHtml).join('') : '') + `<button class="mo" data-more>${more[f] ? 'less' : 'more'}</button>` : '') : ''}</div>`; }).join('')}
<div class="t">MODULATORS</div><div data-mods></div>
<div class="x" style="margin-top:12px"><button data-save>SAVE</button><button data-open>OPEN</button><button data-reset>RESET</button></div>`);
        els = {}; root.querySelectorAll('[data-p]').forEach(r => els[r.dataset.p] = { row: r, b: $('b', r), bar: $('.bar i', r), src: $('select[data-k=src]', r) });
        listSig = ''; modSig = ''; devSig = ''; fillLists(); drawDevs(); if (!outs.length) listOuts(); paint(); paintGain(); root.scrollTop = y;
    }
    // ---- live list of the modulators, by domain
    let modSig = '';
    function drawMods() {
        const box = $('[data-mods]'); if (!box) return; const now = performance.now(), by = {};
        for (const [k, g] of G) if (g.grp && now - g.t < OFFER) (by[g.grp] ??= []).push(k);
        const sig = M.GROUPS.map(d => d + (openG[d] ? (by[d] || []).sort(M.order).join() : (by[d] || []).length)).join('|');
        if (sig !== modSig) { modSig = sig; box.innerHTML = M.GROUPS.map(d => `<button class="mg" data-mg="${d}" aria-expanded="${!!openG[d]}"><span>${d}${d === 'PHYSIOLOGICAL' ? ' · EMG' : ''}</span><span>${(by[d] || []).length || '–'}</span></button>` + (openG[d] ? (by[d] || []).map(k => `<div class="ml" data-m="${esc(k)}"><span>${esc((/^[LR]\./.test(k) ? k[0] + ' ' : '') + M.labelOf(k))}</span><div class="bar"><i></i></div><em></em></div>`).join('') || (openG[d] ? '<div class="ml"><span>nothing active</span></div>' : '') : '')).join(''); }
        box.querySelectorAll('[data-m]').forEach(r => { const g = G.get(r.dataset.m), c = range(r.dataset.m, g); $('i', r).style.width = 100 * M.normalise(g.v, c[0], c[1], false) + '%'; $('em', r).textContent = fmt(g.v); });
    }
    // ---- PIN: minimum and maximum of the hand movements, horizontal and vertical
    let pinOn = false, pinMode = 'area', pinSide = 'B', pinEl = null; const pinHand = {};
    const sides = () => pinSide === 'B' ? ['L', 'R'] : [pinSide], cur = () => S.area[pinSide === 'B' ? 'R' : pinSide];
    const LINES = [['hMin', 'H MIN', 'h'], ['hMax', 'H MAX', 'h'], ['vMin', 'V MIN', 'v'], ['vMax', 'V MAX', 'v']];
    function picture() {                       // rectangle of the picture inside the viewport (object-fit: contain)
        const c = document.getElementById('canvas'), w = pinEl.clientWidth, h = pinEl.clientHeight, a = c.width / c.height || 16 / 9;
        return w / h > a ? { w: h * a, h, x: (w - h * a) / 2, y: 0 } : { w, h: w / a, x: 0, y: (h - w / a) / 2 };
    }
    function drawPin() {
        if (!pinEl) {
            if (!pinOn) return; css0(); pinEl = document.createElement('div'); pinEl.id = 'mhtPin'; document.querySelector('.viewport').append(pinEl);
            pinEl.innerHTML = `<div class="pb"><button data-pm="area">AREA</button><button data-pm="points">POINTS</button><span style="width:8px"></span><button data-ps="B">BOTH HANDS</button><button data-ps="L">LEFT</button><button data-ps="R">RIGHT</button><button data-pr>RESET</button></div>` + LINES.map(([k, n, d]) => `<div class="ln ${d}" data-l="${k}" role="slider" tabindex="0" aria-label="${n}" aria-valuemin="0" aria-valuemax="1"><span></span></div>`).join('') + '<div class="dt" data-d="L"><span></span></div><div class="dt" data-d="R"><span></span></div>';
            const put = (k, v) => { for (const h of sides()) S.area[h][k] = M.clamp(v, 0, 1); save(); drawPin(); };
            pinEl.addEventListener('click', e => { const d = e.target.dataset; if (d.pm) pinMode = d.pm; else if (d.ps) pinSide = d.ps; else if ('pr' in d) { for (const h of sides()) S.area[h] = { ...M.FULL }; save(); } else return; e.stopPropagation(); drawPin(); });
            pinEl.addEventListener('pointerdown', e => {
                const l = e.target.closest('.ln'); if (!l) return; e.preventDefault(); l.focus(); try { l.setPointerCapture(e.pointerId); } catch (_) { } const k = l.dataset.l;
                const mv = ev => { const r = pinEl.getBoundingClientRect(), q = picture(); put(k, k[0] === 'h' ? (ev.clientX - r.left - q.x) / q.w : 1 - (ev.clientY - r.top - q.y) / q.h); };
                const up = () => { l.removeEventListener('pointermove', mv); l.removeEventListener('pointerup', up); l.removeEventListener('pointercancel', up); };
                l.addEventListener('pointermove', mv); l.addEventListener('pointerup', up); l.addEventListener('pointercancel', up);
            });
            pinEl.addEventListener('keydown', e => { const l = e.target.closest('.ln'); if (!l) return; const s = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key]; if (!s) return; e.preventDefault(); e.stopPropagation(); put(l.dataset.l, cur()[l.dataset.l] + s * (e.shiftKey ? 0.05 : 0.005)); });
        }
        pinEl.classList.toggle('on', pinOn); if (!pinOn) return;
        pinEl.querySelectorAll('[data-pm]').forEach(b => b.classList.toggle('sel', b.dataset.pm === pinMode)); pinEl.querySelectorAll('[data-ps]').forEach(b => { b.classList.toggle('sel', b.dataset.ps === pinSide); b.style.display = pinMode === 'area' ? '' : 'none'; }); pinEl.querySelector('[data-pr]').style.display = pinMode === 'area' ? '' : 'none';
        const q = picture(), A = cur();
        for (const [k, n, d] of LINES) {
            const l = pinEl.querySelector(`[data-l=${k}]`), t = l.firstChild; l.style.display = pinMode === 'area' ? '' : 'none'; l.setAttribute('aria-valuenow', A[k].toFixed(3)); t.textContent = n + ' ' + A[k].toFixed(2);
            if (d === 'h') { l.style.left = q.x + A[k] * q.w + 'px'; l.style.top = q.y + 'px'; l.style.height = q.h + 'px'; t.style.top = k === 'hMin' ? '46px' : '70px'; t.style.left = A[k] > 0.5 ? '' : '14px'; t.style.right = A[k] > 0.5 ? '14px' : ''; }
            else { l.style.top = q.y + (1 - A[k]) * q.h + 'px'; l.style.left = q.x + 'px'; l.style.width = q.w + 'px'; t.style.left = 'calc(50% - 30px)'; t.style.top = A[k] > 0.5 ? '14px' : '-10px'; }
        }
        for (const h of ['L', 'R']) { const e = pinEl.querySelector(`[data-d=${h}]`), p = pinHand[h], ok = pinMode === 'area' && p && performance.now() - p.t < STALE; e.style.display = ok ? '' : 'none'; if (ok) { e.style.left = q.x + p.x * q.w + 'px'; e.style.top = q.y + (1 - p.y) * q.h + 'px'; e.firstChild.textContent = `${h} H ${p.h.toFixed(2)} V ${p.v.toFixed(2)}`; } }
    }
    setInterval(() => { if (pinOn && !document.hidden) drawPin(); }, 50);
    // only what is arriving now is offered (an assigned gesture stays in its list even when it disappears)
    function fillLists() {
        const now = performance.now(), by = {}; let sig = '';
        for (const [k, g] of G) if (g.grp && now - g.t < OFFER) (by[g.grp] ??= []).push(k);
        for (const d of M.GROUPS) if (by[d]) { by[d].sort(M.order); sig += d + by[d].join(); }
        if (sig === listSig || (document.activeElement && document.activeElement.dataset && document.activeElement.dataset.k === 'src' && root.contains(document.activeElement))) return;
        listSig = sig || '-'; const side = k => /^L\./.test(k) ? 'L ' : /^R\./.test(k) ? 'R ' : '';
        const body = M.GROUPS.filter(d => by[d]).map(d => `<optgroup label="${d}">` + by[d].map(k => `<option value="${esc(k)}">${esc(side(k) + M.labelOf(k))}</option>`).join('') + '</optgroup>').join('');
        for (const id in els) { const cur = S.map[id].src, here = !cur || Object.values(by).some(l => l.includes(cur));
            els[id].src.innerHTML = '<option value="">by hand</option>' + (here ? '' : `<option value="${esc(cur)}">${esc(side(cur) + M.labelOf(cur))} (not active)</option>`) + body + (body ? '' : '<option disabled>start the tracker, the ADC or a sensor</option>'); els[id].src.value = cur; }
    }
    function paint() {
        const h = document.getElementById('btn-instrument'); if (h) { h.textContent = S.out === 'mht' ? 'OUTPUT: MHT' : 'OUTPUT'; h.style.background = ctx ? '#fff' : ''; h.style.color = ctx ? '#000' : ''; h.style.whiteSpace = 'nowrap'; }
        const b = root && $('[data-dac]'); if (!b) return; b.textContent = ctx ? 'DAC ON' : 'DAC OFF'; b.classList.toggle('sel', !!ctx); b.setAttribute('aria-pressed', !!ctx);
    }
    setInterval(() => {
        if (!open || document.hidden || S.out !== 'mht') return; fillLists(); drawMods(); drawDevs(); meters(); paintGain();
        for (const id in els) { const r = R[id], e = els[id]; e.b.textContent = fmt(r.val) + ' ' + byId[id].unit + (r.lost ? ' · waiting' : ''); e.row.classList.toggle('lost', r.lost); if (e.bar) e.bar.style.width = 100 * (r.x || 0) + '%'; }
        const set = (k, t) => { const o = $(`[data-o=${k}]`); if (o) o.textContent = t; };
        set('wave', Math.round(S.wave) + ' Hz');
        set('hits', `Hits ${au.hits || 0}${au.open ? ' · sounding' : ''}${S.on.knock ? ` · right hand ${arm ? 'turned (palm up)' : 'not turned'} · knuckle hits ${au.knocks || 0}` : ''}`);
    }, 66);

    function toggle(v) {
        if (!root) build(); open = typeof v === 'boolean' ? v : !open; root.classList.toggle('open', open); if (open) render();
        const wr = document.querySelector('.main-wrapper'); if (wr) setTimeout(() => window.dispatchEvent(new Event('resize')), 320);
    }
    let cssOn = false; function css0() { if (cssOn) return; cssOn = true; const st = document.createElement('style'); st.textContent = css; document.head.append(st); }
    function build() {
        css0();
        root = document.createElement('aside'); root.id = 'instrumentPanel'; root.setAttribute('aria-label', 'Output'); root.innerHTML = '<div class="w"></div><input type="file" accept="audio/*" data-fa hidden><input type="file" accept=".json" data-fj hidden>';
        document.querySelector('.main-wrapper').append(root);
        root.addEventListener('keydown', e => e.stopPropagation());            // the tracker has single-key shortcuts
        root.addEventListener('input', e => {
            const t = e.target, d = t.dataset, row = t.closest('[data-p]');
            if (d.s) { const v = +t.value; S[d.s] = d.s === 'wave' ? 20 * Math.pow(200, v) : v; return save(); }
            if ('shape' in d) { S.shape = t.value; push(); return save(); }
            if (d.opt) { S.opt[d.opt] = t.value; push(); return save(); }
            if (!row || !d.k) return; const id = row.dataset.p, m = S.map[id], p = byId[id];
            if (d.k === 'src') { m.src = t.value; R[id].x = null; save(); t.blur(); return render(); }
            const v = parseFloat(t.value); if (isFinite(v)) { m[d.k] = d.k === 'pos' ? M.clamp(v, 0, 1) : M.clamp(v, p.lo, p.hi); save(); }
        });
        root.addEventListener('change', async e => {
            const t = e.target, row = t.closest('[data-p]');
            if (t.dataset.dev) { dset(t.dataset.dev, t.value); devSig = ''; if (t.dataset.dev === 'out') await applyOut(); else if (t.dataset.dev === 'send') await applySend(); else if (t.dataset.dev === 'voice') await applyVoice(); else if (ctx) { dropMic(); await connect(); } drawDevs(); return; }
            if (row && (t.dataset.k === 'min' || t.dataset.k === 'max')) t.value = +S.map[row.dataset.p][t.dataset.k].toFixed(4);
            if ('fa' in t.dataset) { await loadSample(t.files[0]); t.value = ''; }
            if ('fj' in t.dataset) { try { const j = JSON.parse(await t.files[0].text()); if (j.format !== 'mht-output') throw 0; const o = S.out; S = sane(j.state); S.out = o; PARAMS.forEach(p => R[p.id].x = null); save(); render(); connect(); } catch (_) { say('This is not an MHT output file.'); } t.value = ''; }
        });
        root.addEventListener('click', e => {
            const b = e.target.closest('button'); if (!b) return; const d = b.dataset, al = b.closest('[data-a]'), row = b.closest('[data-p]');
            if ('dac' in d) ctx ? stop() : start();
            else if (d.out) setOut(d.out);
            else if (d.mv) move(al.dataset.a, S.order.indexOf(al.dataset.a) + +d.mv);
            else if (d.mg) { openG[d.mg] = !openG[d.mg]; modSig = ''; drawMods(); }
            else if ('close' in d) toggle(false);
            else if (d.src) { S.src[d.src] = !S.src[d.src]; save(); render(); ctx ? connect() : push(); }
            else if (d.drop) dropSample(+d.drop);
            else if ('curve' in d) { const m = S.map[row.dataset.p], p = byId[row.dataset.p]; m.curve = CURVES[(CURVES.indexOf(curveOf(m, p)) + 1) % 3]; b.textContent = m.curve.toUpperCase(); save(); }
            else if ('load' in d) $('[data-fa]').click();
            else if ('on' in d) { S.on[al.dataset.a] = !S.on[al.dataset.a]; push(); save(); render(); if (al.dataset.a === 'conv' || al.dataset.a === 'knock') connect(); }
            else if ('more' in d) { more[al.dataset.a] = !more[al.dataset.a]; render(); }
            else if ('inv' in d) { const m = S.map[row.dataset.p]; m.inv = !m.inv; b.classList.toggle('sel', m.inv); save(); }
            else if ('learn' in d) doLearn(S.map[row.dataset.p].src, b);
            else if ('save' in d) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify({ format: 'mht-output', version: 3, state: S }, null, 1)], { type: 'application/json' })); a.download = 'mht_output.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); }
            else if ('open' in d) $('[data-fj]').click();
            else if ('reset' in d) { if (confirm('Clear every modulator, range, order and setting of the output?')) { const keep = S.area; S = blank(); S.out = 'mht'; S.area = keep; PARAMS.forEach(p => R[p.id].x = null); save(); render(); ctx ? connect() : 0; } }
        });
        root.addEventListener('pointerdown', e => {
            const t = e.target.closest('[data-lg]'); if (!t || e.button) return; e.preventDefault(); t.focus(); try { t.setPointerCapture(e.pointerId); } catch (_) { }
            const k = t.dataset.lg; let x = toX(S[k], LG[k].max), px = e.clientX;
            const mv = ev => { x = M.clamp(x + (ev.clientX - px) / t.clientWidth * (ev.shiftKey ? 0.1 : 1), 0, 1); px = ev.clientX; setGain(k, fromX(x, LG[k].max)); };
            const up = () => { t.removeEventListener('pointermove', mv); t.removeEventListener('pointerup', up); t.removeEventListener('pointercancel', up); };
            t.addEventListener('pointermove', mv); t.addEventListener('pointerup', up); t.addEventListener('pointercancel', up);
        });
        root.addEventListener('dblclick', e => { const t = e.target.closest('[data-lg]'); if (t) setGain(t.dataset.lg, 0); });
        root.addEventListener('keydown', e => { const t = e.target.closest('[data-lg]'), s = { ArrowRight: 0.5, ArrowUp: 0.5, ArrowLeft: -0.5, ArrowDown: -0.5 }[e.key]; if (t && s) { e.preventDefault(); setGain(t.dataset.lg, S[t.dataset.lg] + s * (e.shiftKey ? 0.2 : 1)); } });
        // drag of an effect (order) and drop of an audio file
        let drag = null; const over = el => root.querySelectorAll('.al.over').forEach(x => x.classList.toggle('over', x === el));
        root.addEventListener('dragstart', e => { const h = e.target.closest('.hd'); if (!h) return; drag = h.closest('[data-a]').dataset.a; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', drag); });
        root.addEventListener('dragend', () => { drag = null; over(null); });
        root.addEventListener('dragover', e => { e.preventDefault(); if (!drag) return root.classList.add('drop'); const a = e.target.closest('.al'); over(null); if (a) a.classList.add('over'); });
        root.addEventListener('dragleave', () => root.classList.remove('drop'));
        root.addEventListener('drop', e => { e.preventDefault(); root.classList.remove('drop'); if (drag) { const a = e.target.closest('.al'); if (a) move(drag, S.order.indexOf(a.dataset.a)); drag = null; } else if (S.out === 'mht') loadSample(e.dataTransfer.files[0]); });
    }
    function move(f, to) { const o = S.order.filter(x => x !== f); o.splice(M.clamp(to, 0, o.length), 0, f); S.order = o; push(); save(); render(); }
    function doLearn(k, b) {                    // the range belongs to the gesture: every parameter that uses it follows
        if (learning || !k) return; learning = k; learn = { a: Infinity, b: -Infinity }; let n = 5; b.textContent = 'MOVE 5';
        const iv = setInterval(() => {
            if (--n) { b.textContent = 'MOVE ' + n; return; }
            clearInterval(iv); b.textContent = 'LEARN'; const L = learn; learning = null;
            if (L.b - L.a > 1e-6) { S.cal[k] = [L.a, L.b]; save(); say(''); } else say('No movement arrived: range unchanged.');
        }, 1000);
    }
    paint(); document.addEventListener('DOMContentLoaded', paint);
})();
