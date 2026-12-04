#!/usr/bin/env python3
"""
Checks that the camera engine (python/mht_engine.py) computes exactly what the tracker computes.

The tracker functions are cut out of 'tracker.html' and run in Node; the engine
functions are cut out of mht_engine.py and run here; both get the same MediaPipe landmarks
(hands and body from a pose file made by analysis/mht_extract_pose.py, face run here on the video).

  ~/.venvs/mht-mediapipe/bin/python check_engine_formulas.py MHT_DIR POSE.npz VIDEO [--node PATH]
"""
import sys, os, json, math, subprocess, tempfile, types, argparse
import numpy as np

ap = argparse.ArgumentParser()
ap.add_argument('mht'); ap.add_argument('npz'); ap.add_argument('video')
ap.add_argument('--node', default=os.path.expanduser('~/.nvm/versions/node/v22.19.0/bin/node'))
ap.add_argument('--face-frames', type=int, default=150)
A = ap.parse_args()
HTML = os.path.join(A.mht, 'tracker.html')
ENGINE = os.path.join(A.mht, 'max_package', 'MHT Tracker', 'python', 'mht_engine.py')
tmp = tempfile.mkdtemp()

# ---------------------------------------------------------------- landmarks
Z = np.load(A.npz); W, H = int(Z['W']), int(Z['H']); asp = W / H
rows = []
for f in range(0, len(Z['t_ms']), 3):
    P = Z['pose'][f]
    pose = None if np.isnan(P).any() else P.round(6).tolist()
    for j in range(2):
        c = Z['hand_label'][f, j]
        if c not in (0, 1): continue
        lm = Z['hands'][f, j]
        if np.isnan(lm).any(): continue
        rows.append({'h': 'Right' if c == 1 else 'Left', 'lm': lm.round(6).tolist(), 'pose': pose})
poses = [r['pose'] for r in rows if r['pose']][::2]

import cv2, mediapipe as mp
from mediapipe.tasks import python as mpt
from mediapipe.tasks.python import vision
fl = vision.FaceLandmarker.create_from_options(vision.FaceLandmarkerOptions(
    base_options=mpt.BaseOptions(model_asset_path=os.path.join(A.mht, 'vendor', 'models', 'face_landmarker.task')),
    running_mode=vision.RunningMode.VIDEO, num_faces=1, output_face_blendshapes=True))
cap = cv2.VideoCapture(A.video); faces = []; k = 0
cap.set(cv2.CAP_PROP_POS_MSEC, 30000)
while len(faces) < A.face_frames:
    ok, fr = cap.read()
    if not ok: break
    k += 1
    if k % 5: continue
    r = fl.detect_for_video(mp.Image(image_format=mp.ImageFormat.SRGB, data=cv2.cvtColor(fr, cv2.COLOR_BGR2RGB)), k * 33)
    if r.face_landmarks and r.face_blendshapes:
        faces.append({'lm': [[p.x, p.y, p.z] for p in r.face_landmarks[0]],
                      'bs': [[c.category_name, c.score] for c in r.face_blendshapes[0]]})
json.dump({'asp': asp, 'rows': rows, 'poses': poses, 'faces': faces}, open(os.path.join(tmp, 'in.json'), 'w'))

# ---------------------------------------------------------------- tracker (JavaScript)
JS = r'''
const fs=require('fs'); const html=fs.readFileSync(process.argv[2],'utf8'); const D=JSON.parse(fs.readFileSync(process.argv[3]));
function grab(name){const i=html.indexOf('function '+name+'(');if(i<0)throw name;let k=html.indexOf('{',html.indexOf(')',i)),d=0,j=k;for(;j<html.length;j++){if(html[j]=='{')d++;else if(html[j]=='}'){d--;if(d==0)break;}}return html.slice(i,j+1);}
var depthReady=()=>false, point3D=()=>null, currentPoseLandmarks=null;
eval(['handScale3D','calculateHandOpenness','calculateHandRotation','checkIndexMiddleJoined','checkIndexThumbPinch',
      'calculateAngle','refinedAngle','calculatePositionalMetrics','calculateWristFlexion','calculateEmotion','calculateEAR'].map(grab).join('\n'));
const P=a=>a.map(p=>({x:p[0],y:p[1],z:p[2],visibility:p[3]}));
const out={hands:D.rows.map(r=>{const lm=P(r.lm);currentPoseLandmarks=r.pose?P(r.pose):null;
  return [calculateHandOpenness(lm,D.asp),calculateHandRotation(lm,r.h,D.asp),calculateWristFlexion(lm,r.h),
          +checkIndexMiddleJoined(lm,false),+checkIndexMiddleJoined(lm,true),+checkIndexThumbPinch(lm,false),+checkIndexThumbPinch(lm,true)];}),
  poses:D.poses.map(p=>calculatePositionalMetrics(P(p))),
  faces:D.faces.map(f=>{const lm=P(f.lm);const e=calculateEmotion(f.bs.map(([n,s])=>({categoryName:n,score:s})));
    return {e:e.dominant,s:e.score,all:e.allScores,l:calculateEAR(lm,33,160,158,133,153,144),r:calculateEAR(lm,362,385,387,263,380,373)};})};
fs.writeFileSync(process.argv[4],JSON.stringify(out));
'''
open(os.path.join(tmp, 'js.js'), 'w').write(JS)
subprocess.run([A.node, os.path.join(tmp, 'js.js'), HTML, os.path.join(tmp, 'in.json'), os.path.join(tmp, 'js.json')], check=True)
J = json.load(open(os.path.join(tmp, 'js.json')))

# ---------------------------------------------------------------- engine (Python)
src = open(ENGINE).read()
a = src.index('# ------------------------------------------------------------------ formulas')
b = src.index('# ------------------------------------------------------------------ output')
ns = {'math': math}; exec(src[a:b], ns)
NS = types.SimpleNamespace
L = lambda arr: [NS(x=p[0], y=p[1], z=p[2], visibility=(p[3] if len(p) > 3 else None)) for p in arr]

def close(u, v):
    if isinstance(u, float) and math.isnan(u): return v is None or (isinstance(v, float) and math.isnan(v))
    return v is not None and abs(u - v) < 1e-9

bad, worst = {}, {}
def check(name, u, v):
    if not close(float(u), v if v is None else float(v)): bad[name] = bad.get(name, 0) + 1
    if v is not None and not (isinstance(u, float) and math.isnan(u)): worst[name] = max(worst.get(name, 0), abs(float(u) - float(v)))

for r, j in zip(rows, J['hands']):
    lm = L(r['lm']); pl = L(r['pose']) if r['pose'] else None
    v = [ns['hand_openness'](lm, asp), ns['hand_rotation'](lm, r['h'], asp), ns['wrist_flexion'](lm, r['h'], pl),
         ns['index_middle_joined'](lm, False), ns['index_middle_joined'](lm, True), ns['index_thumb_pinch'](lm, False), ns['index_thumb_pinch'](lm, True)]
    for name, u, w in zip(['fingers', 'pron', 'wflex', 'gesture_off', 'gesture_on', 'pinch_off', 'pinch_on'], v, j): check(name, u, w)
for p, j in zip(poses, J['poses']):
    m = ns['positional_metrics'](L(p))
    for k, u in m.items(): check(k, u, j[k])
for f, j in zip(faces, J['faces']):
    cats = [NS(category_name=n, score=s) for n, s in f['bs']]
    e, s, al = ns['emotion'](cats); lm = L(f['lm'])
    if e != j['e']: bad['emotion_name'] = bad.get('emotion_name', 0) + 1
    check('emotion_val', s, j['s'])
    for k in al: check('emotion_' + k, al[k], j['all'][k])
    check('ear_left', ns['ear'](lm, 33, 160, 158, 133, 153, 144), j['l'])
    check('ear_right', ns['ear'](lm, 362, 385, 387, 263, 380, 373), j['r'])

print(f'hands {len(rows)}, bodies {len(poses)}, faces {len(faces)}')
print('max difference:', ', '.join(f'{k} {v:.1e}' for k, v in sorted(worst.items())))
print('MISMATCHES:', bad if bad else 'none')
sys.exit(1 if bad else 0)
