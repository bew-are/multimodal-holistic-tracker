# Third-party components

MHT includes offline copies of the following components in `vendor/`. They are distributed under their own licenses, not under the GPL of MHT.

| Component | Files | License |
| --- | --- | --- |
| MediaPipe Tasks Vision 0.10.8 (Google) | `vendor/mediapipe/` (JavaScript bundle and WebAssembly) | Apache License 2.0 |
| MediaPipe models: pose, hand and face landmarkers (Google) | `vendor/models/*.task` | Apache License 2.0 |
| Plotly.js 2.27.0 | `vendor/plotly-2.27.0.min.js` | MIT License |
| Instrument Serif (fonts) | `vendor/fonts/InstrumentSerif-*` | SIL Open Font License 1.1 |
| JetBrains Mono (fonts) | `vendor/fonts/JetBrainsMono-*` | SIL Open Font License 1.1 |

Node.js dependencies installed by `npm install` (`express`, `cors`) are MIT-licensed. The optional Python components use `depthai` (Luxonis, MIT), `opencv-python` (Apache 2.0) and `mediapipe` (Apache 2.0), installed separately.
