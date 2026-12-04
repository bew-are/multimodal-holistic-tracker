#!/usr/bin/env python3
"""Checks the dynamics of mht_engine.py against the code cut out of the tracker, on real landmarks plus random images.

  ~/.venvs/mht-mediapipe/bin/python check_dynamics_formulas.py MHT_DIR POSE.npz [POSE.npz ...]
"""
import sys, os, json, math, subprocess, tempfile, types
import numpy as np
MHT, files = sys.argv[1], sys.argv[2:]
NODE = os.environ.get('NODE', os.path.expanduser('~/.nvm/versions/node/v22.19.0/bin/node'))
tmp = tempfile.mkdtemp(); rng = np.random.default_rng(1)
# frames: body and hands as recorded; reference point and frame times vary; body hidden in some stretches
frames = []
for fn in files:
    Z = np.load(fn); t = Z['t_ms']; seq = []
    for f in range(len(t)):
        P = Z['pose'][f]; P = None if np.isnan(P).any() or (f // 400) % 4 == 3 else P[:, :2].tolist()
        tg = {}
        for j in range(2):
            c = Z['hand_label'][f, j]; lm = Z['hands'][f, j]
            if c in (0, 1) and not np.isnan(lm).any() and ('R' if c else 'L') not in tg: tg['R' if c else 'L'] = lm[:, :2].tolist()
        dt = float(t[f] - t[f - 1]) / 1000 if f else 0.033
        seq.append({'P': P, 'h': tg, 'dt': dt, 'ref': [0.3, 0.7] if (f // 250) % 3 == 1 else None})
    frames.append(seq)
imgs = []
for k in range(400):
    im = rng.integers(0, 256, (36, 64, 3)); n = int(rng.integers(0, 40))
    if k % 2: im = np.full((36, 64, 3), 60); im[rng.integers(0, 36, n), rng.integers(0, 64, n)] = [151 + k % 100, 131 + k % 100, k % 125]
    imgs.append(im.tolist())
json.dump({'seqs': frames, 'imgs': imgs}, open(tmp + '/in.json', 'w'))
JS = r'''
const fs=require('fs'); const html=fs.readFileSync(process.argv[2],'utf8'); const D=JSON.parse(fs.readFileSync(process.argv[3]));
function grab(n){const i=html.indexOf('function '+n+'(');if(i<0)throw n;let d=0,j=html.indexOf('{',html.indexOf(')',i));for(;j<html.length;j++){if(html[j]=='{')d++;else if(html[j]=='}'){d--;if(!d)break;}}return html.slice(i,j+1);}
var window={config:{showPoints:false}}, canvas={width:1280,height:720}, ctx={}, isRecording=false, refPointMode=false, refPointPos=null, dt=0, px=null;
var _spdPrev={L:null,R:null}, _spd={L:0,R:0};
var document={createElement:()=>({getContext:()=>({drawImage(){},getImageData:()=>({data:px})})})};
eval(['detectReferencePoint','linearSpeed','computeSideMetrics'].map(grab).join('\n'));
const X=p=>p&&{x:p[0],y:p[1]}, out={seqs:[],imgs:[]};
for(const seq of D.seqs){const th={L:null,R:null},v={L:0,R:0};for(const s of ['L','R']){_spdPrev[s]=null;_spd[s]=0;}
 out.seqs.push(seq.map(f=>{dt=f.dt;refPointPos=X(f.ref);const r=[];
  for(const [s,a,b,c] of [['L',11,13,15],['R',12,14,16]]){let tg=null,sh=null,el=null;if(f.P){tg=X(f.P[c]);sh=X(f.P[a]);el=X(f.P[b]);}if(f.h[s])tg=X(f.h[s][8]);
   const m=computeSideMetrics(tg,sh,el,th[s],v[s],s);th[s]=m.theta;v[s]=m.vel;const sp=linearSpeed(s,tg,dt);r.push(tg?[m.amp,m.vel,sp]:null);}return r;}));}
for(const im of D.imgs){px=[];im.forEach(r=>r.forEach(p=>px.push(p[0],p[1],p[2],255)));detectReferencePoint(null);out.imgs.push(refPointPos&&[refPointPos.x,refPointPos.y]);}
fs.writeFileSync(process.argv[4],JSON.stringify(out));
'''
open(tmp + '/js.js', 'w').write(JS)
subprocess.run([NODE, tmp + '/js.js', os.path.join(MHT, 'tracker.html'), tmp + '/in.json', tmp + '/out.json'], check=True)
J = json.load(open(tmp + '/out.json'))
src = open(os.path.join(MHT, 'max_package', 'MHT Tracker', 'python', 'mht_engine.py')).read()
ns = {'math': math}; exec(src[src.index('# ------------------------------------------------------------------ formulas'):src.index('# ------------------------------------------------------------------ output')], ns)
X = lambda p: types.SimpleNamespace(x=p[0], y=p[1])
n = bad = missing = 0; worst = 0.0
def cmp(u, v):
    global n, bad, worst
    n += 1
    if (u is None) != (v is None): bad += 1
    elif u is not None:
        d = max(abs(a - b) for a, b in zip(u, v)); worst = max(worst, d); bad += d > 1e-9
modes = {'ref': 0, 'shoulder': 0, 'centre': 0, 'none': 0}
for seq, js in zip(frames, J['seqs']):
    D = {'L': ns['SideDyn'](), 'R': ns['SideDyn']()}
    for f, r in zip(seq, js):
        for (s, a, b, c), jr in zip((('L', 11, 13, 15), ('R', 12, 14, 16)), r):
            P = f['P']; tg = X(f['h'][s][8]) if s in f['h'] else X(P[c]) if P else None
            cmp(D[s].step(tg, X(P[a]) if P else None, X(P[b]) if P else None, f['ref'], f['dt']), jr)
            modes['none' if tg is None else 'ref' if f['ref'] else 'shoulder' if P else 'centre'] += 1
found = 0
for im, jr in zip(imgs, J['imgs']):
    u = ns['yellow_point'](np.array(im, dtype=np.uint8)); found += u is not None; cmp(u, jr)
print(f'side-frames {sum(modes.values())} {modes}; images {len(imgs)} (yellow found in {found})')
print(f'max difference {worst:.1e}; MISMATCHES: {bad or "none"} of {n}')
sys.exit(1 if bad else 0)
