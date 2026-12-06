/* MHT GESTURES - panel inside the tracker (header button GESTURES).
   Train gestures by example (live, or while a recorded session is replayed) and see them recognised.
   The engine is gesture/mht_gesture.js; the tracker feeds it the values sent to Max and sends its result to Max
   ("gesture ..." messages) and to the OUTPUT panel (modulators "gesture.<name>"). */
(function () {
    const KEY = 'mht_gestures_v1', G = window.MHTGesture;
    const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const E = G.create(), NKEY = 'mht_gesture_net_v1';
    let on = true, net = null, netOn = true, netName = '';
    try { const j = JSON.parse(localStorage.getItem(KEY) || 'null'); if (j) { E.fromJSON(j); on = j.on !== false; } } catch (_) { }
    try { const j = JSON.parse(localStorage.getItem(NKEY) || 'null'); if (j && window.MHTGestureNet) { net = MHTGestureNet.load(j.model); netOn = j.on !== false; netName = j.name || ''; } } catch (_) { net = null; }
    const saveNet = () => { try { if (net) localStorage.setItem(NKEY, JSON.stringify({ model: net.model, on: netOn, name: netName })); else localStorage.removeItem(NKEY); } catch (e) { toast('Network not kept in the browser: ' + e.message, true); } };
    let saveT; const save = () => { clearTimeout(saveT); saveT = setTimeout(() => { try { localStorage.setItem(KEY, JSON.stringify({ ...E.toJSON(), on })); } catch (e) { toast('Gestures not saved in the browser: ' + e.message, true); } }, 300); };
    const toast = (m, err) => (window.showToast ? window.showToast(m, err) : console.log(m));

    // ---------------------------------------------------------------- panel
    const css = document.createElement('style');
    css.textContent = `
#gesturePanel{position:fixed;top:52px;right:12px;width:330px;max-height:calc(100vh - 120px);overflow:auto;z-index:8500;background:var(--surface,#111);border:1px solid #3a3a3a;padding:10px;font-size:.7rem;color:var(--text,#ddd);display:none;box-shadow:0 6px 24px rgba(0,0,0,.6)}
#gesturePanel.open{display:block}
#gesturePanel button,#gesturePanel input[type=text]{font:inherit;font-weight:600;padding:4px 6px;background:#000;color:#e8e8e8;border:1px solid #3a3a3a}
#gesturePanel button{cursor:pointer}#gesturePanel button:hover{background:#fff;color:#000;border-color:#fff}
#gesturePanel button.sel{background:#fff;color:#000;border-color:#fff}
#gesturePanel button.rec{background:#c62828;border-color:#c62828;color:#fff}
#gesturePanel .t{display:flex;align-items:center;gap:6px;margin:12px 0 6px;color:#d8d8d8;font-weight:700;letter-spacing:.06em}
#gesturePanel .t:first-child{margin-top:0}
#gesturePanel .row{display:flex;align-items:center;gap:4px;margin:3px 0}
#gesturePanel .g{border:1px solid #2a2a2a;padding:5px 6px;margin:4px 0}
#gesturePanel .g.win{border-color:#fff}
#gesturePanel .nm{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:700}
#gesturePanel .bar{height:5px;background:#222;margin-top:3px;position:relative}
#gesturePanel .bar i{position:absolute;left:0;top:0;bottom:0;background:#fff}
#gesturePanel .bar.p i{background:#888}
#gesturePanel .hint{color:#888;line-height:1.4;margin:4px 0}
#gesturePanel .now{font-size:.95rem;font-weight:700;margin:2px 0 4px;min-height:1.2em}
#gesturePanel label{display:flex;align-items:center;gap:4px;cursor:pointer}`;
    document.head.appendChild(css);
    const P = document.createElement('div'); P.id = 'gesturePanel'; document.body.appendChild(P);

    function render() {
        const groups = Object.entries(G.GROUPS).map(([id, g]) => `<label><input type="checkbox" data-grp="${id}" ${E.groups.includes(id) ? 'checked' : ''}> ${esc(g.label)}</label>`).join('');
        const rows = E.gestures.map((g, i) => {
            const rest = G.isRest(g.name), recNow = E.recording && E.recording.name === g.name;
            return `<div class="g" data-i="${i}"><div class="row"><span class="nm" title="${esc(g.name)}">${rest ? 'REST · neutral' : (i + 1 - (E.gestures.slice(0, i).some(x => G.isRest(x.name)) ? 1 : 0)) + ' · ' + esc(g.name)}</span>
                <span style="color:#888">${g.examples.length} ex.</span>
                <button data-rec="${i}" class="${recNow ? 'rec' : ''}" title="Record an example: press, perform the gesture, press again">${recNow ? '■ STOP' : '● REC'}</button>
                <button data-undo="${i}" title="Remove the last example" ${g.examples.length ? '' : 'disabled'}>↶</button>
                <button data-del="${i}" title="Delete this gesture">✕</button></div>
                ${rest ? '' : '<div class="bar"><i data-prob="' + i + '"></i></div><div class="bar p"><i data-prog="' + i + '"></i></div>'}</div>`;
        }).join('');
        const hasRest = E.gestures.some(g => G.isRest(g.name));
        P.innerHTML = `<div class="t">GESTURES <span style="flex:1"></span><button data-on class="${on ? 'sel' : ''}" title="Recognition on / off">${on ? 'ON' : 'OFF'}</button><button data-close title="Close (recognition goes on)">✕</button></div>
            <div class="now" id="gp-now">—</div>
            <div class="hint" id="gp-detail"></div>
            <div class="t">INPUTS</div><div style="display:grid;grid-template-columns:1fr 1fr;gap:2px 8px">${groups}</div>
            <div class="row" style="margin-top:6px"><span style="width:70px">Tolerance</span><input type="range" min="1" max="6" step="0.1" value="${E.tolerance}" data-tol style="flex:1"><span id="gp-tol" style="width:26px;text-align:right">${E.tolerance.toFixed(1)}</span></div>
            <div class="t">GESTURES</div>
            ${hasRest ? '' : '<div class="hint">Start with <b>REST</b>: record 2-3 examples of the performer still, in the neutral position. Then add the gestures.</div>'}
            <div class="row">${hasRest ? '' : '<button data-addrest>+ REST</button>'}<input type="text" id="gp-name" placeholder="new gesture name" style="flex:1"><button data-add>+ ADD</button></div>
            ${rows || '<div class="hint">No gestures yet.</div>'}
            <div class="hint">For each gesture record 3-5 examples, as you will perform it (also at different speeds). Examples can also be recorded while a session is replayed (REPLAY).<br>Bars: probability (white) and progress inside the gesture (grey).</div>
            <div class="t">NETWORK <span style="flex:1"></span>${net ? `<button data-neton class="${netOn ? 'sel' : ''}" title="Network on / off">${netOn ? 'ON' : 'OFF'}</button>` : ''}</div>
            ${net ? `<div class="hint">${esc(netName)} · ${net.classes.length} classes · ${esc(net.model.features.length)} inputs (${net.model.features.some(k => k.startsWith('sensor.')) ? 'hands + armband' : 'hands'})</div>
              <div class="now" id="gn-now" style="font-size:.8rem">—</div>
              ${net.classes.map((c, i) => `<div class="row"><span class="nm" style="font-weight:600">${esc(c)}</span><div class="bar" style="flex:2;margin:0"><i data-nprob="${i}"></i></div></div>`).join('')}`
              : '<div class="hint">A network trained with tools/train_gesture_net.py (from session files or from a gesture set saved here) recognises gestures and activities from the last 2 s of the hands (and armband).</div>'}
            <div class="row"><button data-nload title="Load a network (JSON from tools/train_gesture_net.py)">LOAD MODEL</button>${net ? '<button data-nclear title="Remove the network">REMOVE</button>' : ''}<input type="file" id="gn-file" accept=".json" style="display:none"></div>
            <div class="t">SET</div>
            <div class="row"><button data-save title="Save the gesture set as a file">SAVE</button><button data-load title="Load a gesture set">LOAD</button><button data-clear title="Delete every gesture">CLEAR</button><input type="file" id="gp-file" accept=".json" style="display:none"></div>
            <div class="hint">To Max: <b>gesture</b> name number probability (0 = none) · <b>gesture progress</b> 0-1 · <b>gesture speed</b> (1 = as trained) · <b>gesture prob</b> name 0-1 · network: <b>gesture_net</b> name number probability · <b>gesture_net prob</b> name 0-1.</div>`;
    }
    P.addEventListener('click', e => {
        const b = e.target.closest('button'); if (!b) return; const d = b.dataset;
        if ('close' in d) return api.toggle(false);
        if ('on' in d) { on = !on; save(); render(); return; }
        if ('neton' in d) { netOn = !netOn; saveNet(); render(); return; }
        if ('nload' in d) return P.querySelector('#gn-file').click();
        if ('nclear' in d) { net = null; saveNet(); render(); return; }
        if ('addrest' in d) { E.add('rest'); save(); render(); return; }
        if ('add' in d) {
            const inp = P.querySelector('#gp-name'), n = inp.value.trim().replace(/\s+/g, '_');
            if (!n) return toast('Write a name for the gesture.', true);
            if (!E.add(n)) return toast('A gesture with this name exists already.', true);
            save(); render(); return;
        }
        if ('rec' in d) {
            const g = E.gestures[+d.rec];
            if (E.recording) {
                const recName = E.recording.name, same = recName === g.name, r = E.stopExample();
                if (r.ok) { toast(`Example of "${recName}" kept (${(r.frames / G.HZ).toFixed(1)} s).`); save(); }
                else toast('Example too short or with no input: not kept. Is the tracking (or a replay) running?', true);
                render(); if (same) return;
            }
            // an example keeps the real timing of the gesture: a replay is brought back to 1x
            const sp = document.getElementById('replaySpeed');
            if (window._mhtReplay && sp && +sp.value !== 1 && window.replaySetSpeed) { window.replaySetSpeed(1); toast('Replay set to 1x: examples are recorded at their real speed.'); }
            if (!E.startExample(g.name)) return;
            render(); return;
        }
        if ('undo' in d) { E.removeLast(E.gestures[+d.undo].name); save(); render(); return; }
        if ('del' in d) { const g = E.gestures[+d.del]; if (confirm(`Delete the gesture "${g.name}" and its ${g.examples.length} examples?`)) { E.remove(g.name); save(); render(); } return; }
        if ('save' in d) {
            const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(E.toJSON())], { type: 'application/json' }));
            a.download = 'mht_gestures.json'; a.click(); URL.revokeObjectURL(a.href); return;
        }
        if ('load' in d) return P.querySelector('#gp-file').click();
        if ('clear' in d) { if (E.gestures.length && confirm('Delete every gesture and example?')) { E.fromJSON({ format: 'mht-gestures', gestures: [], groups: E.groups, tolerance: E.tolerance }); save(); render(); } return; }
    });
    P.addEventListener('change', e => {
        const t = e.target;
        if (t.dataset.grp) {
            const g = [...P.querySelectorAll('[data-grp]')].filter(x => x.checked).map(x => x.dataset.grp);
            if (!g.length) { t.checked = true; return toast('At least one input is needed.', true); }
            E.setGroups(g); save(); return;
        }
        if (t.id === 'gn-file' && t.files[0]) {
            const f = t.files[0], r = new FileReader();
            r.onload = ev => { try { net = MHTGestureNet.load(JSON.parse(ev.target.result)); netName = f.name.replace(/\.json$/, ''); netOn = true; saveNet(); render(); toast('Network loaded: ' + net.classes.join(', ')); } catch (err) { toast('Network not loaded: ' + err.message, true); } };
            r.readAsText(f); t.value = ''; return;
        }
        if (t.id === 'gp-file' && t.files[0]) {
            const r = new FileReader();
            r.onload = ev => { try { if (!E.fromJSON(JSON.parse(ev.target.result))) throw new Error('not a gesture set'); save(); render(); toast('Gesture set loaded.'); } catch (err) { toast('Not loaded: ' + err.message, true); } };
            r.readAsText(t.files[0]); t.value = '';
        }
    });
    P.addEventListener('input', e => { if ('tol' in e.target.dataset) { E.setTolerance(e.target.value); P.querySelector('#gp-tol').innerText = E.tolerance.toFixed(1); save(); } });

    // ---------------------------------------------------------------- live view
    function updateNet(ns) {
        if (!P.classList.contains('open') || !net) return;
        const now = P.querySelector('#gn-now'); if (now) now.innerText = !netOn ? 'network off' : ns && ns.index ? `${ns.name} · ${ns.prob.toFixed(2)}` : '—';
        net.classes.forEach((_, i) => { const b = P.querySelector(`[data-nprob="${i}"]`); if (b) b.style.width = (netOn && ns ? 100 * ns.probs[i] : 0).toFixed(0) + '%'; });
    }
    function update(st) {
        if (!P.classList.contains('open')) return;
        const now = P.querySelector('#gp-now'), det = P.querySelector('#gp-detail');
        if (E.recording) { now.innerText = '● recording "' + E.recording.name + '" ' + (E.recording.frames.length / G.HZ).toFixed(1) + ' s'; }
        else now.innerText = !on ? 'recognition off' : st.index ? st.name : '—';
        det.innerText = on && st.index ? `probability ${st.prob.toFixed(2)} · progress ${st.progress.toFixed(2)} · speed ${st.speed.toFixed(2)}` : '';
        st.all.forEach((g, i) => {
            const p = P.querySelector(`[data-prob="${i}"]`), q = P.querySelector(`[data-prog="${i}"]`), box = P.querySelector(`.g[data-i="${i}"]`);
            if (p) p.style.width = (100 * g.prob).toFixed(0) + '%';
            if (q) q.style.width = (100 * g.progress * (g.prob > 0.05 ? 1 : 0)).toFixed(0) + '%';
            if (box) box.classList.toggle('win', on && st.index === i + 1);
        });
    }

    const api = window.MHTGest = {
        engine: E,
        get on() { return on; },
        get net() { return net && netOn ? net : null; },
        input(obj, t) { E.input(obj, t); if (net) net.input(obj, t); },
        tickNet(t) { if (!net || !netOn) return null; const ns = net.tick(t); updateNet(ns); return ns; },
        netPayload(ns) { const all = {}; net.classes.forEach((c, i) => all[c] = +ns.probs[i].toFixed(3)); return { name: ns.index ? ns.name : 'none', index: ns.index, prob: +ns.prob.toFixed(3), all }; },
        active: () => E.gestures.length > 0 || !!E.recording || !!(net && netOn),
        toggle(v) { const o = v === undefined ? !P.classList.contains('open') : v; P.classList.toggle('open', o); const b = document.getElementById('btn-gestures'); if (b) b.classList.toggle('active', o); if (o) render(); },
        update,
        // message for Max and the OUTPUT panel
        payload(st) {
            const all = {}; st.all.forEach(g => { if (!G.isRest(g.name)) all[g.name] = { prob: +g.prob.toFixed(3), progress: +g.progress.toFixed(3) }; });
            return { name: st.index ? st.name : 'none', index: st.index ? E.gestures.filter((g, i) => i < st.index && !G.isRest(g.name)).length : 0, prob: +st.prob.toFixed(3), progress: +st.progress.toFixed(3), speed: +st.speed.toFixed(3), all };
        }
    };
})();
