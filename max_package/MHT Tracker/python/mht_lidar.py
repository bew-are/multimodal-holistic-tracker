#!/usr/bin/env python3
"""MHT - Slamtec RPLIDAR reader: hands on a surface or feet on a platform.

Started by [mht] (mht_object.js: "lidar start ..."); it can also run on its own:
    python mht_lidar.py [--port /dev/cu.xxx] [--baud N] [--preview]

Only the Python standard library is needed to read the lidar (termios, no pyserial);
numpy is not used; OpenCV is used only for --preview.

The lidar sees a single plane: mount it a few centimetres above the surface (or the
platform) so that hands or feet cross that plane.

Pipeline, once per rotation:
  1. points (angle, distance) from the standard SCAN command (all A/C/S models)
  2. background: the empty scene recorded by "calib"; a point is "new" when it is
     closer than the background at that angle (margin mm), or where the background
     had no return, and lies inside the zone
  3. new points next to each other (gap mm) form a blob; blobs outside the size
     range (minsize..maxsize mm) or with too few points are dropped
  4. blobs are followed from rotation to rotation (nearest one within jump mm):
     an id appears after "confirm" rotations (touch) and is released after
     "hold" rotations without it (release)

Output lines on stdout (mht_object.js puts "lidar" in front of each):
  port DEV baud N | info model 0xMM fw A.B hw H serial S | health ok|warning|error CODE
  rate HZ POINTS                       once a second
  calib start S | calib done ROTATIONS | zone X0 Y0 X1 Y1 | zone none
  touch ID XN YN                        new hand/foot (XN, YN 0..1 inside the zone)
  blob ID XN YN X Y VX VY SPEED SIZE    every rotation: X Y mm, VX VY zone widths/s,
                                        SPEED mm/s, SIZE mm
  release ID MS                         gone, after MS milliseconds of contact
  count N                               blobs present (only when it changes)
  status ... | error ... | stopped

Commands on stdin: calib [S] | zone X0 Y0 X1 Y1 | zone learn [S] | zone clear |
  preset hands|feet | param NAME V | rotate 0|90|180|270 | mirror 0|1 | status | quit
State (background, zone, parameters): ~/Library/Application Support/MHT/lidar_state.json
"""
import argparse
import fcntl
import glob
import json
import math
import os
import select
import struct
import sys
import termios
import time

STATE_FILE = os.path.join(os.path.expanduser('~'), 'Library', 'Application Support', 'MHT', 'lidar_state.json')
BINS = 720                       # background resolution: 0.5 degree
BAUDS = [460800, 115200, 256000, 1000000]   # C1 | A1, A2M8 | A2M12, A3, S1 | S2, S3
PORT_GLOBS = ['/dev/cu.usbserial*', '/dev/cu.SLAB_USBtoUART*', '/dev/cu.wchusbserial*', '/dev/cu.usbmodem*']

PRESETS = {
    'hands': dict(gap=40, minsize=10, maxsize=220, minpts=2, margin=30, jump=150, confirm=2, hold=2, maxdist=2000),
    'feet': dict(gap=60, minsize=30, maxsize=400, minpts=3, margin=40, jump=250, confirm=2, hold=3, maxdist=4000),
}

# macOS ioctls (sys/ttycom.h, IOKit/serial/ioss.h)
IOSSIOSPEED = 0x80045402
TIOCMBIS, TIOCMBIC, TIOCM_DTR = 0x8004746C, 0x8004746B, 0x002


def say(*v):
    sys.stdout.write(' '.join(str(x) for x in v) + '\n')
    sys.stdout.flush()


def fmt(v, n=4):
    return f'{v:.{n}f}'.rstrip('0').rstrip('.') if math.isfinite(v) else '0'


# ---------------------------------------------------------------- serial port
class Port:
    def __init__(self, dev, baud):
        self.dev, self.baud = dev, baud
        self.fd = os.open(dev, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
        a = termios.tcgetattr(self.fd)
        a[0] = 0                                                      # iflag
        a[1] = 0                                                      # oflag
        a[2] = termios.CS8 | termios.CREAD | termios.CLOCAL           # cflag
        a[3] = 0                                                      # lflag
        a[4] = a[5] = termios.B115200
        a[6][termios.VMIN] = 0
        a[6][termios.VTIME] = 0
        termios.tcsetattr(self.fd, termios.TCSANOW, a)
        if baud != 115200:
            try:
                fcntl.ioctl(self.fd, IOSSIOSPEED, struct.pack('I', baud))
            except OSError:
                pass                                                  # a pseudo terminal (simulator) has no speed
        self.dtr(False)                                               # A1/A2 USB adapter: DTR off = motor on
        self.buf = bytearray()

    def dtr(self, on):
        try:
            fcntl.ioctl(self.fd, TIOCMBIS if on else TIOCMBIC, struct.pack('I', TIOCM_DTR))
        except OSError:
            pass

    def write(self, b):
        os.write(self.fd, b)

    def flush_in(self):
        termios.tcflush(self.fd, termios.TCIFLUSH)
        self.buf.clear()

    def fill(self, timeout):
        r, _, _ = select.select([self.fd], [], [], timeout)
        if r:
            try:
                d = os.read(self.fd, 65536)
            except BlockingIOError:
                d = b''
            if not d:
                raise OSError('port closed')
            self.buf += d
            return True
        return False

    def read(self, n, timeout):
        end = time.monotonic() + timeout
        while len(self.buf) < n:
            left = end - time.monotonic()
            if left <= 0 or not self.fill(left):
                if time.monotonic() >= end:
                    return None
        out = bytes(self.buf[:n])
        del self.buf[:n]
        return out

    def close(self):
        try:
            os.close(self.fd)
        except OSError:
            pass


# ---------------------------------------------------------------- Slamtec protocol
CMD_STOP, CMD_RESET, CMD_SCAN, CMD_INFO, CMD_HEALTH, CMD_PWM = 0x25, 0x40, 0x20, 0x50, 0x52, 0xF0


def request(port, cmd, payload=b''):
    if payload:
        pkt = bytes([0xA5, cmd, len(payload)]) + payload
        cs = 0
        for b in pkt:
            cs ^= b
        port.write(pkt + bytes([cs]))
    else:
        port.write(bytes([0xA5, cmd]))


def descriptor(port, timeout):
    """Wait for A5 5A; return (length, mode, type) or None."""
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        i = port.buf.find(b'\xA5\x5A')
        if i >= 0 and len(port.buf) >= i + 7:
            d = bytes(port.buf[i:i + 7])
            del port.buf[:i + 7]
            lm = struct.unpack('<I', d[2:6])[0]
            return lm & 0x3FFFFFFF, lm >> 30, d[6]
        if i < 0 and len(port.buf) > 1:
            del port.buf[:-1]
        port.fill(max(0.0, end - time.monotonic()))
    return None


def get_info(port, timeout=0.5):
    request(port, CMD_INFO)
    d = descriptor(port, timeout)
    if not d or d[0] != 20 or d[2] != 0x04:
        return None
    b = port.read(20, timeout)
    if not b:
        return None
    return dict(model=b[0], fw=(b[2], b[1]), hw=b[3], serial=b[4:20][::-1].hex().upper())


def get_health(port, timeout=0.5):
    request(port, CMD_HEALTH)
    d = descriptor(port, timeout)
    if not d or d[0] != 3 or d[2] != 0x06:
        return None
    b = port.read(3, timeout)
    return (b[0], b[1] | (b[2] << 8)) if b else None


def find_lidar(dev=None, baud=None):
    devs = [dev] if dev else sorted({p for g in PORT_GLOBS for p in glob.glob(g)})
    if not devs:
        return None, None
    for dv in devs:
        for bd in ([baud] if baud else BAUDS):
            try:
                p = Port(dv, bd)
            except OSError as e:
                say('error open', dv, str(e).replace(' ', '_'))
                break
            try:
                request(p, CMD_STOP)
                time.sleep(0.05)
                p.flush_in()
                info = get_info(p)
                if info:
                    return p, info
            except OSError:
                pass
            p.close()
    return None, None


def scan_nodes(port):
    """Generator of (start, angle_deg, dist_mm, quality) from the SCAN stream."""
    buf = port.buf
    while True:
        while len(buf) >= 5:
            b0, b1 = buf[0], buf[1]
            s, ns, c = b0 & 1, (b0 >> 1) & 1, b1 & 1
            if s == ns or c != 1:              # out of step: drop one byte
                del buf[0]
                continue
            angle = ((buf[2] << 7) | (b1 >> 1)) / 64.0
            dist = (buf[3] | (buf[4] << 8)) / 4.0
            q = b0 >> 2
            del buf[:5]
            yield s, angle, dist, q
        if not port.fill(1.0):
            yield None


# ---------------------------------------------------------------- detection
class Detector:
    def __init__(self, state):
        self.p = dict(PRESETS['hands'])
        self.p.update({k: v for k, v in state.get('param', {}).items() if k in self.p})
        self.preset = state.get('preset', 'hands')
        bg = state.get('bg')
        self.bg = [float(x) if x is not None else math.inf for x in bg] if isinstance(bg, list) and len(bg) == BINS else None
        z = state.get('zone')
        self.zone = tuple(float(x) for x in z) if isinstance(z, list) and len(z) == 4 else None
        self.rotate = int(state.get('rotate', 0)) % 360
        self.mirror = 1 if state.get('mirror') else 0
        self.tracks = {}
        self.calib = None                # {'end': t, 'bins': [[...]...], 'n': rotations}
        self.learn = None                # {'end': t, 'pts': [(x, y)]}
        self.last_count = -1
        self.last_t = None
        self.bgeff = None
        self._bg_eff()

    def state(self):
        return dict(param=self.p, preset=self.preset, zone=list(self.zone) if self.zone else None,
                    bg=[None if not math.isfinite(x) else round(x, 1) for x in self.bg] if self.bg else None,
                    rotate=self.rotate, mirror=self.mirror)

    def _bg_eff(self):
        # the background at an angle is the nearest of it and its two neighbours, so object edges do not leak
        if not self.bg:
            self.bgeff = None
            return
        b = self.bg
        self.bgeff = [min(b[i - 1], b[i], b[(i + 1) % BINS]) for i in range(BINS)]

    def xy(self, angle, dist):
        a = math.radians(angle + self.rotate)
        x, y = dist * math.sin(a), dist * math.cos(a)  # angle clockwise from the front: y ahead, x to the right
        return (-x if self.mirror else x), y

    def norm(self, x, y):
        if not self.zone:
            m = self.p['maxdist']
            return (x + m) / (2 * m), (y + m) / (2 * m)
        x0, y0, x1, y1 = self.zone
        return (x - x0) / (x1 - x0), (y - y0) / (y1 - y0)

    def inside(self, x, y):
        if not self.zone:
            return True
        x0, y0, x1, y1 = self.zone
        return x0 <= x <= x1 and y0 <= y <= y1

    # one full rotation: list of (angle, dist, quality)
    def rotation(self, pts, now):
        valid = [(a, d) for a, d, q in pts if d > 0 and q > 0]
        if self.calib is not None:
            for a, d in valid:
                self.calib['bins'][int(a * 2) % BINS].append(d)
            self.calib['n'] += 1
            if now >= self.calib['end']:
                self.bg = []
                for v in self.calib['bins']:
                    if len(v) >= max(2, self.calib['n'] // 4):
                        v.sort()
                        self.bg.append(v[len(v) // 10])   # 10th percentile: the near side of the noise
                    else:
                        self.bg.append(math.inf)           # nothing there (or seldom): any return is new
                self._bg_eff()
                n = self.calib['n']
                self.calib = None
                self.tracks.clear()
                say('calib done', n)
                return 'save'
            return None

        md, margin, bge = self.p['maxdist'], self.p['margin'], self.bgeff
        fg = []
        for a, d in valid:
            if d > md:
                continue
            if bge is not None:
                b = bge[int(a * 2) % BINS]
                if math.isfinite(b) and d > b - margin - 0.01 * d:
                    continue
            x, y = self.xy(a, d)
            if self.inside(x, y):
                fg.append((a, x, y))
        fg.sort()
        blobs = self.cluster(fg)
        if self.learn is not None:
            self.learn['pts'] += [(b[0], b[1]) for b in blobs]
            if now >= self.learn['end']:
                pts = self.learn['pts']
                self.learn = None
                if len(pts) >= 3:
                    xs, ys = [p[0] for p in pts], [p[1] for p in pts]
                    self.zone = (min(xs), min(ys), max(xs), max(ys))
                    if self.zone[2] - self.zone[0] < 20 or self.zone[3] - self.zone[1] < 20:
                        self.zone = None
                say('zone', *(fmt(v, 1) for v in self.zone) if self.zone else ['none'])
                self.tracks.clear()
                return 'save'
        self.track(blobs, now)
        return blobs

    def cluster(self, fg):
        p = self.p
        groups, cur = [], []
        for pt in fg:
            if cur and math.hypot(pt[1] - cur[-1][1], pt[2] - cur[-1][2]) > p['gap']:
                groups.append(cur)
                cur = []
            cur.append(pt)
        if cur:
            groups.append(cur)
        if len(groups) > 1 and math.hypot(groups[0][0][1] - groups[-1][-1][1], groups[0][0][2] - groups[-1][-1][2]) <= p['gap']:
            groups[0] = groups.pop() + groups[0]       # across 0 degrees
        blobs = []
        for g in groups:
            if len(g) < p['minpts']:
                continue
            size = math.hypot(g[0][1] - g[-1][1], g[0][2] - g[-1][2])
            if size < p['minsize'] or size > p['maxsize']:
                continue
            blobs.append((sum(q[1] for q in g) / len(g), sum(q[2] for q in g) / len(g), size, len(g)))
        return blobs

    def track(self, blobs, now):
        p = self.p
        dt = (now - self.last_t) if self.last_t else 0.1
        self.last_t = now
        dt = min(max(dt, 0.02), 0.5)
        pairs = []
        for tid, t in self.tracks.items():
            px, py = t['x'] + t['vx'] * dt, t['y'] + t['vy'] * dt
            for j, b in enumerate(blobs):
                d = math.hypot(b[0] - px, b[1] - py)
                if d <= p['jump']:
                    pairs.append((d, tid, j))
        pairs.sort()
        used_t, used_b = set(), set()
        for d, tid, j in pairs:
            if tid in used_t or j in used_b:
                continue
            used_t.add(tid)
            used_b.add(j)
            t, b = self.tracks[tid], blobs[j]
            vx, vy = (b[0] - t['x']) / dt, (b[1] - t['y']) / dt
            t['vx'] = 0.5 * t['vx'] + 0.5 * vx
            t['vy'] = 0.5 * t['vy'] + 0.5 * vy
            t['x'], t['y'], t['size'] = b[0], b[1], b[2]
            t['seen'] += 1
            t['miss'] = 0
        for j, b in enumerate(blobs):
            if j not in used_b:
                tid = 1
                while tid in self.tracks:
                    tid += 1
                self.tracks[tid] = dict(x=b[0], y=b[1], vx=0.0, vy=0.0, size=b[2], seen=1, miss=0, on=False, born=now)
        for tid in sorted(self.tracks):
            t = self.tracks[tid]
            if tid not in used_t and t['born'] != now:
                t['miss'] += 1
            if (not t['on'] and t['miss'] > 0) or t['miss'] > p['hold']:
                if t['on']:
                    say('release', tid, int(round((now - t['on_t']) * 1000)))
                del self.tracks[tid]
                continue
            if not t['on'] and t['seen'] >= p['confirm']:
                t['on'], t['on_t'] = True, now
                xn, yn = self.norm(t['x'], t['y'])
                say('touch', tid, fmt(xn), fmt(yn))
            if t['on'] and t['miss'] == 0:
                xn, yn = self.norm(t['x'], t['y'])
                if self.zone:
                    w, h = self.zone[2] - self.zone[0], self.zone[3] - self.zone[1]
                else:
                    w = h = 2 * p['maxdist']
                say('blob', tid, fmt(xn), fmt(yn), fmt(t['x'], 1), fmt(t['y'], 1),
                    fmt(t['vx'] / w), fmt(t['vy'] / h), fmt(math.hypot(t['vx'], t['vy']), 1), fmt(t['size'], 1))
        n = sum(1 for t in self.tracks.values() if t['on'])
        if n != self.last_count:
            self.last_count = n
            say('count', n)

    def command(self, line):
        t = line.split()
        if not t:
            return None
        c, a = t[0], t[1:]
        try:
            if c == 'calib':
                s = float(a[0]) if a else 3.0
                self.calib = dict(end=time.monotonic() + s, bins=[[] for _ in range(BINS)], n=0)
                say('calib start', fmt(s, 1))
            elif c == 'zone' and a and a[0] == 'learn':
                s = float(a[1]) if len(a) > 1 else 6.0
                if self.zone:
                    self.zone = None
                self.learn = dict(end=time.monotonic() + s, pts=[])
                say('zone learn', fmt(s, 1))
            elif c == 'zone' and a and a[0] in ('clear', 'none'):
                self.zone = None
                say('zone none')
                return 'save'
            elif c == 'zone' and len(a) == 4:
                x0, y0, x1, y1 = map(float, a)
                self.zone = (min(x0, x1), min(y0, y1), max(x0, x1), max(y0, y1))
                say('zone', *(fmt(v, 1) for v in self.zone))
                return 'save'
            elif c == 'preset' and a and a[0] in PRESETS:
                self.preset = a[0]
                self.p = dict(PRESETS[a[0]])
                say('status preset', a[0])
                return 'save'
            elif c == 'param' and len(a) == 2 and a[0] in self.p:
                self.p[a[0]] = float(a[1])
                say('status param', a[0], fmt(self.p[a[0]], 2))
                return 'save'
            elif c == 'rotate' and a:
                self.rotate = int(float(a[0])) % 360
                say('status rotate', self.rotate)
                return 'save'
            elif c == 'mirror' and a:
                self.mirror = 1 if float(a[0]) else 0
                say('status mirror', self.mirror)
                return 'save'
            elif c == 'status':
                say('status preset', self.preset, 'calibrated', 1 if self.bg else 0,
                    'zone', *(fmt(v, 1) for v in self.zone) if self.zone else ['none'])
                say('status param', *[f'{k} {fmt(v, 2)}' for k, v in self.p.items()])
            elif c == 'quit':
                return 'quit'
            else:
                say('error bad_command', c)
        except (ValueError, IndexError):
            say('error bad_command', c)
        return None


def load_state():
    try:
        with open(STATE_FILE) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def save_state(det):
    try:
        os.makedirs(os.path.dirname(STATE_FILE), exist_ok=True)
        tmp = STATE_FILE + '.tmp'
        with open(tmp, 'w') as f:
            json.dump(det.state(), f)
        os.replace(tmp, STATE_FILE)
    except OSError as e:
        say('error save', str(e).replace(' ', '_'))


# ---------------------------------------------------------------- preview (OpenCV)
class Preview:
    W = 640

    def __init__(self, det):
        import cv2
        self.cv2, self.det = cv2, det
        self.drag = None
        cv2.namedWindow('MHT lidar')
        cv2.setMouseCallback('MHT lidar', self.mouse)

    def scale(self):
        return (self.W / 2) / self.det.p['maxdist']

    def to_px(self, x, y):
        s = self.scale()
        return int(self.W / 2 + x * s), int(self.W / 2 - y * s)

    def to_mm(self, u, v):
        s = self.scale()
        return (u - self.W / 2) / s, (self.W / 2 - v) / s

    def mouse(self, ev, u, v, flags, _):
        cv2 = self.cv2
        if ev == cv2.EVENT_LBUTTONDOWN:
            self.drag = [(u, v), (u, v)]
        elif ev == cv2.EVENT_MOUSEMOVE and self.drag:
            self.drag[1] = (u, v)
        elif ev == cv2.EVENT_LBUTTONUP and self.drag:
            (u0, v0), (u1, v1) = self.drag
            self.drag = None
            if abs(u1 - u0) > 5 and abs(v1 - v0) > 5:
                x0, y0 = self.to_mm(u0, v0)
                x1, y1 = self.to_mm(u1, v1)
                self.pending = f'zone {x0:.1f} {y0:.1f} {x1:.1f} {y1:.1f}'

    pending = None

    def draw(self, pts):
        import numpy as np
        cv2, det, W = self.cv2, self.det, self.W
        img = np.zeros((W, W, 3), np.uint8)
        cv2.circle(img, (W // 2, W // 2), 4, (0, 200, 255), -1)
        if det.zone:
            x0, y0, x1, y1 = det.zone
            cv2.rectangle(img, self.to_px(x0, y0), self.to_px(x1, y1), (0, 160, 0), 1)
        for a, d, q in pts:
            if d <= 0:
                continue
            x, y = det.xy(a, d)
            u, v = self.to_px(x, y)
            if 0 <= u < W and 0 <= v < W:
                img[v, u] = (140, 140, 140)
        for tid, t in det.tracks.items():
            if t['on']:
                u, v = self.to_px(t['x'], t['y'])
                r = max(4, int(t['size'] * self.scale() / 2))
                cv2.circle(img, (u, v), r, (255, 120, 40), 2)
                cv2.putText(img, str(tid), (u + r + 2, v), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 255, 255), 1)
        if self.drag:
            cv2.rectangle(img, self.drag[0], self.drag[1], (0, 255, 0), 1)
        msg = 'calibrating...' if det.calib else ('zone learn...' if det.learn else 'drag: zone   c: calib   q: close')
        cv2.putText(img, msg, (10, W - 12), cv2.FONT_HERSHEY_SIMPLEX, 0.45, (200, 200, 200), 1)
        cv2.imshow('MHT lidar', img)
        k = cv2.waitKey(1) & 0xFF
        if k == ord('c'):
            return 'calib'
        if k == ord('q'):
            cv2.destroyWindow('MHT lidar')
            return 'close'
        p, self.pending = self.pending, None
        return p


# ---------------------------------------------------------------- main
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--port')
    ap.add_argument('--baud', type=int)
    ap.add_argument('--preview', action='store_true')
    args = ap.parse_args()

    det = Detector(load_state())
    port, info = find_lidar(args.port, args.baud)
    if not port:
        say('error no_lidar', args.port or 'auto')
        return 2
    say('port', port.dev, 'baud', port.baud)
    say('info model', f'0x{info["model"]:02X}', 'fw', f'{info["fw"][0]}.{info["fw"][1]}', 'hw', info['hw'], 'serial', info['serial'])
    h = get_health(port)
    if h:
        say('health', ['ok', 'warning', 'error'][h[0]] if h[0] < 3 else h[0], h[1])
        if h[0] == 2:
            request(port, CMD_RESET)
            time.sleep(1.0)
            port.flush_in()
    request(port, CMD_PWM, struct.pack('<H', 660))  # A2/A3 motor speed; ignored by models without it
    time.sleep(0.05)
    port.flush_in()
    request(port, CMD_SCAN)
    d = descriptor(port, 2.0)
    if not d or d[0] != 5 or d[2] != 0x81:
        say('error no_scan')
        return 3
    say('status', 'scanning', 'preset', det.preset, 'calibrated', 1 if det.bg else 0,
        'zone', *(fmt(v, 1) for v in det.zone) if det.zone else ['none'])
    if not det.bg:
        say('status', 'not_calibrated: send "lidar calib" with the surface empty')

    prev = None
    if args.preview:
        try:
            prev = Preview(det)
        except Exception as e:  # noqa: BLE001  (no OpenCV / no display)
            say('error preview', type(e).__name__)
    stdin_fd = sys.stdin.fileno()
    os.set_blocking(stdin_fd, False)
    inbuf = b''
    pts, rot_n, pts_n, t_rate = [], 0, 0, time.monotonic()
    quit_ = False
    t_scan = time.monotonic()
    try:
        for node in scan_nodes(port):
            if node is None:
                if time.monotonic() - t_scan > 4.0:            # the motor needs ~2 s to spin up
                    say('error no_data')
            else:
                s, a, dist, q = node
                if not (s and pts):
                    pts.append((a, dist, q))
                    continue
                now = time.monotonic()
                if det.rotation(pts, now) == 'save':
                    save_state(det)
                if prev:
                    pr = prev.draw(pts)
                    if pr == 'close':
                        prev = None
                    elif pr and det.command(pr) == 'save':
                        save_state(det)
                rot_n += 1
                pts_n += len(pts)
                if now - t_rate >= 1.0:
                    say('rate', fmt(rot_n / (now - t_rate), 1), int(pts_n / max(rot_n, 1)))
                    rot_n, pts_n, t_rate = 0, 0, now
                pts = [(a, dist, q)]
            # commands from Max, once per rotation
            if select.select([stdin_fd], [], [], 0)[0]:
                try:
                    chunk = os.read(stdin_fd, 4096)
                except BlockingIOError:
                    chunk = None
                if chunk == b'':
                    break                                           # Max closed the pipe
                inbuf += chunk or b''
                while b'\n' in inbuf:
                    line, inbuf = inbuf.split(b'\n', 1)
                    res = det.command(line.decode('utf-8', 'replace').strip())
                    if res == 'save':
                        save_state(det)
                    elif res == 'quit':
                        quit_ = True
                if quit_:
                    break
    except OSError as e:
        say('error port', str(e).replace(' ', '_'))
    finally:
        try:
            request(port, CMD_STOP)
            request(port, CMD_PWM, struct.pack('<H', 0))
            time.sleep(0.05)
            port.dtr(True)                                          # A1/A2: motor off
        except OSError:
            pass
        port.close()
        say('stopped')
    return 0


if __name__ == '__main__':
    sys.exit(main())
