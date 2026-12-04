#!/usr/bin/env python3
"""
MHT camera engine: the camera part of the tracker without the browser (prototype).

Reads the camera (or a video file), runs MediaPipe Hands, Pose and Face (the same model files as the
tracker, vendor/models) and sends to the MHT bridge the same messages as tracker.html,
computed with the same formulas (copied from it; checked by tools/check_engine_formulas.sh):

  hand_metrics  side, fingers, pron, wflex, eflex, sabd, x, y, index{x,y}, gesture_creature, pinch, gesture_pinch
                and, from the body, knee for each side
  head_spine    head_lat, head_flex, head_rot, spine_lat, spine_flex, spine_rot
  coordinates   nose, shoulders, wrists, hips, feet {x,y} + head/spine (body)
                emotion{name,val}, emotions{...}, leftEyeClosed, rightEyeClosed (face)

As in the tracker without the Luxonis camera, angles are 2D. Not done yet (see ROADMAP.md): audio,
sensors, multimodal, depth, recording.

Dynamics (stage 3): the tracker shows and records them but does not send them to Max; here they go to stdout
("dyn SIDE amp VALUE vel VALUE spd VALUE", read by mht_object.js): amp distance of the target from the reference
point, else the shoulder, else the image centre (normalised image units); vel angular velocity of the elbow
(deg/s, only while the body is seen); spd speed of the target (screen widths per second). Target: index
fingertip, else wrist. Nothing is sent for a side that is not seen.
Commands on stdin: ref 0|1 (yellow reference point), point X Y, point clear (at most 10 custom points; X as
in the tracker, on the mirrored image). With --preview a click adds a point.

  python mht_engine.py --models DIR [--parts hands,pose,face] [--port 8081] [--camera 0]
                       [--video FILE] [--width 1280 --height 720] [--preview] [--dry] [--jsonl FILE]
"""
import argparse, json, math, os, sys, threading, time, http.client
import cv2
import mediapipe as mp
from mediapipe.tasks import python as mpt
from mediapipe.tasks.python import vision

ap = argparse.ArgumentParser()
ap.add_argument('--models', required=True, help='folder with hand_landmarker.task, pose_landmarker_lite.task, face_landmarker.task')
ap.add_argument('--parts', default='hands,pose,face')
ap.add_argument('--port', type=int, default=8081)
ap.add_argument('--camera', type=int, default=0)
ap.add_argument('--video')
ap.add_argument('--width', type=int, default=1280)
ap.add_argument('--height', type=int, default=720)
ap.add_argument('--preview', action='store_true')
ap.add_argument('--dry', action='store_true')
ap.add_argument('--jsonl', help='also write every message, with its frame time, to this file (tests)')
A = ap.parse_args()
PARTS = set(p.strip() for p in A.parts.split(',') if p.strip())


def watch_parent(pid=os.getppid()):
    # Max (or its node.script) closed or crashed: release the camera instead of running on alone
    while os.getppid() == pid: time.sleep(1)
    os._exit(0)
threading.Thread(target=watch_parent, daemon=True).start()


def say(*a):
    print(*a, flush=True)


# ------------------------------------------------------------------ formulas (same as the tracker)
# ---- hands
def hand_scale_3d(lm, asp):
    q = lambda k: (lm[k].x * asp, lm[k].y, (lm[k].z or 0) * asp)
    def d(a, b):
        A_, B_ = q(a), q(b)
        return math.hypot(A_[0] - B_[0], A_[1] - B_[1], A_[2] - B_[2])
    return (d(0, 5) + d(0, 9) + d(0, 17) + d(5, 17)) / 4


def hand_openness(lm, asp):
    sc = hand_scale_3d(lm, asp)
    if not sc > 0: return 0.0
    w = lm[0]
    td = sum(math.hypot((lm[k].x - w.x) * asp, lm[k].y - w.y, ((lm[k].z or 0) - (w.z or 0)) * asp) for k in (4, 8, 12, 16, 20))
    return max(0.0, min(1.0, ((td / 5) / sc - 0.97) / 1.21))


def hand_rotation(lm, handedness, asp):
    w, i, p = lm[0], lm[5], lm[17]
    a = ((i.x - w.x) * asp, i.y - w.y, ((i.z or 0) - (w.z or 0)) * asp)
    b = ((p.x - w.x) * asp, p.y - w.y, ((p.z or 0) - (w.z or 0)) * asp)
    cr = lambda u, v: (u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0])
    n = cr(b, a) if handedness == 'Left' else cr(a, b)
    ln = math.hypot(*n)
    if not ln > 0: return 0.5
    theta = math.acos(max(-1.0, min(1.0, n[1] / ln)))
    return round(1 - theta / math.pi, 4)


def h2(lm, a, b):
    return math.hypot(lm[a].x - lm[b].x, lm[a].y - lm[b].y)


def index_middle_joined(lm, was):
    palm = h2(lm, 9, 0)
    if palm < 0.02: return False
    if not (h2(lm, 8, 0) > h2(lm, 5, 0) * 1.12 and h2(lm, 12, 0) > h2(lm, 9, 0) * 1.12): return False
    tip, dip = h2(lm, 8, 12) / palm, h2(lm, 7, 11) / palm
    return tip < (0.44 if was else 0.34) and dip < (0.42 if was else 0.32)


def index_thumb_pinch(lm, was):
    phal = max(h2(lm, 8, 7), h2(lm, 7, 6), h2(lm, 4, 3), 0.015)
    if h2(lm, 8, 5) < phal * 0.70: return False
    return h2(lm, 8, 4) <= (phal * 1.65 if was else phal * 1.20)



# ---- body (calculateAngle, calculatePositionalMetrics, calculateWristFlexion; 2D as without Luxonis)
def calculate_angle(a, b, c):
    if a is None or b is None or c is None: return 0
    r = math.atan2(c.y - b.y, c.x - b.x) - math.atan2(a.y - b.y, a.x - b.x)
    ang = abs(r * 180.0 / math.pi)
    if ang > 180.0: ang = 360.0 - ang
    return ang / 180.0


def positional_metrics(lm):
    nose, l_hip, r_hip, l_eye, r_eye = lm[0], lm[23], lm[24], lm[2], lm[5]
    l_wrist, r_wrist, l_sh, r_sh, l_el, r_el = lm[15], lm[16], lm[11], lm[12], lm[13], lm[14]
    l_knee, r_knee, l_ank, r_ank, l_ear, r_ear = lm[25], lm[26], lm[27], lm[28], lm[7], lm[8]
    dist = lambda a, b: math.hypot(a.x - b.x, a.y - b.y)
    def calc_y(w, hip, eye):
        rng = hip.y - eye.y
        return 0 if rng <= 0 else (hip.y - w.y) / rng
    def calc_x(w, sh, el, is_left):
        arm = dist(sh, el) + dist(el, w); diff = w.x - nose.x
        val = (diff if diff > 0 else 0) if is_left else (abs(diff) if diff < 0 else 0)
        return val / arm if arm else float('nan')
    clip = lambda v: max(0.0, min(1.0, v))
    mid_ear = ((l_ear.x + r_ear.x) / 2, (l_ear.y + r_ear.y) / 2)
    mid_sh = ((l_sh.x + r_sh.x) / 2, (l_sh.y + r_sh.y) / 2)
    mid_hip = ((l_hip.x + r_hip.x) / 2, (l_hip.y + r_hip.y) / 2)
    return {
        'ly': calc_y(l_wrist, l_hip, l_eye), 'ry': calc_y(r_wrist, r_hip, r_eye),
        'lx': calc_x(l_wrist, l_sh, l_el, True), 'rx': calc_x(r_wrist, r_sh, r_el, False),
        'l_elb_flex': calculate_angle(l_sh, l_el, l_wrist), 'r_elb_flex': calculate_angle(r_sh, r_el, r_wrist),
        'l_sh_abd': calculate_angle(l_el, l_sh, l_hip), 'r_sh_abd': calculate_angle(r_el, r_sh, r_hip),
        'l_knee_flex': calculate_angle(l_hip, l_knee, l_ank), 'r_knee_flex': calculate_angle(r_hip, r_knee, r_ank),
        'head_lat_bend': clip(math.atan2(r_ear.y - l_ear.y, r_ear.x - l_ear.x) / (math.pi / 2) + 0.5),
        'head_flex': clip((nose.y - mid_ear[1]) * 5 + 0.5),
        'head_rot': clip((nose.x - mid_ear[0]) * 5 + 0.5),
        'spine_lat_tilt': clip(math.atan2(r_sh.y - l_sh.y, r_sh.x - l_sh.x) / (math.pi / 3) + 0.5),
        'spine_flex': clip((mid_sh[1] - mid_hip[1]) + 0.5),
        'spine_rot': clip((r_sh.z - l_sh.z) * 2 + 0.5),
    }


def wrist_flexion(hand_lm, handedness, pose_lm):
    if pose_lm is None: return 0
    elbow = pose_lm[13] if handedness == 'Left' else pose_lm[14]
    return round(calculate_angle(elbow, hand_lm[0], hand_lm[9]), 4)


# ---- face (calculateEmotion, calculateEAR)
def emotion(cats):
    m = {c.category_name: c.score for c in cats}
    g = lambda k: m.get(k, float('nan'))
    sc = {'HAPPY': (g('mouthSmileLeft') + g('mouthSmileRight')) / 2,
          'SAD': (g('mouthFrownLeft') + g('mouthFrownRight') + g('browInnerUp')) / 3,
          'ANGRY': (g('browDownLeft') + g('browDownRight')) / 2, 'SURPRISE': g('browInnerUp'),
          'DISGUST': g('noseSneerLeft'), 'FEAR': g('browOuterUpLeft'), 'NEUTRAL': 0}
    mx, e = 0, 'NEUTRAL'
    for k, v in sc.items():
        if k != 'NEUTRAL' and v > mx: mx, e = v, k
    if mx < 0.15: e, mx = 'NEUTRAL', 1 - mx
    return e, mx, sc


def ear(lm, p1, p2, p3, p4, p5, p6):
    d = lambda a, b: math.hypot(lm[a].x - lm[b].x, lm[a].y - lm[b].y)
    den = 2 * d(p1, p4)
    return (d(p2, p6) + d(p3, p5)) / den if den > 0 else 0


# ---- dynamics (detectReferencePoint, computeSideMetrics, linearSpeed)
def yellow_point(rgb):  # 64x36 RGB image (uint8)
    d = rgb.astype(int); sh, sw = d.shape[:2]
    ys, xs = ((d[..., 0] > 150) & (d[..., 1] > 130) & (d[..., 2] < 120) & (d[..., 0] - d[..., 2] > 40)).nonzero()
    c = len(xs)
    return (int(xs.sum()) / c / sw, int(ys.sum()) / c / sh) if c > 10 else None


class SideDyn:
    def __init__(self):
        self.theta, self.vel, self.prev, self.spd = None, 0.0, None, 0.0

    def step(self, target, shoulder, elbow, ref, dt):
        if target is None:
            self.prev = None; self.spd = 0.0
            return None
        if ref: amp = math.hypot(target.x - ref[0], target.y - ref[1])
        elif shoulder is not None: amp = math.hypot(target.x - shoulder.x, target.y - shoulder.y)
        else: amp = math.hypot(target.x - 0.5, target.y - 0.5)
        if shoulder is not None and elbow is not None:
            th = math.atan2(target.y - elbow.y, target.x - elbow.x) - math.atan2(elbow.y - shoulder.y, elbow.x - shoulder.x)
            if self.theta is not None and dt > 0:
                d = th - self.theta
                while d > math.pi: d -= 2 * math.pi
                while d < -math.pi: d += 2 * math.pi
                self.vel = self.vel * 0.8 + (abs(d) / dt) * (180 / math.pi) * 0.2
            self.theta = th
        if self.prev and dt > 0:
            self.spd = self.spd * 0.7 + (math.hypot(target.x - self.prev[0], target.y - self.prev[1]) / dt) * 0.3
        self.prev = (target.x, target.y)
        return amp, self.vel, self.spd


# ------------------------------------------------------------------ output
class Sender:
    def __init__(self, port, dry, jsonl):
        self.port, self.dry, self.conn, self.err_t = port, dry, None, 0
        self.jf = open(jsonl, 'w') if jsonl else None

    def send(self, typ, payload, t_s):
        body = json.dumps({'type': typ, 'payload': payload})
        if self.jf: self.jf.write(json.dumps({'t': round(t_s, 4), 'type': typ, **payload}) + '\n')
        if self.dry: return
        for _ in range(2):
            try:
                if self.conn is None:
                    self.conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=0.5)
                self.conn.request('POST', '/data', body, {'Content-Type': 'application/json'})
                self.conn.getresponse().read()
                return
            except Exception as e:
                self.conn = None
                if time.time() - self.err_t > 5:
                    self.err_t = time.time(); say(f'bridge_error {type(e).__name__}')



# ------------------------------------------------------------------ commands (stdin)
ref_on, ref, points, dyn, target_mode = False, None, [], {'left': SideDyn(), 'right': SideDyn()}, None


def add_point(x, y):
    if len(points) >= 10: say('engine_points full'); return
    points.append({'x': max(0.0, min(1.0, x)), 'y': max(0.0, min(1.0, y))}); say(f'engine_points {len(points)}')


def command(line):
    global ref_on
    t = line.split()
    try:
        if t[0] == 'ref': ref_on = float(t[1]) != 0; say(f'engine_ref {int(ref_on)}')
        elif t[0] == 'point' and t[1] == 'clear': points.clear(); say('engine_points 0')
        elif t[0] == 'point':
            x, y = float(t[1]), float(t[2])
            if not (math.isfinite(x) and math.isfinite(y)): raise ValueError
            add_point(x, y)
        else: raise ValueError
    except (IndexError, ValueError): say('engine_bad_command')


def read_commands():
    for line in sys.stdin:
        if line.strip(): command(line)
threading.Thread(target=read_commands, daemon=True).start()


def on_click(ev, x, y, flags, size):
    if ev == cv2.EVENT_LBUTTONDOWN and size: add_point(1 - x / size[0], y / size[1])  # preview is not mirrored


# ------------------------------------------------------------------ main loop
def mk(cls, opts_cls, model, **kw):
    return cls.create_from_options(opts_cls(base_options=mpt.BaseOptions(model_asset_path=f'{A.models}/{model}'),
                                            running_mode=vision.RunningMode.VIDEO, **kw))

hands = mk(vision.HandLandmarker, vision.HandLandmarkerOptions, 'hand_landmarker.task', num_hands=2) if 'hands' in PARTS else None
pose = mk(vision.PoseLandmarker, vision.PoseLandmarkerOptions, 'pose_landmarker_lite.task', num_poses=1) if 'pose' in PARTS else None
face = mk(vision.FaceLandmarker, vision.FaceLandmarkerOptions, 'face_landmarker.task', num_faces=1,
          output_face_blendshapes=True) if 'face' in PARTS else None

cap = cv2.VideoCapture(A.video if A.video else A.camera)
if not A.video:
    cap.set(cv2.CAP_PROP_FRAME_WIDTH, A.width); cap.set(cv2.CAP_PROP_FRAME_HEIGHT, A.height)
if not cap.isOpened():
    say('camera_error could not open ' + (A.video or f'camera {A.camera}') + ' (on macOS allow the camera for Max in System Settings)')
    sys.exit(2)
fps_file = cap.get(cv2.CAP_PROP_FPS) or 30
W, H = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH)), int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
say(f'engine_ready {W} {H} ' + ','.join(sorted(PARTS)))

out = Sender(A.port, A.dry, A.jsonl)
KEYMAP = {'nose': 0, 'left_shoulder': 11, 'right_shoulder': 12, 'left_wrist': 15, 'right_wrist': 16,
          'left_hip': 23, 'right_hip': 24, 'left_foot': 31, 'right_foot': 32}
state = {s: {'gesture': False, 'pinch': False, 'hold': 0} for s in ('left', 'right')}
last_t = None
if A.preview:
    cv2.namedWindow('MHT engine', cv2.WINDOW_AUTOSIZE); cv2.setMouseCallback('MHT engine', on_click, (W, H))
t0, last_ts, n_frames, tick, frame_i = time.monotonic(), -1, 0, time.monotonic(), 0
seen_n = {'hands': 0, 'pose': 0, 'face': 0}
while True:
    ok, frame = cap.read()
    if not ok:
        if A.video: break
        time.sleep(0.01); continue
    frame_i += 1
    if A.video:
        ts = int(frame_i * 1000 / fps_file); t_s = frame_i / fps_file
    else:
        ts = int((time.monotonic() - t0) * 1000); t_s = ts / 1000
    if ts <= last_ts: ts = last_ts + 1
    last_ts = ts
    h_, w_ = frame.shape[:2]; asp = (w_ / h_) if h_ else 16 / 9
    rgb = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
    img = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
    dt = t_s - last_t if last_t is not None and t_s > last_t else 0.033
    last_t = t_s
    ref = yellow_point(cv2.resize(rgb, (64, 36), interpolation=cv2.INTER_AREA)) if ref_on else None
    send = lambda typ, p: out.send(typ, p, t_s)

    # BODY / POSE (before the hands, as in the tracker: the hands use this frame's body)
    plm, m = None, None
    if pose:
        r = pose.detect_for_video(img, ts)
        if r.pose_landmarks:
            plm = r.pose_landmarks[0]; m = positional_metrics(plm); seen_n['pose'] += 1
            hs = {'head_lat': m['head_lat_bend'], 'head_flex': m['head_flex'], 'head_rot': m['head_rot'],
                  'spine_lat': m['spine_lat_tilt'], 'spine_flex': m['spine_flex'], 'spine_rot': m['spine_rot']}
            send('head_spine', hs)
            send('hand_metrics', {'side': 'left', 'knee': m['l_knee_flex']})
            send('hand_metrics', {'side': 'right', 'knee': m['r_knee_flex']})
            coords = {k: {'x': plm[i].x, 'y': plm[i].y} for k, i in KEYMAP.items()}
            if ref: coords['refPoint'] = {'x': ref[0], 'y': ref[1]}
            if points: coords['customPoints'] = list(points)
            coords.update(hs)
            send('coordinates', coords)
            if A.preview:
                for p in plm: cv2.circle(frame, (int(p.x * w_), int(p.y * h_)), 3, (255, 229, 0), -1)

    # HANDS
    hand_of = {}
    if hands:
        r = hands.detect_for_video(img, ts)
        seen = set()
        for lm, hd in zip(r.hand_landmarks, r.handedness):
            h = hd[0].category_name
            side = 'left' if h == 'Left' else 'right'
            if side in seen: continue
            seen.add(side); st = state[side]; hand_of[side] = lm
            st['gesture'] = index_middle_joined(lm, st['gesture'])
            if index_thumb_pinch(lm, st['pinch']):
                st['hold'] = 6; st['pinch'] = True
            elif st['hold'] > 0:
                st['hold'] -= 1; st['pinch'] = True
            else:
                st['pinch'] = False
            e_flex = s_abd = h_y = ext_x = 0
            if m is not None:
                if h == 'Left': e_flex, s_abd, ext_x, h_y = m['l_elb_flex'], m['l_sh_abd'], m['lx'], m['ly']
                else: e_flex, s_abd, ext_x, h_y = m['r_elb_flex'], m['r_sh_abd'], m['rx'], m['ry']
            pinch = 1 if st['pinch'] else 0
            send('hand_metrics', {'side': side, 'fingers': hand_openness(lm, asp), 'pron': hand_rotation(lm, h, asp),
                                  'wflex': wrist_flexion(lm, h, plm), 'eflex': e_flex, 'sabd': s_abd,
                                  'y': h_y, 'x': ext_x, 'index': {'x': lm[8].x, 'y': lm[8].y},
                                  'gesture_creature': 1 if st['gesture'] else 0, 'pinch': pinch, 'gesture_pinch': pinch})
            if A.preview:
                for p in lm: cv2.circle(frame, (int(p.x * w_), int(p.y * h_)), 3, (85, 0, 255), -1)
        for side in ('left', 'right'):
            if side not in seen: state[side] = {'gesture': False, 'pinch': False, 'hold': 0}
        seen_n['hands'] += len(seen)

    # FACE
    if face:
        r = face.detect_for_video(img, ts)
        if r.face_landmarks:
            flm = r.face_landmarks[0]; seen_n['face'] += 1
            fp = {}
            if r.face_blendshapes:
                e, sc, allsc = emotion(r.face_blendshapes[0])
                fp['emotion'] = {'name': e, 'val': sc}; fp['emotions'] = allsc
            fp['leftEyeClosed'] = 1 if ear(flm, 33, 160, 158, 133, 153, 144) < 0.20 else 0
            fp['rightEyeClosed'] = 1 if ear(flm, 362, 385, 387, 263, 380, 373) < 0.20 else 0
            send('coordinates', fp)

    # DYNAMICS: target = index fingertip, else wrist
    mode = 'INDEX' if hand_of else 'WRISTS' if plm else None
    if mode and mode != target_mode: target_mode = mode; say('engine_target ' + mode)
    mm, tgs = {'pose': bool(plm)}, {}
    for side, sh_, el_, wr_ in (('left', 11, 13, 15), ('right', 12, 14, 16)):
        tg = hand_of[side][8] if side in hand_of else plm[wr_] if plm else None
        r = dyn[side].step(tg, plm[sh_] if plm else None, plm[el_] if plm else None, ref, dt)
        tgs[side] = tg; mm['L' if side == 'left' else 'R'] = {'vel': dyn[side].vel, 'spd': dyn[side].spd}
        if r is None: continue
        amp, vel, spd = r
        say(f'dyn {side} amp {amp:.5f} ' + (f'vel {vel:.3f} ' if plm else '') + f'spd {spd:.5f}')
        if out.jf: out.jf.write(json.dumps({'t': round(t_s, 4), 'type': 'dyn', 'side': side, 'amp': amp, 'vel': vel if plm else None, 'spd': spd}) + '\n')
    # for the multimodal metrics: one line per frame, also when nothing is seen (hand: right fingertip, left fingertip, right wrist, left wrist)
    hp = hand_of['right'][8] if 'right' in hand_of else hand_of['left'][8] if 'left' in hand_of else tgs['right'] or tgs['left']
    mm['hand'] = {'x': hp.x, 'y': hp.y} if hp else None
    say('mm ' + json.dumps(mm))
    if A.preview:
        if ref: cv2.drawMarker(frame, (int(ref[0] * w_), int(ref[1] * h_)), (0, 255, 255), cv2.MARKER_CROSS, 20, 3)
        for p in list(points): cv2.circle(frame, (int((1 - p['x']) * w_), int(p['y'] * h_)), 5, (0, 255, 255), -1)

    n_frames += 1
    now = time.monotonic()
    if now - tick >= 1:
        k = max(1, n_frames)
        say(f"engine_fps {n_frames / (now - tick):.1f} hands {seen_n['hands'] / k:.2f} pose {seen_n['pose'] / k:.2f} face {seen_n['face'] / k:.2f}")
        tick, n_frames = now, 0; seen_n = dict.fromkeys(seen_n, 0)
    if A.preview:
        cv2.imshow('MHT engine', frame)
        if cv2.waitKey(1) & 0xFF == 27: break
cap.release()
say('engine_stopped')
