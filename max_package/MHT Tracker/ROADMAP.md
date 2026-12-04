# MHT in Max senza browser: tabella di marcia

Obiettivo: rifare in `[mht]` tutte le funzioni di `tracker.html`. Ogni pezzo nuovo va verificato contro il tracker con le sue stesse formule, estratte dal file HTML; il tracker nel browser resta utilizzabile finché ogni tappa non è verificata.

Architettura:
- **motore camera** (`python/mht_engine.py`, Python + MediaPipe): fa il riconoscimento dei punti e i calcoli;
- **bridge** (`mht_bridge_max.js`, invariato): routing, controllo del flusso, uscite verso Max;
- **sensori** (`node.script`): Bluetooth e porta seriale;
- **Max**: audio, registrazione, interfaccia.

Tutti passano dallo stesso `POST /data` del bridge, quindi in Max gli indirizzi restano quelli di sempre.

| Tappa | Funzioni del tracker | Dove | Stato |
|---|---|---|---|
| 1 | Mani: fingers, pron, index, pinch, gesture_creature | motore camera | fatto, formule verificate |
| 2 | Corpo e viso: x, y, eflex, sabd, wflex, knee, testa e colonna, coordinate dei 9 punti, emozioni, occhi chiusi | motore camera | fatto, formule verificate |
| 3 | Dinamica: ampiezza, velocità angolare, velocità lineare, punto di riferimento, punti personalizzati | motore camera | fatto, formule verificate (`tools/check_dynamics_formulas.py`) |
| 4 | Sensori Bluetooth: anello Colmi, ESP32, Nano 33 BLE, EMG, Waveshare | node.script (libreria Bluetooth per Node) | da fare |
| 5 | Sensori seriali: armband a 12 canali (taratura, angolo, gesti appresi, batteria), WitMotion | node.script (`mht_serial.js`, senza librerie) | formule verificate su segnali sintetici; da provare con i dispositivi veri |
| 6 | Correzione della deriva dell'IMU con la camera (pose_reset, continuous_fusion) | motore e sensori | da fare |
| 7 | Audio: loudness, pitch, centroid, spread, skewness, kurtosis, rolloff, flatness, crest, rilevamento dei colpi | Max (`mht_audio.js` in `[v8]`, segnale nel secondo ingresso) | formule verificate (`tools/check_audio_formulas.js`) e analizzatore confrontato con Chromium; da provare in Max |
| 8 | Dialogo multimodale: kineticEnergy, stiffnessIndex, soundCoupling, onsetLeadMs, … | node.script (`mht_multimodal.js`) | formule verificate (`tools/check_multimodal_formulas.js`); kinetic, sound e timbral pronti, spatial e gyro aspettano i sensori della tappa 4; da provare in Max |
| 9 | Camera Luxonis e profondità (angoli 3D, depth) | motore (depthai, già in Python) | da fare |
| 10 | Registrazione: file di sessione JSON compatibile con le analisi, video, audio di Max, eventi dei task | Max e node.script | da fare |
| 11 | Interfaccia: Setup, ROUTING, monitor, risultati, editor video | patch Max (`[jweb]` solo per i pannelli) | da fare |
| 12 | Visual: particelle e griglia (bridge.js, porta 3000) | invariato | da collegare |
| 13 | RPLIDAR: mani su una superficie, piedi su una pedana (tocco, posizione, velocità, rilascio) | nel tracker in Chrome (Web Serial, plug and play, tipo `lidar` nel bridge); qui resta anche il lettore `python/mht_lidar.py` di [mht], con taratura | provato con un lidar simulato (`tools/check_lidar.py`); con il RPLIDAR C1 vero (460800, circa 10 giri/s, circa 500 punti a giro) lettura verificata, taratura e zona da provare sulla superficie |
