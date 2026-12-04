#!/usr/bin/env python3
"""Generates mht.maxpat (the [mht] object) and mht.maxhelp for the MHT Tracker package.

  python3 make_patchers.py        (writes into ../MHT Tracker/patchers and ../MHT Tracker/help)
"""
import json, os

PKG = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'MHT Tracker')
TRACKER_URL = 'http://localhost:8081/tracker.html'

IO = {  # maxclass/first word -> (inlets, outlets, outlettype)
    'inlet': (0, 1, ['']), 'outlet': (1, 0, []), 'message': (2, 1, ['']), 'comment': (1, 0, []),
    'flonum': (1, 2, ['', 'bang']), 'jweb': (1, 1, ['']), 'pcontrol': (1, 1, ['']),
    'node.script': (1, 2, ['', '']), 'prepend': (1, 1, ['']), 'print': (1, 0, []), 'mht': (2, 5, [''] * 5),
    'count~': (2, 1, ['signal']), 'poke~': (3, 1, ['signal']), 'buffer~': (1, 2, ['float', 'bang']), 'snapshot~': (2, 1, ['float']),
    'dspstate~': (1, 4, ['int', 'float', 'int', 'int']), 'v8': (1, 3, [''] * 3), 'adc~': (1, 1, ['signal']), 'ezdac~': (2, 0, []), 'toggle': (1, 1, ['int']),
}


class Patch:
    def __init__(self, rect):
        self.boxes, self.lines, self.rect, self.n = [], [], rect, 0

    def add(self, cls, x, y, w=None, text=None, **extra):
        self.n += 1
        oid = f'obj-{self.n}'
        if cls in ('newobj',):
            word = text.split()[0]
            if word == 'route':
                ni, no, ot = 2, len(text.split()), [''] * len(text.split())
            elif word == 't':
                k = len(text.split()) - 1
                ni, no, ot = 1, k, ['bang' if a == 'b' else '' for a in text.split()[1:]]
            elif word == 'p':
                ni, no, ot = extra.pop('_io', (1, 0, []))
            else:
                ni, no, ot = IO[word]
        else:
            ni, no, ot = IO[cls]
        b = {'id': oid, 'maxclass': cls, 'numinlets': ni, 'numoutlets': no,
             'patching_rect': [x, y, w or max(40, 7 * len(text or '') + 14), 22]}
        if ot: b['outlettype'] = ot
        if text is not None: b['text'] = text
        b.update(extra)
        self.boxes.append({'box': b})
        return oid

    def wire(self, a, ao, b, bi=0):
        self.lines.append({'patchline': {'source': [a, ao], 'destination': [b, bi]}})

    def dict(self, **extra):
        p = {'fileversion': 1, 'appversion': {'major': 9, 'minor': 0, 'revision': 0, 'architecture': 'x64', 'modernui': 1},
             'classnamespace': 'box', 'rect': self.rect, 'default_fontsize': 12.0, 'gridsize': [15.0, 15.0],
             'boxes': self.boxes, 'lines': self.lines}
        p.update(extra)
        return {'patcher': p}


# ---------------------------------------------------------------- [p trackerview] (jweb window)
view = Patch([100, 100, 1000, 600])
vin = view.add('inlet', 20, 10, 30, comment='url ...')
web = view.add('jweb', 20, 50, 960, rendermode=1, url='about:blank')
view.boxes[-1]['box']['patching_rect'] = [20, 50, 960, 540]
view.wire(vin, 0, web)

# ---------------------------------------------------------------- mht.maxpat
m = Patch([80, 80, 900, 560])
m.add('comment', 20, 10, 860, text='[mht] Multimodal Holistic Tracker come oggetto Max (prototipo). '
      'Avvia il bridge MHT sulla porta 8081: non usarlo insieme a una patch che ha già node.script mht_bridge_max.js.',
      linecount=2)
m.boxes[-1]['box']['patching_rect'][3] = 34
inl = m.add('inlet', 20, 55, 30, comment='open, view, viewstop, status, engine start/stop/ref/point, audio, multimodal, serial, band, visual ..., rec_level ...')
rv = m.add('newobj', 20, 95, text='route view viewstop audio')
tbb = m.add('newobj', 20, 135, text='t b b')
mopen = m.add('message', 20, 175, text='open')
pc = m.add('newobj', 20, 210, text='pcontrol')
murl = m.add('message', 90, 175, text='url ' + TRACKER_URL)
mblank = m.add('message', 140, 135, text='url about:blank')
pv = m.add('newobj', 20, 250, text='p trackerview', _io=(1, 0, []), patcher=view.dict()['patcher'])
ns = m.add('newobj', 330, 135, text='node.script mht_object.js @autostart 1 @watch 0')
ns_i = len(m.boxes) - 1
m.boxes[ns_i]['box']['saved_object_attributes'] = {'autostart': 1, 'defer': 0, 'watch': 0}
rt = m.add('newobj', 330, 210, text='route metrics sensor status bridge engine serial band_gesture')
rlr = m.add('newobj', 330, 260, text='route right left')
ps = m.add('newobj', 600, 260, text='prepend status')
pb = m.add('newobj', 720, 260, text='prepend bridge')
pe = m.add('newobj', 840, 260, text='prepend engine')
psr = m.add('newobj', 960, 260, text='prepend serial')
pbg = m.add('newobj', 460, 290, text='prepend band_gesture')
pn = m.add('newobj', 600, 175, text='prepend script')
o1 = m.add('outlet', 330, 330, 30, comment='mano destra: x, y, pron, fingers, wflex, ... valore')
o2 = m.add('outlet', 420, 330, 30, comment='mano sinistra: x, y, pron, fingers, wflex, ... valore')
o3 = m.add('outlet', 510, 330, 30, comment='sensori: EMG, Band_1..12, Band_Total, Accel_X, ... valore')
o4 = m.add('outlet', 600, 330, 30, comment='tutto il resto (corpo, viso, audio, multimodal), come lo invia il bridge')
o5 = m.add('outlet', 720, 330, 30, comment='stato: status ..., bridge ..., engine ..., serial ..., audio ..., script ...')

m.wire(inl, 0, rv)
m.wire(rv, 0, tbb); m.wire(tbb, 1, murl); m.wire(murl, 0, pv); m.wire(tbb, 0, mopen); m.wire(mopen, 0, pc); m.wire(pc, 0, pv)
m.wire(rv, 1, mblank); m.wire(mblank, 0, pv)
m.wire(rv, 3, ns)
# audio: signal in inlet 2 -> ring buffer -> [v8 mht_audio.js]
ain = m.add('inlet', 20, 330, 30, comment='(signal) audio da analizzare: adc~, piezo, ...')
m.boxes[-1]['box']['outlettype'] = ['']
m.add('newobj', 20, 520, text='buffer~ #0_mhtaudio @samps 65536 1')
cnt = m.add('newobj', 90, 330, text='count~ 0 65536 1 1')
pk = m.add('newobj', 20, 370, text='poke~ #0_mhtaudio')
snp = m.add('newobj', 190, 370, text='snapshot~ 10')
tba = m.add('newobj', 20, 400, text='t b a')
ds = m.add('newobj', 20, 430, text='dspstate~')
pau = m.add('newobj', 100, 430, text='prepend audio')
pds = m.add('newobj', 20, 460, text='prepend dsp')
psrt = m.add('newobj', 110, 460, text='prepend sr')
v8 = m.add('newobj', 20, 490, text='v8 mht_audio.js #0_mhtaudio')
pas = m.add('newobj', 260, 490, text='prepend audio')
m.wire(ain, 0, pk); m.wire(cnt, 0, pk, 1); m.wire(cnt, 0, snp); m.wire(snp, 0, v8)
m.wire(rv, 2, tba); m.wire(tba, 1, pau); m.wire(pau, 0, v8); m.wire(tba, 0, ds)
m.wire(ds, 0, pds); m.wire(pds, 0, v8); m.wire(ds, 1, psrt); m.wire(psrt, 0, v8)
m.wire(v8, 0, ns); m.wire(v8, 1, o4); m.wire(v8, 2, pas); m.wire(pas, 0, o5)
m.wire(ns, 0, rt); m.wire(ns, 1, pn); m.wire(pn, 0, o5)
m.wire(rt, 0, rlr); m.wire(rlr, 0, o1); m.wire(rlr, 1, o2); m.wire(rlr, 2, o4)
m.wire(rt, 1, o3)
m.wire(rt, 2, ps); m.wire(ps, 0, o5)
m.wire(rt, 3, pb); m.wire(pb, 0, o5)
m.wire(rt, 4, pe); m.wire(pe, 0, o5)
m.wire(rt, 5, psr); m.wire(psr, 0, o5)
m.wire(rt, 6, pbg); m.wire(pbg, 0, o3)
m.wire(rt, 7, o4)

os.makedirs(os.path.join(PKG, 'patchers'), exist_ok=True)
json.dump(m.dict(), open(os.path.join(PKG, 'patchers', 'mht.maxpat'), 'w'), indent=1)

# ---------------------------------------------------------------- mht.maxhelp
h = Patch([60, 60, 1000, 640])
h.add('comment', 20, 10, 700, text='mht', fontsize=24.0, fontface=1)
h.add('comment', 20, 45, 940, linecount=3, text=(
    'Multimodal Holistic Tracker come oggetto Max. All\'apertura avvia il bridge (porta 8081). '
    '"open" apre il tracker in Google Chrome (camera, Bluetooth, sensori seriali). '
    '"engine start" sostituisce il browser per la camera (Python + MediaPipe): mani, corpo e viso, con gli stessi messaggi del tracker. '
    '"view" lo apre dentro Max (jweb, da verificare: camera; Bluetooth e seriale non disponibili). Usare una sola delle due viste alla volta.'))
h.boxes[-1]['box']['patching_rect'][3] = 50
mo = h.add('message', 20, 115, text='open')
mv = h.add('message', 70, 115, text='view')
mvs = h.add('message', 120, 115, text='viewstop')
mst = h.add('message', 195, 115, text='status')
me1 = h.add('message', 270, 115, text='engine start camera 0 preview')
me2 = h.add('message', 490, 115, text='engine stop')
ser = [h.add('message', x, 140, text=t) for x, t in ((330, 'serial list'), (420, 'serial start'), (515, 'serial stop'), (605, 'band rest'), (685, 'band max'), (760, 'band orient'), (850, 'band train pugno'))]
ser += [h.add('message', x, 168, text=t) for x, t in ((330, 'engine ref 1'), (425, 'engine ref 0'), (520, 'engine point 0.5 0.5'), (670, 'engine point clear'))]
ser += [h.add('message', x, 168, text=t) for x, t in ((820, 'audio 1'), (885, 'audio 0'))]
ser += [h.add('message', x, 196, text=t) for x, t in ((330, 'multimodal kinetic 1'), (490, 'multimodal sound 1'), (640, 'multimodal timbral 1'), (800, 'multimodal off'))]
adc = h.add('newobj', 250, 142, text='adc~ 1')
obj = h.add('newobj', 20, 160, 300, text='mht')
r1 = h.add('newobj', 20, 220, text='route x y pron fingers amp vel spd')
r2 = h.add('newobj', 200, 220, text='route x y pron fingers amp vel spd')
r3 = h.add('newobj', 380, 220, text='route EMG Band_Total')
p4 = h.add('newobj', 560, 220, text='print mht-altro')
p5 = h.add('newobj', 700, 220, text='print mht')
for i, (a, b) in enumerate([(mo, obj), (mv, obj), (mvs, obj), (mst, obj), (me1, obj), (me2, obj)] + [(x, obj) for x in ser]): h.wire(a, 0, b)
# RPLIDAR: commands on the right, its data from outlet 4 ("lidar touch|blob|release|count ...")
h.add('comment', 800, 250, text='RPLIDAR')
lid = [h.add('message', 800, 272 + 24 * k, text=t) for k, t in enumerate(
    ('lidar start', 'lidar start preview', 'lidar calib', 'lidar zone learn', 'lidar preset hands', 'lidar preset feet', 'lidar status', 'lidar stop'))]
for x in lid: h.wire(x, 0, obj)
rld = h.add('newobj', 800, 468, text='route lidar')
pld = h.add('newobj', 875, 468, text='print mht-lidar')
h.wire(obj, 3, rld); h.wire(rld, 0, pld)
h.wire(adc, 0, obj, 1); h.wire(obj, 0, r1); h.wire(obj, 1, r2); h.wire(obj, 2, r3); h.wire(obj, 3, p4); h.wire(obj, 4, p5)
labels = [('destra', r1, 20, ['x', 'y', 'pron', 'fingers', 'amp', 'vel', 'spd']), ('sinistra', r2, 200, ['x', 'y', 'pron', 'fingers', 'amp', 'vel', 'spd']),
          ('sensori', r3, 380, ['EMG', 'Band_Total'])]
for name, r, x0, keys in labels:
    h.add('comment', x0, 195, text=name)
    for k, key in enumerate(keys):
        fl = h.add('flonum', x0 + 0, 260 + 34 * k, 70, format=6)
        h.add('comment', x0 + 75, 260 + 34 * k, text=key)
        h.wire(r, k, fl)
h.add('comment', 20, 510, 940, linecount=5, text=(
    'Uscite: 1 mano destra, 2 mano sinistra (messaggi "chiave valore": x, y, pron, fingers, wflex, sabd, eflex, pinch, gesture, index x y; dinamica dal motore camera: amp ampiezza, vel gradi/s, spd larghezze di schermo/s), '
    '3 sensori (EMG, Band_1..12, Band_Total, Accel_*, Gyro_*, ...), 4 tutto il resto (corpo, viso, audio, multimodal), 5 stato. '
    'Gli indirizzi rinominati nella tabella ROUTING del tracker escono dalla 4. '
    'Audio: segnale nel secondo ingresso, DSP acceso, "audio 1": loudness, pitch, centroid, ... e hit (picco rms) dalla 4. '
    'RPLIDAR: lidar start, poi lidar calib con la superficie vuota e lidar zone learn passando la mano su tutta l\'area: touch id x y, blob id x y xmm ymm vx vy mm/s size, release id ms, count n dalla 4. '
    'Ingresso: open, view, viewstop, status e tutti i messaggi del bridge (visual ..., rec_level ...).'))
h.boxes[-1]['box']['patching_rect'][3] = 96
os.makedirs(os.path.join(PKG, 'help'), exist_ok=True)
json.dump(h.dict(), open(os.path.join(PKG, 'help', 'mht.maxhelp'), 'w'), indent=1)
print('ok')
