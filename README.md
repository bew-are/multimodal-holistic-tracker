# Multimodal Holistic Tracker (MHT)

[![tests](https://github.com/bew-are/multimodal-holistic-tracker/actions/workflows/tests.yml/badge.svg)](https://github.com/bew-are/multimodal-holistic-tracker/actions/workflows/tests.yml)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](LICENSE)

MHT is an open, browser-based framework for **gestural control in augmented musical performance**. It acquires a performer's gestures through several sensing modalities at once, processes each of them according to its own physical properties, relates them through cross-modal descriptors, and sends the results to sound-programming environments such as **Max/MSP**.

Gesture is modelled as the joint state of three domains:

| Domain | Acquisition | Processing in MHT |
| --- | --- | --- |
| **Kinematic** | camera (MediaPipe body, hand and face landmarks), Luxonis OAK stereo depth, inertial sensors (WitMotion, Colmi R02 ring, ESP32-S3, Arduino Nano 33 BLE), RPLIDAR planar laser | anatomical degrees of freedom in 0–1 (joint angles, forearm pronation/supination, finger opening), hand positions normalised to the performer's body (arm length, trunk height, palm size), IMU orientation with optical drift compensation, contacts on a surface |
| **Physiological** | surface EMG (MyoWare), 12-channel Hall-effect force-myography armband (Sichiray Pegasus) | filtering, rest/maximum calibration, activation 0–1, co-contraction, flexion/extension, onsets, gesture recognition |
| **Acoustic** | any audio input of the browser | 4096-point FFT every frame: RMS, pitch, spectral centroid, spread, roll-off, flatness; sample-accurate onsets |

Cross-modal descriptors are computed **before the musical mapping**: *Kinetic Effort* (movement × muscle), *Action–Sound Coupling* (movement × sound), *Timbral Effort* (muscle × sound), *Spatial Intention* (vision × IMU) and multi-gyroscope joint kinematics (IMU × IMU).

## Statement of need

Gesture tracking for live electronics is usually *additive*: cameras, inertial sensors, muscle sensors and microphones are streamed as raw, independent channels, and every piece, performer and set-up needs its own scaling and mapping. MHT gives composers and performers **ready-to-use values**: body and hand landmarks are reduced to anatomical degrees of freedom normalised to the performer's own body, muscle signals are calibrated, and the relationships between domains are available as descriptors. Everything runs in a standard Chromium browser through web platform APIs (WebAssembly, Web Audio, Web Bluetooth, Web Serial), without drivers, so the same pipeline accepts consumer devices and laboratory sensors.

## Requirements

- **Google Chrome** or another Chromium-based browser (Web Bluetooth and Web Serial are Chromium-only). MHT is developed and tested on macOS; the launcher `start_mht.command` is macOS-oriented, while the browser part should also run on Windows and Linux (not yet tested).
- **Node.js 18+** (for the local bridge that serves the tracker and talks to Max)
- Optional: **Python 3** with `numpy` to train the gesture network; **Max 8/9** (Node for Max is included in Max) to receive the data; **Python 3** with `depthai` for Luxonis OAK cameras; `ffmpeg` to add Max audio to recorded videos

All browser libraries, the MediaPipe engine and its models are included in `vendor/`: the tracker works offline.

## Installation

```bash
git clone https://github.com/bew-are/multimodal-holistic-tracker.git
cd multimodal-holistic-tracker
npm install
```

## Usage

1. Start the bridge and open the tracker:
   - macOS: double-click `start_mht.command`, or
   - any system: `npm start`, then open <http://localhost:8081/tracker.html> in Chrome.
2. In the tracker press **Setup (⚙)**, choose camera, sensors and audio input, press **Confirm**, then **Play (▶)**.
3. The meters show the normalised degrees of freedom of both hands and arms; **SHOW DATA** lists every value, including the cross-modal descriptors enabled in Setup.
4. **REC** records a session; **SAVE DATA** exports it as `mht_session_<subject>_<date>.json` (all raw and derived streams, frame by frame). **ANALYSIS** (`analysis.html`) compares gestures across session files.
5. **REPLAY** plays a session file back with its own timing: Max and the OUTPUT panel receive the recorded values as if they were live, so a patch or a mapping can be tried without a performer. The bar at the bottom has play/pause (space), stop, seek, speed and loop; live inputs are muted until you stop the replay.
6. **GESTURES** opens the gesture recogniser (see *Gesture recognition* below).

The Setup window explains how to connect each device (**HOW TO CONNECT**). The **ROUTING** panel lists every message sent to Max and lets you rename or mute it.

### Connecting to Max

The bridge (`mht_bridge_max.js`) is a Node for Max script: run inside Max, it serves the tracker and sends every value out of its outlet as a plain Max message. The repository includes a minimal patch, **`mht_bridge.maxpat`**: open it in Max from this folder and it starts the bridge by itself (`node.script mht_bridge_max.js @autostart 1`); the first time, click **script npm install** to install the bridge's dependencies. Then open <http://localhost:8081/tracker.html> in Chrome (or run `start_mht.command`, which reuses the bridge already running in Max).

Messages look like this:

```
metrics right fingers 0.42
metrics right pron 0.91
metrics left y 0.63
sensor Band_Total 0.37
multimodal stiffnessIndex 0.12
lidar touch 1 0.42 0.63
```

Connect the left outlet of `[node.script mht_bridge_max.js]` to `[route metrics sensor multimodal lidar ...]` and take each value from there, e.g. `[route metrics]` → `[route right]` → `[route fingers pron x y]`. The **ROUTING** panel of the tracker shows every selector that is currently being sent and can copy a ready `[route ...]` object. To use the bridge in your own patch, copy the `node.script` object of `mht_bridge.maxpat` into it and save the patch in this folder (Node for Max looks for the script next to the patch). Without Max, `npm start` runs the same bridge as a plain Node.js server: the tracker, the recordings and the built-in sound output work the same way.

### Built-in sound output

The **OUTPUT** panel contains a small audio engine (convolution, knuckle-hit trigger, pitch, granulation, FM, filter, delay, reverb) in which any tracked parameter can drive any sound parameter, without Max. It is useful to try mappings and to run the tracker on a computer without Max.

## Gesture recognition

The **GESTURES** panel recognises gestures locally, in two ways:

- **Follower (by examples).** Press **+ADD**, name the gesture, then **REC** and perform it, **STOP** when done; repeat 3–5 times. Examples can be recorded live or while a session is replayed (the replay then runs at 1×). Choose the inputs (hands, arms, body, armband, sound) and the tolerance; a gesture named `rest` teaches what "no gesture" looks like. While you move, the panel shows the probability of each gesture and the progress inside it. **SAVE**/**LOAD** store the gesture set as JSON.
- **Network (trained on the computer).** A small convolutional network, trained with Python 3 and numpy (no other library), from session files recorded with a score (frame by frame task labels) or from gesture sets saved by the panel:

```bash
pip install numpy
python3 tools/train_gesture_net.py sessions S1.json S2.json --classes 2:sweep 3:lift -o model.json
python3 tools/train_gesture_net.py gestures mht_gestures.json -o model.json
```

  Add `--muscle` to include the armband. Load `model.json` with **LOAD MODEL** in the NETWORK section of the panel; it runs in the browser (under 1 ms per inference).

Max receives:

```
gesture sweep 1 0.83          (follower: name, index, probability; 0 = none)
gesture progress 0.42
gesture speed 1.1             (1 = as fast as the examples)
gesture prob sweep 0.83
gesture_net lift 2 0.71       (network)
gesture_net prob lift 0.71
```

Both recognisers also appear as sources (GESTURES group) in the OUTPUT panel.

## Repository layout

| Path | Content |
| --- | --- |
| `tracker.html` | the tracker (vision, sensors, audio analysis, cross-modal descriptors, recording, routing) |
| `analysis.html` | multi-session analysis of recorded files |
| `gesture/` | gesture follower (`mht_gesture.js`), network runtime (`mht_gesture_net.js`), panel and tests |
| `tools/train_gesture_net.py` | training of the gesture network (Python 3 + numpy) |
| `instrument/` | built-in audio engine (`mht_dsp.js`, AudioWorklet), mapping (`mht_map.js`), panel (`mht_instrument.js`) and its tests |
| `mht_bridge_max.js`, `mht_modcache.js` | local HTTP bridge (port 8081, this computer only) that serves the tracker and forwards data to Max |
| `mht_bridge.maxpat` | minimal Max patch that runs the bridge with Node for Max |
| `luxonis_uvc.py`, `luxonis_stream_server.py` | Luxonis OAK camera and depth server |
| `tests/` | automated tests |
| `vendor/` | offline copies of third-party libraries and models (see `THIRD_PARTY_NOTICES.md`) |
| `paper/` | short paper describing the software |

## Tests

```bash
npm test
```

runs the tests of the built-in audio engine (delay, reverb, pitch, FM, granulation, convolution and knuckle-hit trigger, measured on rendered audio), of the gesture follower (synthetic gestures) and network (against a Python reference), and of the LiDAR contact tracker of `tracker.html` on a simulated laser. The tests need no dependencies and run on every push (GitHub Actions).

## Citing

If you use MHT in research or artistic work, please cite it as described in `CITATION.cff` (GitHub shows a *Cite this repository* button).

## Contributing and support

Bug reports, questions and feature requests: [GitHub issues](https://github.com/bew-are/multimodal-holistic-tracker/issues). See `CONTRIBUTING.md` for how to propose changes.

## License

MHT is free software released under the **GNU General Public License v3.0 or later** (`LICENSE`). Third-party libraries in `vendor/` keep their own licenses (`THIRD_PARTY_NOTICES.md`).
