#!/usr/bin/env python3
"""
Armband autonomy test: reads the dongle until the band switches off and logs, every 10 s,
how many packets arrived and the mean raw value of each channel (to see whether the
baseline drifts as the battery runs down: a possible battery gauge).

Before starting: band fully charged, switched on, lying still; tracker CLOSED (it holds the port);
Mac plugged in and not going to sleep.

  python3 -P band_battery_test.py [PORT] [OUT.csv]
  (default port: the first /dev/cu.usbserial-*, default file: band_battery_<date>.csv next to this script)

It stops by itself 60 s after the last packet and prints the autonomy.
"""
import os, sys, glob, time, termios, select, re, datetime

WAIT_S = float(os.environ.get("BAND_WAIT_S", "30"))   # how long to wait for the band to start sending
port = sys.argv[1] if len(sys.argv) > 1 else (sorted(glob.glob('/dev/cu.usbserial-*')) or [None])[0]
if not port: sys.exit('Dongle not found (no /dev/cu.usbserial-*).')
out = sys.argv[2] if len(sys.argv) > 2 else os.path.join(os.path.dirname(os.path.abspath(__file__)),
      'band_battery_%s.csv' % datetime.datetime.now().strftime('%Y-%m-%d_%H-%M'))

fd = os.open(port, os.O_RDONLY | os.O_NOCTTY | os.O_NONBLOCK)
a = termios.tcgetattr(fd); a[4] = a[5] = termios.B115200
a[2] |= termios.CLOCAL | termios.CREAD; a[3] &= ~(termios.ICANON | termios.ECHO | termios.ISIG); a[0] = 0; a[1] = 0
termios.tcsetattr(fd, termios.TCSANOW, a)

LINE = re.compile(rb"'data': \[((?:-?\d+, ){11}-?\d+)\]")
t0 = time.time(); last_pkt = first_pkt = None; buf = b''
win_t = t0; n = bad = 0; sums = [0] * 12
fh = open(out, 'w')
fh.write('elapsed_min,packets_per_s,malformed,' + ','.join('ch%d_mean' % i for i in range(1, 13)) + ',all_mean\n')
print('Port %s -> %s' % (port, out)); sys.stdout.flush()
try:
    while True:
        r, _, _ = select.select([fd], [], [], 0.5)
        if r:
            try: buf += os.read(fd, 8192)
            except BlockingIOError: pass
            while b'\n' in buf:
                line, buf = buf.split(b'\n', 1)
                m = LINE.search(line)
                if m:
                    v = [int(x) for x in m.group(1).split(b', ')]
                    n += 1; last_pkt = time.time()
                    if first_pkt is None:
                        first_pkt = last_pkt; print('First packet after %.0f s: timing starts now.' % (first_pkt - t0)); sys.stdout.flush()
                    for i in range(12): sums[i] += v[i]
                elif line.strip(): bad += 1
        now = time.time()
        if now - win_t >= 10:
            el = (now - t0) / 60
            means = [s / n if n else float('nan') for s in sums]
            allm = sum(means) / 12 if n else float('nan')
            fh.write('%.2f,%.1f,%d,%s,%.1f\n' % (el, n / (now - win_t), bad, ','.join('%.1f' % x for x in means), allm)); fh.flush()
            print('%6.1f min  %5.1f pkt/s  mean %.0f' % (el, n / (now - win_t), allm)); sys.stdout.flush()
            win_t = now; n = bad = 0; sums = [0] * 12
        if last_pkt and now - last_pkt > 60:
            on = last_pkt - first_pkt
            print('\nBand silent for 60 s. It sent data for %.1f min (%.2f h), from its first to its last packet.' % (on / 60, on / 3600))
            break
        if not last_pkt and now - t0 > WAIT_S:
            sys.exit('No packets in %.0f s: is the band on and the tracker closed?' % WAIT_S + '')
finally:
    fh.close(); os.close(fd)
