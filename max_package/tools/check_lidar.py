#!/usr/bin/env python3
"""Test of python/mht_lidar.py without the device: a simulated RPLIDAR on a pseudo terminal.

The simulator speaks the Slamtec protocol (STOP, RESET, GET_INFO, GET_HEALTH, MOTOR_PWM, SCAN)
and sends 5-byte SCAN nodes (400 a rotation, 10 rotations a second, +-2 mm noise, 0.3 degree
angle jitter) of a room (walls) with discs of known position moving on a 600 x 400 mm surface.
It checks: calibration, touch / release, ids kept while moving, positions and speeds.

    ~/.venvs/mht-mediapipe/bin/python tools/check_lidar.py
"""
import math
import os
import random
import select
import struct
import subprocess
import sys
import threading
import time
import tty

HERE = os.path.dirname(os.path.abspath(__file__))
READER = os.path.join(HERE, '..', 'MHT Tracker', 'python', 'mht_lidar.py')
ZONE = (-300.0, 100.0, 300.0, 500.0)
R = 45.0                                  # disc radius (a hand seen from the side)


def discs(t):
    """Ground truth at time t (s from the start of the scene): {id: (x, y)}."""
    d = {}
    if 1.0 <= t < 5.0:                    # hand A crosses the surface left -> right at 100 mm/s
        d['A'] = (-200 + 100 * (t - 1.0), 300.0)
    if 2.0 <= t < 4.0:                    # hand B stays still
        d['B'] = (150.0, 420.0)
    if 5.5 <= t < 6.0:                    # quick tap
        d['C'] = (0.0, 200.0)
    return d


def walls_dist(a):
    """Distance to a rectangular room x in [-900, 900], y in [-500, 1000] along angle a (rad)."""
    dx, dy = math.sin(a), math.cos(a)
    best = math.inf
    for wall, comp in ((900, dx), (-900, dx), (1000, dy), (-500, dy)):
        if abs(comp) > 1e-9:
            t = wall / comp
            if t > 0:
                best = min(best, t)
    return best


def ray(a, objs):
    dx, dy = math.sin(a), math.cos(a)
    best = walls_dist(a)
    for cx, cy in objs:
        b = cx * dx + cy * dy
        c = cx * cx + cy * cy - R * R
        disc = b * b - c
        if disc >= 0 and b > 0:
            best = min(best, b - math.sqrt(disc))
    return best


def node(start, angle, dist, q=47):
    a = int(round(angle * 64)) & 0x7FFF
    d = int(round(dist * 4)) & 0xFFFF
    b0 = (q << 2) | ((0 if start else 1) << 1) | (1 if start else 0)
    return bytes([b0, ((a & 0x7F) << 1) | 1, a >> 7, d & 0xFF, d >> 8])


class Sim(threading.Thread):
    def __init__(self, fd):
        super().__init__(daemon=True)
        self.fd, self.scanning, self.t0, self.stop = fd, False, None, False
        self.requests = []

    def reply(self, length, mode, typ, body):
        os.write(self.fd, b'\xA5\x5A' + struct.pack('<I', length | (mode << 30)) + bytes([typ]) + body)

    def run(self):
        buf = b''
        rng = random.Random(1)
        next_rot = time.monotonic()
        while not self.stop:
            r, _, _ = select.select([self.fd], [], [], 0.005)
            if r:
                try:
                    buf += os.read(self.fd, 4096)
                except OSError:
                    return
            while len(buf) >= 2:
                if buf[0] != 0xA5:
                    buf = buf[1:]
                    continue
                cmd = buf[1]
                if cmd >= 0x80:                       # with payload: A5 cmd size payload checksum
                    if len(buf) < 3 or len(buf) < 4 + buf[2]:
                        break
                    buf = buf[4 + buf[2]:]
                else:
                    buf = buf[2:]
                self.requests.append(cmd)
                if cmd == 0x25:
                    self.scanning = False
                elif cmd == 0x50:
                    self.reply(20, 0, 0x04, bytes([0x41, 1, 1, 18]) + bytes(range(16)))
                elif cmd == 0x52:
                    self.reply(3, 0, 0x06, bytes([0, 0, 0]))
                elif cmd == 0x20:
                    self.reply(5, 1, 0x81, b'')
                    self.scanning, self.t0 = True, time.monotonic()
            if self.scanning and time.monotonic() >= next_rot:
                next_rot = time.monotonic() + 0.1
                objs = list(discs(time.monotonic() - self.t0).values())
                out = bytearray()
                for i in range(400):
                    ang = (i * 0.9 + rng.uniform(-0.3, 0.3)) % 360
                    d = ray(math.radians(ang), objs) + rng.gauss(0, 2)
                    out += node(i == 0, ang, d if d < 12000 else 0, 47 if d < 12000 else 0)
                try:
                    os.write(self.fd, bytes(out))
                except OSError:
                    return


def main():
    state = os.path.join(os.path.expanduser('~'), 'Library', 'Application Support', 'MHT', 'lidar_state.json')
    saved = open(state, 'rb').read() if os.path.exists(state) else None
    master, slave = os.openpty()
    tty.setraw(master)
    sim = Sim(master)
    sim.start()
    p = subprocess.Popen([sys.executable, '-u', READER, '--port', os.ttyname(slave), '--baud', '460800'],
                         stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
    lines = []
    t_start = [None]

    def reader():
        for ln in p.stdout:
            lines.append((time.monotonic(), ln.split()))
            if ln.startswith('status scanning'):
                t_start[0] = time.monotonic()
    th = threading.Thread(target=reader, daemon=True)
    th.start()
    try:
        # scene t=0..1 s is empty: calibrate on it (0.8 s)
        while not t_start[0]:
            time.sleep(0.01)
            if p.poll() is not None:
                raise SystemExit('reader exited: ' + ' '.join(' '.join(x[1]) for x in lines))
        p.stdin.write('preset hands\ncalib 0.8\n')
        p.stdin.write('zone %g %g %g %g\n' % ZONE)
        p.stdin.flush()
        time.sleep(7.0)
        p.stdin.write('quit\n')
        p.stdin.flush()
        p.wait(5)
    finally:
        sim.stop = True
        if p.poll() is None:
            p.kill()
        if saved is not None:
            open(state, 'wb').write(saved)
        elif os.path.exists(state):
            os.remove(state)

    t0 = sim.t0
    ok = True

    def check(cond, msg):
        nonlocal ok
        print(('ok   ' if cond else 'FAIL ') + msg)
        ok &= bool(cond)

    kinds = [ln[0] for _, ln in lines]
    check('calib' in kinds and any(ln[:2] == ['calib', 'done'] for _, ln in lines), 'calibration done')
    touches = [(t - t0, ln) for t, ln in lines if ln[0] == 'touch']
    releases = [(t - t0, ln) for t, ln in lines if ln[0] == 'release']
    blobs = [(t - t0, ln) for t, ln in lines if ln[0] == 'blob']
    print('touch  ', [(round(t, 2), ln[1:]) for t, ln in touches])
    print('release', [(round(t, 2), ln[1:]) for t, ln in releases])
    check(len(touches) == 3, f'3 touches (got {len(touches)})')
    check(len(releases) == 3, f'3 releases (got {len(releases)})')
    # ids: A gets 1, B gets 2, C reuses 1 or 2 after they are gone
    ids = {}
    for t, ln in touches:
        truth = discs(t)
        xn, yn = float(ln[2]), float(ln[3])
        x = ZONE[0] + xn * (ZONE[2] - ZONE[0])
        y = ZONE[1] + yn * (ZONE[3] - ZONE[1])
        name = min(truth, key=lambda k: math.hypot(truth[k][0] - x, truth[k][1] - y)) if truth else None
        ids[ln[1]] = ids.get(ln[1], []) + [name]
    check(sorted(sum(ids.values(), [])) == ['A', 'B', 'C'], f'each disc touched once {ids}')
    # positions: the lidar sees the near side of the disc, so the centroid is ~R*0.7 closer to the lidar
    errs, perr = [], []
    for t, ln in blobs:
        x, y = float(ln[4]), float(ln[5])
        truth = discs(t)
        if not truth:
            continue
        k = min(truth, key=lambda k: math.hypot(truth[k][0] - x, truth[k][1] - y))
        tx, ty = truth[k]
        rr = math.hypot(tx, ty)
        sx, sy = tx - tx / rr * R * 0.75, ty - ty / rr * R * 0.75   # near-side centroid
        errs.append(math.hypot(sx - x, sy - y))
        perr.append(k)
    errs.sort()
    check(errs and errs[len(errs) // 2] < 15 and errs[int(len(errs) * 0.95)] < 40,
          f'blob position: median {errs[len(errs) // 2]:.1f} mm, 95% {errs[int(len(errs) * 0.95)]:.1f} mm ({len(errs)} blobs)')
    # hand A moves at 100 mm/s along x: zone width 600 -> vx ~ 0.167
    spd = [float(ln[8]) for t, ln in blobs if 2.0 < t < 4.6 and 'A' in discs(t)
           and abs(float(ln[4]) - discs(t)['A'][0]) < 60]
    spd.sort()
    check(spd and 60 < spd[len(spd) // 2] < 140, f'speed of the moving hand: median {spd[len(spd) // 2] if spd else 0:.0f} mm/s (100)')
    rates = [float(ln[1]) for _, ln in lines if ln[0] == 'rate']
    check(rates and 8 < rates[-1] < 12, f'rate {rates[-1] if rates else 0} Hz')
    check(lines and lines[-1][1] == ['stopped'] and 0x25 in sim.requests[-3:], 'stop sent to the lidar on quit')
    bad = [ln for _, ln in lines if ln[0] == 'error']
    check(not bad, f'no errors {bad[:3]}')
    print('OK' if ok else 'FAILED')
    return 0 if ok else 1


if __name__ == '__main__':
    sys.exit(main())
