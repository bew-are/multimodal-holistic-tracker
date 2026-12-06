# Changelog

## 0.3.0 — 2026-12-06

- Gesture recognition (**GESTURES** in the header). Two recognisers, both running locally in the browser:
  - **Gesture follower**: a gesture is taught with a few examples, recorded live or from a replay (REC/STOP in the panel). Movements and held poses are recognised while they happen, with the position inside the gesture (progress 0–1) and its speed relative to the examples; a `rest` class can be taught for "no gesture". Inputs (left/right hand, arms, body, armband, sound) and tolerance are chosen in the panel; gesture sets are saved and loaded as JSON.
  - **Gesture network**: a small temporal convolutional network (about 10 000 parameters) that looks at the last 2 s of both hands (optionally the armband). It is trained on the computer with `tools/train_gesture_net.py` (Python 3 + numpy only), from session files whose frames carry a task label or from gesture sets saved by the panel, and the exported JSON is loaded in the panel (**LOAD MODEL**).
- New Max messages: `gesture NAME INDEX PROB`, `gesture progress`, `gesture speed`, `gesture prob NAME P` (follower) and `gesture_net NAME INDEX PROB`, `gesture_net prob NAME P` (network). Gesture probabilities, progress and speed are also sources of the OUTPUT panel.
- Tests of the follower on synthetic gestures and of the browser network against a reference computed in Python.

## 0.2.0 — 2026-12-06

- Session replay: a recorded session file (or the session just recorded) can be played back with its own timing (**REPLAY** in the header, or in the session report). Every value goes out again exactly as it was recorded: Max receives the same messages and the OUTPUT panel the same modulators, so mappings and patches can be tried without a performer. Pause, seek, speed (0.25×–2×) and loop; live inputs are muted during the replay and REC is disabled. Values that the session files do not store (landmark-based finger and body joint angles of the OUTPUT panel, LiDAR events, armband gestures) are not replayed.

## 0.1.1 — 2026-12-04

- The repository now contains only the browser system. The Max package and the stand-alone tools are no longer distributed; a minimal Max patch, `mht_bridge.maxpat`, shows how to run the bridge in Max and receive the data, and the README explains the connection.
- The granulation test of the audio engine uses a fixed random sequence, so it gives the same result on every run.

## 0.1.0 — 2026-12-04

First public release.

- Browser tracker: MediaPipe body, hand and face landmarks reduced to normalised anatomical degrees of freedom (joint angles, pronation/supination, finger opening, body-relative hand position); head and trunk posture; Luxonis OAK stereo depth for 3D angles.
- Sensors: WitMotion IMU (Web Serial), Colmi R02 ring, ESP32-S3 and Arduino Nano 33 BLE (Web Bluetooth), MyoWare EMG, 12-channel Hall-effect FMG armband with calibration and gesture recognition, Slamtec RPLIDAR contact tracking.
- Audio analysis (Web Audio): RMS, pitch, spectral descriptors, sample-accurate onsets.
- Cross-modal descriptors: Kinetic Effort, Action–Sound Coupling (centred correlation), Timbral Effort, Spatial Intention, multi-gyroscope joint kinematics; optical–inertial drift compensation.
- Bridge to Max/MSP with a routing table; Max package with the `[mht]` object.
- Session recording and multi-session analysis page.
- Built-in audio engine (OUTPUT panel) with free gesture-to-sound mapping.
- Automated tests of the engine and of the tracker / Max package formulas.
