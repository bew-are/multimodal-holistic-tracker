#!/usr/bin/env python3
"""
Armband range test, guided by voice (macOS "say").

For each distance the Mac says where to go, waits while you move, then measures for HOLD seconds:
packets per second (the band sends ~92/s), share of the expected packets, malformed lines and the
longest gap without data. Every distance is measured twice: facing the dongle, then with your back
to it (your body between band and dongle, as when playing).

Before starting: band charged and switched on, worn on the forearm; tracker CLOSED (it holds the port).

  python3 -P band_range_test.py [--dist 1,2,3,5,8,10,15] [--hold 20] [--move 10] [--dry] [OUT.csv]
"""
import os, sys, glob, time, termios, select, re, subprocess, datetime

args = sys.argv[1:]
def opt(name, default):
    if name in args:
        i = args.index(name); v = args[i + 1]; del args[i:i + 2]; return v
    return default
DIST = [float(x) for x in opt('--dist', '1,2,3,5,8,10,15').split(',')]
HOLD = float(opt('--hold', '20')); MOVE = float(opt('--move', '10'))
DRY = '--dry' in args
if DRY: args.remove('--dry')
EXPECTED = 92.0
port = (sorted(glob.glob('/dev/cu.usbserial-*')) or [None])[0]
if not port: sys.exit('Dongle not found (no /dev/cu.usbserial-*).')
out = args[0] if args else os.path.expanduser('~/Desktop/band_range_%s.csv' % datetime.datetime.now().strftime('%Y-%m-%d_%H-%M'))

def say(text):
    print('>>', text); sys.stdout.flush()
    if not DRY: subprocess.run(['say', '-v', 'Alice', '-r', '170', text])

fd = os.open(port, os.O_RDONLY | os.O_NOCTTY | os.O_NONBLOCK)
a = termios.tcgetattr(fd); a[4] = a[5] = termios.B115200
a[2] |= termios.CLOCAL | termios.CREAD; a[3] &= ~(termios.ICANON | termios.ECHO | termios.ISIG); a[0] = 0; a[1] = 0
termios.tcsetattr(fd, termios.TCSANOW, a)
LINE = re.compile(rb"'data': \[(?:-?\d+, ){11}-?\d+\]")
buf = b''

def pump(until, stats=None):
    """read until the given time; if stats is given, count packets into it"""
    global buf
    while time.time() < until:
        r, _, _ = select.select([fd], [], [], 0.05)
        if not r: continue
        try: buf += os.read(fd, 8192)
        except BlockingIOError: continue
        while b'\n' in buf:
            line, buf = buf.split(b'\n', 1)
            if stats is None or not line.strip(): continue
            now = time.time()
            if LINE.search(line):
                stats['n'] += 1
                stats['gap'] = max(stats['gap'], now - stats['last']); stats['last'] = now
            else:
                stats['bad'] += 1

rows = []
with open(out, 'w') as fh:
    fh.write('distance_m,position,seconds,packets_per_s,received_%,malformed,longest_gap_ms\n')
    # reference at the start: next to the dongle
    plan = [(0.5, 'facing')] + [(d, p) for d in DIST for p in ('facing', 'back')]
    say('Test di distanza. Tieni il bracciale acceso al braccio. Iniziamo vicino alla chiavetta.')
    for d, pos in plan:
        where = ('a %s %s' % (('%g' % d).replace('.', ','), 'metro' if d == 1 else 'metri')) if d >= 1 else 'vicino alla chiavetta'
        say('%s, %s.' % (('Vai ' + where) if d >= 1 else 'Resta ' + where, 'rivolto verso il computer' if pos == 'facing' else 'di spalle al computer'))
        pump(time.time() + MOVE)
        say('Misuro. Resta fermo.')
        t0 = time.time(); st = {'n': 0, 'bad': 0, 'gap': 0.0, 'last': t0}
        pump(t0 + HOLD, st)
        st['gap'] = max(st['gap'], time.time() - st['last'])
        pps = st['n'] / HOLD; rec = 100 * pps / EXPECTED
        rows.append((d, pos, pps, rec, st['bad'], st['gap'] * 1000))
        fh.write('%g,%s,%g,%.1f,%.1f,%d,%.0f\n' % (d, pos, HOLD, pps, rec, st['bad'], st['gap'] * 1000)); fh.flush()
        print('   %5.1f m %-6s  %5.1f pkt/s  %5.1f%%  malformed %d  longest gap %.0f ms' % rows[-1]); sys.stdout.flush()
        say('Fatto.' if rec >= 90 else ('Segnale debole.' if rec > 10 else 'Nessun segnale.'))
    say('Test finito. Puoi tornare al computer.')
os.close(fd)

print('\nSaved: %s\n' % out)
ok = [r for r in rows if r[3] >= 95 and r[5] < 250]
print('Last distance with >=95%% of packets and no gap over 250 ms: %s' % (('%g m (%s)' % (max(ok)[0], max(ok)[1])) if ok else 'none'))
