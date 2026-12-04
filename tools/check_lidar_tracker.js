#!/usr/bin/env node
// Test of the RPLIDAR code of the tracker (the block between "LIDAR CORE START" and "LIDAR CORE END"
// in tracker.html) on a simulated lidar, in simulated time.
// The simulator writes the same bytes as the device (GET_INFO and GET_HEALTH answers, SCAN
// descriptor, 5-byte nodes: 450 a rotation, 10 rotations a second, +-2 mm noise, 0.3 degree jitter).
//   node tools/check_lidar_tracker.js [file.html]          (default: tracker.html)
//   node tools/check_lidar_tracker.js --raw FILE.bin [file.html]   (bytes recorded from a real lidar)
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');

const args = process.argv.slice(2);
const raw = args[0] === '--raw' ? args[1] : null;
const html = !raw && args[0] ? args[0] : path.join(__dirname, '..', 'tracker.html');
const src = fs.readFileSync(raw ? (args[2] || path.join(__dirname, '..', 'tracker.html')) : html, 'utf8');
const a = src.indexOf('// ==== LIDAR CORE START'), b = src.indexOf('// ==== LIDAR CORE END');
if (a < 0 || b < 0) { console.error('LIDAR CORE block not found'); process.exit(2); }
const ctx = {};
vm.createContext(ctx);
vm.runInContext(src.slice(a, b) + '\nthis.LidarParser = LidarParser; this.LidarDetector = LidarDetector;', ctx);
const { LidarParser, LidarDetector } = ctx;

let ok = true;
const check = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); ok = ok && !!c; };

// ---------------------------------------------------------------- real bytes
if (raw) {
    const data = fs.readFileSync(raw);
    let info = null, health = null, rots = 0, pts = 0, t = 0, touches = 0, maxCount = 0, scan = false;
    const det = new LidarDetector({ mode: 'hands', range: 1000 });
    const p = new LidarParser({
        info: (i) => { info = i; }, health: (s, c) => { health = [s, c]; }, scan: () => { scan = true; },
        rotation: (r) => { rots++; pts += r.length; t += 100; const o = det.rotation(r, t); touches += o.touch.length; maxCount = Math.max(maxCount, o.count); }
    });
    for (let i = 0; i < data.length; i += 4096) p.push(data.subarray(i, i + 4096));
    console.log('info', info, 'health', health, 'rotations', rots, 'points per rotation', Math.round(pts / Math.max(rots, 1)));
    check(info && scan && rots > 10, 'info, scan descriptor and rotations read');
    console.log(`touches ${touches}, most blobs at once ${maxCount} (an empty, still scene should give 0)`);
    process.exit(ok ? 0 : 1);
}

// ---------------------------------------------------------------- simulator
let seed = 1;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const gauss = () => { let s = 0; for (let i = 0; i < 6; i++) s += rnd(); return (s - 3) * 0.7; };
function wallDist(ang) {
    const dx = Math.sin(ang), dy = Math.cos(ang);
    let best = Infinity;
    for (const [w, c] of [[900, dx], [-900, dx], [1000, dy], [-500, dy]]) if (Math.abs(c) > 1e-9 && w / c > 0) best = Math.min(best, w / c);
    return best;
}
function ray(ang, discs) {
    const dx = Math.sin(ang), dy = Math.cos(ang);
    let best = wallDist(ang);
    for (const [cx, cy, r] of discs) {
        const bb = cx * dx + cy * dy, c = cx * cx + cy * cy - r * r, disc = bb * bb - c;
        if (disc >= 0 && bb > 0) best = Math.min(best, bb - Math.sqrt(disc));
    }
    return best;
}
const node = (start, angle, dist, q) => {
    const an = Math.round(angle * 64) & 0x7FFF, d = Math.round(dist * 4) & 0xFFFF;
    return [(q << 2) | ((start ? 0 : 1) << 1) | (start ? 1 : 0), ((an & 0x7F) << 1) | 1, an >> 7, d & 0xFF, d >> 8];
};
const desc = (len, mode, type) => [0xA5, 0x5A, len & 0xFF, (len >> 8) & 0xFF, (len >> 16) & 0xFF, ((len >> 24) & 0x3F) | (mode << 6), type];

// runs a scene: discs(t) -> [[x, y, r, name]]; returns the events with their time
function run(scene, seconds, opt) {
    const det = new LidarDetector(opt);
    const ev = [];
    let info = null, health = null, now = 0;
    const p = new LidarParser({
        info: (i) => { info = i; }, health: (s, c) => { health = [s, c]; },
        rotation: (pts) => {
            const o = det.rotation(pts, now);
            o.touch.forEach(x => ev.push({ t: now / 1000, k: 'touch', v: x }));
            o.release.forEach(x => ev.push({ t: now / 1000, k: 'release', v: x }));
            o.blobs.forEach(x => ev.push({ t: now / 1000, k: 'blob', v: x }));
        }
    });
    // the answers before the scan, split at awkward places
    const head = [0x11, ...desc(20, 0, 0x04), 0x41, 2, 1, 18, ...Array.from({ length: 16 }, (_, i) => i), ...desc(3, 0, 0x06), 0, 0, 0, ...desc(5, 1, 0x81)];
    p.push(Uint8Array.from(head.slice(0, 9))); p.push(Uint8Array.from(head.slice(9)));
    for (let r = 0; r * 0.1 < seconds; r++) {
        now = r * 100;
        const discs = scene(r * 0.1);
        const bytes = [];
        for (let i = 0; i < 450; i++) {
            const ang = (i * 0.8 + (rnd() - 0.5) * 0.6 + 360) % 360;
            const d = ray(ang * Math.PI / 180, discs) + gauss() * 2;
            bytes.push(...node(i === 0, ang, d < 12000 ? d : 0, d < 12000 ? 47 : 0));
        }
        if (r === 7) bytes.splice(3, 0, 0xFF);                  // a stray byte: the parser must find its step again
        // delivered in chunks of 300 bytes, as Web Serial does
        for (let k = 0; k < bytes.length; k += 300) p.push(Uint8Array.from(bytes.slice(k, k + 300)));
    }
    return { ev, info, health, det };
}
const R = 45;
const xyOf = (v, range) => [(v[1] - 0.5) * 2 * range, (v[2] - 0.5) * 2 * range];

// 1. hands on a table, a chair leg there from the start (part of the scene)
{
    const scene = (t) => {
        const d = [[-420, 650, 25]];                                   // chair leg, always there
        if (t >= 2 && t < 6) d.push([-200 + 100 * (t - 2), 300, R]);   // A crosses at 100 mm/s
        if (t >= 3 && t < 5) d.push([150, 420, R]);                     // B still
        if (t >= 6.5 && t < 7) d.push([0, 200, R]);                     // C quick tap
        return d;
    };
    const { ev, info, health } = run(scene, 8, { mode: 'hands', range: 1000 });
    check(info && info.model === 0x41 && info.fw === '1.2' && health && health[0] === 0, `info ${JSON.stringify(info)} health ${health}`);
    const touch = ev.filter(e => e.k === 'touch'), rel = ev.filter(e => e.k === 'release');
    console.log('     touch', touch.map(e => [+e.t.toFixed(1), ...e.v]), 'release', rel.map(e => [+e.t.toFixed(1), ...e.v]));
    check(touch.length === 3 && rel.length === 3, `3 touches and 3 releases (${touch.length}, ${rel.length}); the chair leg is ignored`);
    const errs = [];
    ev.filter(e => e.k === 'blob').forEach(e => {
        const [x, y] = [e.v[3], e.v[4]], truth = scene(e.t).slice(1);
        if (!truth.length) return;
        const [tx, ty] = truth.reduce((m, d) => (Math.hypot(d[0] - x, d[1] - y) < Math.hypot(m[0] - x, m[1] - y) ? d : m));
        const rr = Math.hypot(tx, ty);
        errs.push(Math.hypot(tx - tx / rr * R * 0.75 - x, ty - ty / rr * R * 0.75 - y));   // the lidar sees the near side
    });
    errs.sort((p, q) => p - q);
    check(errs.length > 50 && errs[errs.length >> 1] < 15 && errs[Math.floor(errs.length * 0.95)] < 40,
        `position: median ${errs[errs.length >> 1].toFixed(1)} mm, 95% ${errs[Math.floor(errs.length * 0.95)].toFixed(1)} mm (${errs.length} blobs)`);
    const spd = ev.filter(e => e.k === 'blob' && e.t > 2.6 && e.t < 5.5 && Math.abs(e.v[4] - 300) < 60 && e.v[3] < 100).map(e => e.v[7]).sort((p, q) => p - q);
    check(spd.length && spd[spd.length >> 1] > 70 && spd[spd.length >> 1] < 130, `speed of hand A: median ${spd[spd.length >> 1]} mm/s (100)`);
    const t0 = touch[0];
    const [x0, y0] = xyOf(t0.v, 1000);
    check(Math.abs(x0 - (-200 + 100 * (t0.t - 2))) < 40 && Math.abs(y0 - 300) < 50, `x y of the first touch in the range square (${x0.toFixed(0)}, ${y0.toFixed(0)} mm)`);
}

// 2. plug and play: a hand already there when the lidar starts, then taken away and put back
{
    const scene = (t) => ((t < 2 || t >= 4) ? [[100, 350, R]] : []);
    const { ev } = run(scene, 6, { mode: 'hands', range: 1000 });
    const touch = ev.filter(e => e.k === 'touch');
    console.log('     touch', touch.map(e => [+e.t.toFixed(1), ...e.v]));
    check(touch.length === 1 && touch[0].t >= 4 && touch[0].t < 4.5, 'hand present at the start: learnt as scene, taken away (scene updated), put back -> one touch at 4 s');
}

// 3. something new that stays still becomes part of the scene ("still objects" 2 s here)
{
    const scene = (t) => (t >= 2 ? [[-100, 500, 60]] : []);
    const { ev } = run(scene, 7, { mode: 'hands', range: 1000, absorb: 2 });
    const touch = ev.filter(e => e.k === 'touch'), rel = ev.filter(e => e.k === 'release');
    console.log('     touch', touch.map(e => [+e.t.toFixed(1), ...e.v]), 'release', rel.map(e => [+e.t.toFixed(1), ...e.v]));
    check(touch.length === 1 && rel.length === 1 && rel[0].t > 3.9 && rel[0].t < 4.7, 'a still object: touch at 2 s, absorbed and released after ~2 s, then silent');
    const { ev: ev2 } = run(scene, 7, { mode: 'hands', range: 1000, absorb: 0 });
    check(ev2.filter(e => e.k === 'release').length === 0, '"still objects: never" keeps it');
}

// 4. feet on a platform: bigger, farther, out of range ignored
{
    const scene = (t) => {
        const d = [];
        if (t >= 2 && t < 5) { d.push([-120, 600, 50]); d.push([120, 650 - 80 * (t - 2), 50]); }
        if (t >= 2) d.push([0, -450, 50]);                                     // 450 mm behind the lidar
        return d;
    };
    const { ev } = run(scene, 6, { mode: 'feet', range: 800 });
    const touch = ev.filter(e => e.k === 'touch');
    console.log('     touch', touch.map(e => [+e.t.toFixed(1), ...e.v]));
    check(touch.length === 3, `feet: two feet and one more object within 800 mm -> 3 touches (${touch.length})`);
    const { ev: ev3 } = run(scene, 6, { mode: 'feet', range: 350 });
    check(ev3.filter(e => e.k === 'touch').length === 0, 'range 350 mm: all of them are farther, nothing');
}

console.log(ok ? 'OK' : 'FAILED');
process.exit(ok ? 0 : 1);
