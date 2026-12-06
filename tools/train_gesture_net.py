#!/usr/bin/env python3
"""
MHT gesture network: a small temporal convolutional network that recognises gestures or activities from the last
2 s of MHT values (anatomical degrees of freedom 0-1 of both hands, optionally the armband). Written with numpy only
(forward and backward pass by hand), so it needs no machine-learning framework; the browser runs the same network
from the exported JSON (gesture/mht_gesture_net.js).

Training data:
  * MHT session files (mht_session_*.json) whose frames carry a label in frame.task (sessions recorded with a score):
        python3 tools/train_gesture_net.py sessions S1.json S2.json ... --classes 2:R_horizontal 3:L_vertical ... -o model.json
  * gesture sets saved by the GESTURES panel (mht_gestures.json): every example is a labelled sequence
        python3 tools/train_gesture_net.py gestures mht_gestures.json -o model.json

Network: input (60 frames x F features) -> conv k5 (24) -> conv k5 stride 2 (24) -> conv k5 stride 2 (32) -> mean over
time -> dense -> softmax. ReLU between layers, dropout before the dense layer. Adam, cross-entropy, balanced classes.
Augmentation: time stretch 0.75-1.33, amplitude 0.7-1.3 around the window mean, posture offset, noise.
"""
import argparse, json, math, os, sys
import numpy as np

HZ = 30
WIN = 60                      # 2 s
HAND = ['fingers', 'pron', 'wflex', 'index.x', 'index.y']
MUSCLE = ['sensor.Band Total', 'sensor.Band Flex', 'sensor.Band Ext', 'sensor.Band Balance']


def feature_keys(muscle=False):
    k = []
    for s in 'LR':
        k += [f'{s}.{h}' for h in HAND] + [f'{s}.present']
    return k + (MUSCLE if muscle else [])


# ---------------------------------------------------------------- data
def session_matrix(frames, keys):
    """frames (own timing) -> 30 Hz grid: X (N, F), label (N,) = frame.task; sample and hold, hands absent -> 0 + present 0"""
    t0, t1 = frames[0]['t'], frames[-1]['t']
    n = int((t1 - t0) / 1000 * HZ)
    X = np.zeros((n, len(keys)), np.float32); lab = np.zeros(n, np.int32)
    j = 0
    for i in range(n):
        t = t0 + i * 1000 / HZ
        while j + 1 < len(frames) and frames[j + 1]['t'] <= t: j += 1
        f = frames[j]; P = f.get('P') or {}
        for c, k in enumerate(keys):
            if k.endswith('.present'): X[i, c] = 1.0 if f.get(k[0]) else 0.0
            elif k[0] in 'LR' and k[1] == '.': X[i, c] = P.get(k, 0.0) if f.get(k[0]) else 0.0
            else: X[i, c] = P.get(k, 0.0)
        lab[i] = f.get('task', 0) or 0
    return np.nan_to_num(X), lab


def gesture_set_examples(path, keys):
    """examples of a GESTURES panel set -> list of (X (n, F), class name); missing hands -> 0 + present 0"""
    j = json.load(open(path)); out = []
    for g in j['gestures']:
        for ex in g['examples']:
            ix = {k: i for i, k in enumerate(ex['keys'])}
            X = np.zeros((len(ex['frames']), len(keys)), np.float32)
            for r, fr in enumerate(ex['frames']):
                for c, k in enumerate(keys):
                    if k.endswith('.present'):
                        X[r, c] = 1.0 if any(fr[ix[h]] is not None for h in ix if h.startswith(k[0] + '.')) else 0.0
                    elif k in ix and fr[ix[k]] is not None: X[r, c] = fr[ix[k]]
            out.append((X, g['name']))
    return out


class Augment:
    def __init__(self, keys, rng): self.rng = rng; self.pos = np.array([not k.endswith('.present') for k in keys])
    def window(self, seq, end, train=True):
        """window of WIN frames ending at index end (exclusive); with augmentation when training"""
        r = self.rng
        span = int(round(WIN * (r.uniform(0.75, 1.33) if train else 1.0)))
        a = end - span
        if a < 0: return None
        w = seq[a:end]
        if span != WIN:                          # time stretch: resample the span to WIN frames
            x = np.linspace(0, span - 1, WIN); i0 = np.floor(x).astype(int); i1 = np.minimum(i0 + 1, span - 1); u = (x - i0)[:, None]
            w = w[i0] * (1 - u) + w[i1] * u
        w = w.copy()
        if train:
            p = self.pos & (w[:, :].max(0) > 0)
            m = w[:, p].mean(0)
            w[:, p] = m + (w[:, p] - m) * r.uniform(0.7, 1.3, p.sum()) + r.normal(0, 0.05, p.sum()) + r.normal(0, 0.01, (WIN, p.sum()))
            w[:, p] = np.clip(w[:, p], 0, 1)
        return w


# ---------------------------------------------------------------- network (numpy, by hand)
def conv_cols(X, k, s):
    """X (B, T, C) -> columns (B, To, k*C) with 'same' padding (left/right k//2), stride s"""
    B, T, C = X.shape; p = k // 2
    Xp = np.pad(X, ((0, 0), (p, p), (0, 0)))
    To = (T + 2 * p - k) // s + 1
    idx = np.arange(To)[:, None] * s + np.arange(k)[None, :]
    return Xp[:, idx, :].reshape(B, To, k * C), Xp.shape, idx


class Net:
    def __init__(self, F, C, rng, spec=((5, 24, 1), (5, 24, 2), (5, 32, 2))):
        self.spec = spec; self.params = []
        cin = F
        for k, cout, s in spec:
            self.params += [rng.normal(0, math.sqrt(2 / (k * cin)), (k * cin, cout)).astype(np.float32), np.zeros(cout, np.float32)]
            cin = cout
        self.params += [rng.normal(0, math.sqrt(1 / cin), (cin, C)).astype(np.float32), np.zeros(C, np.float32)]

    def forward(self, X, train=False, rng=None, drop=0.3):
        cache = []; h = X
        for li, (k, cout, s) in enumerate(self.spec):
            W, b = self.params[2 * li], self.params[2 * li + 1]
            cols, shp, idx = conv_cols(h, k, s)
            z = cols @ W + b; a = np.maximum(z, 0)
            cache.append((cols, shp, idx, z, h.shape)); h = a
        g = h.mean(1)                                   # mean over time
        mask = (rng.random(g.shape) > drop) / (1 - drop) if train else 1.0
        gd = g * mask
        W, b = self.params[-2], self.params[-1]
        logits = gd @ W + b
        return logits, (cache, h, gd, mask)

    def backward(self, dlogits, aux):
        cache, h, gd, mask = aux; grads = [None] * len(self.params)
        grads[-2] = gd.T @ dlogits; grads[-1] = dlogits.sum(0)
        dg = (dlogits @ self.params[-2].T) * mask
        dh = np.repeat(dg[:, None, :], h.shape[1], axis=1) / h.shape[1]
        for li in reversed(range(len(self.spec))):
            k, cout, s = self.spec[li]; cols, shp, idx, z, in_shape = cache[li]
            dz = dh * (z > 0)
            W = self.params[2 * li]
            grads[2 * li] = cols.reshape(-1, cols.shape[-1]).T @ dz.reshape(-1, dz.shape[-1]); grads[2 * li + 1] = dz.sum((0, 1))
            dcols = (dz @ W.T).reshape(dz.shape[0], dz.shape[1], k, -1)
            dXp = np.zeros(shp, np.float32)
            for j in range(k): dXp[:, idx[:, j], :] += dcols[:, :, j, :]
            p = k // 2; dh = dXp[:, p:p + in_shape[1], :]
        return grads

    def predict(self, X, batch=512):
        out = []
        for i in range(0, len(X), batch):
            l, _ = self.forward(X[i:i + batch]); l = l - l.max(1, keepdims=True); e = np.exp(l); out.append(e / e.sum(1, keepdims=True))
        return np.concatenate(out) if out else np.zeros((0, self.params[-1].shape[0]))

    def export(self, keys, classes, meta):
        layers = []
        for li, (k, cout, s) in enumerate(self.spec):
            layers.append({'type': 'conv1d', 'k': k, 'stride': s, 'out': cout, 'w': np.round(self.params[2 * li], 5).tolist(), 'b': np.round(self.params[2 * li + 1], 5).tolist()})
        layers.append({'type': 'mean_time'})
        layers.append({'type': 'dense', 'w': np.round(self.params[-2], 5).tolist(), 'b': np.round(self.params[-1], 5).tolist()})
        return {'format': 'mht-gesture-net', 'version': 1, 'hz': HZ, 'window': WIN, 'features': keys, 'classes': classes, 'layers': layers, 'meta': meta}


def train(seqs, n_classes, keys, epochs=40, per_class=600, seed=0, log=None):
    """seqs: list of (X (n, F), labels (n,) with -1 = not used). Windows end on a labelled frame and lie >= 80 % in its class."""
    rng = np.random.default_rng(seed); aug = Augment(keys, rng)
    ends = [[] for _ in range(n_classes)]
    for si, (X, y) in enumerate(seqs):
        for e in range(WIN, len(X) + 1, 3):
            c = y[e - 1]
            if c >= 0 and (y[e - WIN:e] == c).mean() >= 0.8: ends[c].append((si, e))
    if any(len(e) == 0 for e in ends): raise SystemExit('a class has no training windows')
    net = Net(len(keys), n_classes, rng)
    m = [np.zeros_like(p) for p in net.params]; v = [np.zeros_like(p) for p in net.params]; step = 0
    lr, b1, b2, wd = 3e-3, 0.9, 0.999, 1e-4
    for ep in range(epochs):
        batch_X, batch_y = [], []
        for c in range(n_classes):
            for _ in range(per_class):
                si, e = ends[c][rng.integers(len(ends[c]))]
                w = aug.window(seqs[si][0], e, True)
                if w is not None: batch_X.append(w); batch_y.append(c)
        Xa = np.array(batch_X, np.float32); ya = np.array(batch_y); order = rng.permutation(len(ya)); loss_sum = 0
        for i in range(0, len(order), 64):
            b = order[i:i + 64]; logits, aux = net.forward(Xa[b], True, rng)
            l = logits - logits.max(1, keepdims=True); p = np.exp(l); p /= p.sum(1, keepdims=True)
            loss_sum += -np.log(p[np.arange(len(b)), ya[b]] + 1e-9).sum()
            d = p; d[np.arange(len(b)), ya[b]] -= 1; d /= len(b)
            grads = net.backward(d, aux); step += 1
            for k, g in enumerate(grads):
                g = g + wd * net.params[k]
                m[k] = b1 * m[k] + (1 - b1) * g; v[k] = b2 * v[k] + (1 - b2) * g * g
                net.params[k] -= (lr * (0.5 * (1 + math.cos(math.pi * ep / epochs)))) * (m[k] / (1 - b1 ** step)) / (np.sqrt(v[k] / (1 - b2 ** step)) + 1e-8)
        if log: log(f'epoch {ep + 1}/{epochs} loss {loss_sum / len(order):.3f}')
    return net


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('source', choices=['sessions', 'gestures']); ap.add_argument('files', nargs='+')
    ap.add_argument('--classes', nargs='*', default=[], help='for sessions: TASK:NAME pairs, e.g. 2:R_horizontal')
    ap.add_argument('--muscle', action='store_true', help='use the armband as input too'); ap.add_argument('--epochs', type=int, default=40)
    ap.add_argument('-o', '--out', default='mht_gesture_net.json')
    a = ap.parse_args(); keys = feature_keys(a.muscle)
    if a.source == 'sessions':
        cls = [c.split(':', 1) for c in a.classes]
        if not cls: raise SystemExit('--classes TASK:NAME ... is needed with sessions')
        tmap = {int(t): i for i, (t, _) in enumerate(cls)}; names = [n for _, n in cls]; seqs = []
        for f in a.files:
            X, lab = session_matrix(json.load(open(f))['frames'], keys)
            seqs.append((X, np.array([tmap.get(int(t), -1) for t in lab])))
    else:
        ex = [e for f in a.files for e in gesture_set_examples(f, keys)]
        names = sorted({n for _, n in ex}); seqs = []
        for X, n in ex:      # an example shorter than the window is padded with its first frame
            if len(X) < WIN: X = np.concatenate([np.repeat(X[:1], WIN - len(X), 0), X])
            seqs.append((X, np.full(len(X), names.index(n))))
    net = train(seqs, len(names), keys, a.epochs, log=lambda s: print(s, file=sys.stderr))
    json.dump(net.export(keys, names, {'source': a.source, 'files': [os.path.basename(f) for f in a.files]}), open(a.out, 'w'))
    print('model written to', a.out, '- classes:', ', '.join(names))


if __name__ == '__main__':
    main()
