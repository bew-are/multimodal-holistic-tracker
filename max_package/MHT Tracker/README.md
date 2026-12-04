# MHT Tracker: pacchetto Max (prototipo 0.1)

L'oggetto `[mht]` racchiude il Multimodal Holistic Tracker in un oggetto Max.

## Come funziona
`[mht]` contiene un `node.script` che avvia il bridge MHT (`mht_bridge_max.js`) della cartella MHT. Il codice non viene copiato: il pacchetto deve stare dentro la cartella MHT, oppure esservi collegato. In questo modo l'oggetto usa sempre la stessa versione del bridge.

## Installazione
Su questo Mac, collega il pacchetto alla cartella dei pacchetti di Max e riavvia Max:

    ln -s "$PWD/max_package/MHT Tracker" "$HOME/Documents/Max 9/Packages/MHT Tracker"

Poi scrivi `mht` in un oggetto e apri l'help (tasto destro, Open Help).

## Ingressi
- `open`: apre il tracker in Google Chrome (camera, Bluetooth, sensori seriali).
- `view` / `viewstop`: apre o ferma il tracker dentro Max, in una finestra jweb. È sperimentale: Bluetooth e seriale non funzionano, e la camera è da verificare.
- `status`: stato del bridge (versione e porta).
- `engine start [camera N] [parts hands pose face] [preview] [video FILE] [size W H]` / `engine stop`: la parte camera del tracker **senza browser** (Python + MediaPipe, `~/.venvs/mht-mediapipe`, oppure il Python indicato in `MHT_PYTHON_MP`). Mani, corpo e viso producono gli stessi messaggi e gli stessi indirizzi del tracker: `metrics left/right …` (compresi x, y, wflex, eflex, sabd e knee), testa e colonna, le coordinate dei 9 punti, le emozioni e gli occhi chiusi. Le formule si verificano con `tools/check_engine_formulas.py`. Non usarlo insieme al tracker nel browser: i dati arriverebbero due volte. Le funzioni ancora da rifare sono elencate in ROADMAP.md.
- `engine ref 0|1`: punto di riferimento giallo, come nel tracker. `engine point X Y` / `engine point clear`: fino a 10 punti personalizzati (con `preview` si aggiungono anche con un clic). Come nel tracker, X è sull'immagine specchiata, e `refPoint` e `customPoint_N` escono solo quando il corpo è visibile. Vanno inviati con il motore acceso e si perdono quando si ferma.
- Dinamica (`amp`, `vel`, `spd`, per lato, uscite 1 e 2): ampiezza = distanza dal punto giallo, altrimenti dalla spalla, altrimenti dal centro; `vel` = velocità angolare del gomito in gradi/s (solo con il corpo visibile); `spd` = velocità lineare in larghezze di schermo al secondo. Il tracker le mostra e le registra ma non le invia a Max: passano fuori dal bridge, quindi la tabella ROUTING non le rinomina. Lo smorzamento è per fotogramma, come nel tracker: dipende dal numero di fotogrammi al secondo. Se un lato non si vede non esce nulla (l'ultimo valore resta in Max).
- `audio 1` / `audio 0`: analisi del segnale collegato al **secondo ingresso** (`adc~`, piezo o qualunque segnale), con il DSP acceso. Dalla 4 escono `loudness`, `pitch`, `centroid`, `spread`, `skewness`, `kurtosis`, `rolloff`, `flatness`, `crest` (circa 30 al secondo, stessi indirizzi e arrotondamenti del tracker) e `hit PICCO RMS` a ogni colpo. Come nel tracker, sotto -45 dB tutti i valori sono 0, **loudness compresa** (0 vuol dire silenzio). A differenza del tracker escono anche senza corpo visibile. I colpi sono cercati campione per campione, ma il messaggio arriva con un ritardo di qualche decina di ms al massimo in condizioni normali, e dipende da quanto è occupato Max. Non passano dal bridge. Verifica: `tools/check_audio_formulas.js`.
- `multimodal kinetic|sound|spatial|timbral|gyro 0|1`, `multimodal arm left|right`, `multimodal gyros PROSSIMALE DISTALE`, `multimodal status`, `multimodal off`: dialogo multimodale, stessi indirizzi del tracker (`multimodal kineticEnergy`, ... dalla 4, al massimo 25 volte al secondo). Serve il motore camera acceso; in più `kinetic` richiede l'armband, `sound` l'audio (`audio 1`), `timbral` armband e audio, `spatial` l'anello o una scheda inerziale, `gyro` due sensori. Gli ultimi due aspettano la tappa 4 (Bluetooth): il calcolo c'è, i sensori no. **Differenza voluta dal tracker:** una metrica esce solo finché tutti i suoi ingressi sono vivi (ultimo dato entro 1 s); il tracker dal vivo calcolerebbe con uno 0, e mette `null` solo nella registrazione. `onsetLeadMs` esce solo dopo la prima misura. La 5 dice che cosa manca: `status multimodal kinetic waiting armband`. Verifica: `tools/check_multimodal_formulas.js`.
- `serial list` / `serial start` / `serial stop` / `serial status`: armband e WitMotion **senza browser**. `serial start` apre le porte USB seriali e riconosce il dispositivo dai dati (aprire una porta può riavviare un Arduino collegato); `serial start armband PORTA` o `serial start wit PORTA` la indicano a mano. Il tracker in Chrome deve essere chiuso.
- `band rest`, `band max`, `band orient`, `band reset`, `band charged`, `band train NOME`, `band gestures`, `band forget NOME`, `band recognition 0|1`, `band import FILE`, `band export FILE`: taratura, batteria e gesti dell'armband. Sono salvati in `~/Library/Application Support/MHT/serial_state.json`, separati da quelli di Chrome: la taratura va rifatta, i gesti si possono esportare dal tracker e importare qui.
- Tutti i messaggi che il bridge già accetta: `visual ...`, `rec_level ...`, ecc.
- `lidar start [PORTA] [baud N] [preview]` / `lidar stop`: RPLIDAR Slamtec (`python/mht_lidar.py`, senza librerie da scaricare). Senza porta prova le USB seriali e le velocità 460800 (C1), 115200 (A1, A2M8), 256000 (A2M12, A3, S1), 1000000 (S2, S3). `preview` apre una finestra con i punti: trascinando col mouse si disegna la zona, `c` rifà la taratura.
- `lidar calib [S]` registra la scena vuota (3 s); `lidar zone X0 Y0 X1 Y1` (mm), `lidar zone learn [S]` (6 s, passando la mano su tutta l'area) o `lidar zone clear`; `lidar preset hands|feet`, `lidar param gap|minsize|maxsize|minpts|margin|jump|confirm|hold|maxdist V`, `lidar rotate 0|90|180|270`, `lidar mirror 0|1`, `lidar status`. Tutto è salvato in `~/Library/Application Support/MHT/lidar_state.json`. Il lidar vede un solo piano: va montato a pochi centimetri dalla superficie o dalla pedana.

## Uscite
1. Mano destra: `x`, `y`, `pron`, `fingers`, `wflex`, `sabd`, `eflex`, `pinch`, `gesture`, `index x y`, … seguiti dal valore.
2. Mano sinistra: le stesse chiavi.
3. Sensori: `EMG`, `Band_1`…`Band_12`, `Band_Total`, `Accel_*`, `Gyro_*`, …
4. Tutto il resto, come lo invia il bridge (corpo, viso, audio, multimodal). Escono da qui anche gli indirizzi rinominati nella tabella ROUTING. RPLIDAR: `lidar touch ID X Y` (nuova mano o piede, X Y da 0 a 1 nella zona), `lidar blob ID X Y Xmm Ymm VX VY VEL SIZE` (a ogni giro: VX VY in larghezze di zona al secondo, VEL in mm/s, SIZE in mm), `lidar release ID MS` (durata del contatto), `lidar count N`.
5. Stato: `status server_ready`, `bridge …`, `engine engine_ready W H`, `engine engine_fps N hands M`, `engine stopped`, `serial …`, `lidar port|info|health|rate|calib|zone|error …`, `script …`.

## Limiti del prototipo
- Il bridge usa la porta 8081. Non usare `[mht]` in una patch aperta insieme a HOLISTIC-PARTICELLS.maxpat, che avvia già lo stesso bridge: il secondo bridge segnala "port busy".
- Un solo `[mht]` per volta.
- Il tracker invia sempre a `localhost:8081`.
- Il bridge di supporto ai visual (`bridge.js`, porta 3000) non è incluso.

I patcher si rigenerano con `python3 -P ../tools/make_patchers.py`.
