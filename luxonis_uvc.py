#!/usr/bin/env python3
"""
Luxonis OAK Camera Runner & HTTP Stream Server
Avvia la telecamera Luxonis OAK e trasmette lo stream video via HTTP MJPEG su http://localhost:8090/video_feed

Versione aggiornata per depthai v3.x (richiede depthai >= 3.0:
la vecchia API v2 con XLinkOut non inizializzava correttamente i sensori di questa unità,
producendo solo frame a tinta unita verde/magenta).
"""

import os
import time
import struct
import sys
import socket
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from socketserver import ThreadingMixIn

try:
    import depthai as dai
    import cv2
    import numpy as np
except ImportError as e:
    print("❌ Errore: dipendenze mancanti. Esegui: pip install depthai opencv-python numpy", flush=True)
    sys.exit(1)

def encode_status_frame(text="In attesa fotocamera Luxonis..."):
    img = np.zeros((720, 1280, 3), dtype=np.uint8)
    img[:] = (30, 30, 30)
    font = cv2.FONT_HERSHEY_SIMPLEX
    text_size = cv2.getTextSize(text, font, 1.1, 2)[0]
    text_x = (1280 - text_size[0]) // 2
    text_y = (720 + text_size[1]) // 2
    cv2.putText(img, text, (text_x, text_y), font, 1.1, (0, 200, 255), 2, cv2.LINE_AA)
    _, encoded = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 70])
    return encoded.tobytes()

frame_condition = threading.Condition()
output_frame = encode_status_frame("Inizializzazione Luxonis OAK...")
frame_version = 0
is_running = True
PORT = 8090

# ---- Depth (stereo OAK models only), aligned to the colour image ----
# GET /depth -> b'MHTD' + <HHffffI (width, height, fx, fy, cx, cy, sequence) + width*height uint16 depth in mm
# fx, fy, cx, cy are the colour camera intrinsics at the depth map resolution, so a landmark at
# normalised (x, y) is pixel (x*width, y*height) and its 3D point is ((u-cx)*Z/fx, (v-cy)*Z/fy, Z).
DEPTH_W, DEPTH_H = 320, 180
depth_lock = threading.Lock()
depth_payload = None          # bytes ready to send
depth_status = "starting"     # "ok" | "no stereo cameras on this model" | "off: <reason>"
depth_failed = False          # set when the stereo pipeline could not start: video keeps working without it

class ThreadedHTTPServer(ThreadingMixIn, HTTPServer):
    daemon_threads = True

class CamHandler(BaseHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', '*')
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(200)
        self.end_headers()

    def do_HEAD(self):
        self.send_response(200)
        self.send_header('Content-Type', 'multipart/x-mixed-replace; boundary=frame')
        self.end_headers()

    def do_GET(self):
        global output_frame, frame_version, frame_condition, is_running
        clean_path = self.path.split('?')[0]
        if clean_path == '/depth':
            with depth_lock:
                payload, status = depth_payload, depth_status
            if payload is None:
                body = ('{"depth": false, "status": "%s"}' % status.replace('"', "'")).encode('utf-8')
                self.send_response(503)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(body)))
                self.send_header('Cache-Control', 'no-store')
                self.end_headers()
                self.wfile.write(body)
                return
            self.send_response(200)
            self.send_header('Content-Type', 'application/octet-stream')
            self.send_header('Content-Length', str(len(payload)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            try:
                self.wfile.write(payload)
            except (BrokenPipeError, ConnectionResetError):
                pass
            return
        if clean_path in ['/video_feed', '/', '/stream']:
            try:
                self.connection.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            except Exception:
                pass

            self.send_response(200)
            self.send_header('Content-Type', 'multipart/x-mixed-replace; boundary=frame')
            self.send_header('Cache-Control', 'no-store, no-cache, must-revalidate, pre-check=0, post-check=0, max-age=0')
            self.send_header('Pragma', 'no-cache')
            self.send_header('Connection', 'close')
            self.end_headers()

            last_version = -1
            while is_running:
                with frame_condition:
                    if frame_version == last_version:
                        # Attende il rilascio di un nuovo fotogramma (max 50ms per evitare deadlock)
                        if not frame_condition.wait(timeout=0.05):
                            continue
                    byte_frame = output_frame
                    last_version = frame_version

                if byte_frame is not None:
                    try:
                        chunk = (
                            b'--frame\r\n'
                            b'Content-Type: image/jpeg\r\n'
                            b'Content-Length: ' + str(len(byte_frame)).encode('ascii') + b'\r\n\r\n' +
                            byte_frame +
                            b'\r\n'
                        )
                        self.wfile.write(chunk)
                        self.wfile.flush()
                    except (BrokenPipeError, ConnectionResetError):
                        break
        else:
            self.send_error(404)

def run_luxonis_camera():
    global output_frame, frame_version, frame_condition, is_running, depth_payload, depth_status, depth_failed
    print("==================================================", flush=True)
    print("🔍 Avvio gestore telecamera Luxonis OAK...", flush=True)
    print("==================================================", flush=True)

    while is_running:
        try:
            devices = dai.Device.getAllAvailableDevices()
            if not devices:
                print("⏳ In attesa del collegamento USB della telecamera Luxonis OAK...", flush=True)
                with frame_condition:
                    output_frame = encode_status_frame("Ricerca telecamera Luxonis OAK USB...")
                    frame_version += 1
                    frame_condition.notify_all()
                time.sleep(1.0)
                continue

            dev = devices[0]
            dev_id = dev.getDeviceId()
            print(f"✅ Trovata/e {len(devices)} telecamera/e Luxonis: {[d.getDeviceId() for d in devices]}", flush=True)

            force_usb2 = (
                os.environ.get("LUXONIS_USB2") == "1" or
                os.environ.get("FORCE_USB2") == "1" or
                "--usb2" in sys.argv
            )

            device = None
            speed_mode = ""

            if force_usb2:
                print(f"⚡ [USB 2.0] Connessione forzata a Luxonis OAK ({dev_id}) con maxUsbSpeed=dai.UsbSpeed.HIGH...", flush=True)
                with frame_condition:
                    output_frame = encode_status_frame("Connessione forzata USB 2.0 (High Speed)...")
                    frame_version += 1
                    frame_condition.notify_all()
                device = dai.Device(dev, maxUsbSpeed=dai.UsbSpeed.HIGH)
                speed_mode = "USB 2.0 (Forzata)"
            else:
                try:
                    print(f"🔌 [USB 3.0] Tentativo di connessione standard a Luxonis OAK ({dev_id})...", flush=True)
                    with frame_condition:
                        output_frame = encode_status_frame("Connessione Luxonis OAK (USB 3.0 / Auto)...")
                        frame_version += 1
                        frame_condition.notify_all()
                    device = dai.Device(dev)
                    speed_mode = "USB 3.0 (Auto)"
                except Exception as conn_err:
                    err_text = str(conn_err)
                    print(f"⚠️ Connessione USB 3.0 non riuscita ({err_text}).", flush=True)
                    print("🔄 Attivazione automatica fallback USB 2.0 (maxUsbSpeed=dai.UsbSpeed.HIGH)...", flush=True)
                    with frame_condition:
                        output_frame = encode_status_frame("Fallback automatico: Connessione USB 2.0...")
                        frame_version += 1
                        frame_condition.notify_all()
                    device = dai.Device(dev, maxUsbSpeed=dai.UsbSpeed.HIGH)
                    speed_mode = "USB 2.0 (Fallback automatico)"

            with device:
                actual_speed = device.getUsbSpeed()
                speed_str = getattr(actual_speed, 'name', str(actual_speed))
                print(f"🔗 Connesso a Luxonis OAK [{dev_id}] | Velocità negoziata: {speed_str} [{speed_mode}]", flush=True)

                with dai.Pipeline(device) as pipeline:
                    cam = pipeline.create(dai.node.Camera).build(dai.CameraBoardSocket.CAM_A)
                    out = cam.requestOutput((1280, 720))
                    qRgb = out.createOutputQueue(maxSize=1, blocking=False)

                    # Stereo depth aligned to the colour camera (skipped on models without the two mono cameras)
                    qDepth = None
                    depth_intr = None
                    connected = list(device.getConnectedCameras())
                    has_stereo = dai.CameraBoardSocket.CAM_B in connected and dai.CameraBoardSocket.CAM_C in connected
                    if not has_stereo:
                        with depth_lock:
                            depth_status, depth_payload = "no stereo cameras on this model", None
                        print("ℹ️ Questo modello OAK non ha le camere stereo: niente profondità.", flush=True)
                    elif depth_failed or os.environ.get("LUXONIS_NO_DEPTH") == "1":
                        with depth_lock:
                            depth_status, depth_payload = "off: the stereo pipeline did not start", None
                    else:
                        try:
                            stereo = pipeline.create(dai.node.StereoDepth).build(
                                autoCreateCameras=True, presetMode=dai.node.StereoDepth.PresetMode.DEFAULT)
                            stereo.setDepthAlign(dai.CameraBoardSocket.CAM_A)
                            stereo.setOutputSize(DEPTH_W * 2, DEPTH_H * 2)
                            stereo.setLeftRightCheck(True)
                            qDepth = stereo.depth.createOutputQueue(maxSize=1, blocking=False)
                            K = device.readCalibration().getCameraIntrinsics(dai.CameraBoardSocket.CAM_A, 1280, 720)
                            sc = DEPTH_W / 1280.0
                            depth_intr = (K[0][0] * sc, K[1][1] * sc, K[0][2] * sc, K[1][2] * sc)
                        except Exception as build_err:
                            # restart the camera cleanly, video only
                            depth_failed = True
                            with depth_lock:
                                depth_status, depth_payload = "off: " + str(build_err)[:120], None
                            print(f"⚠️ Profondità non disponibile ({build_err}): riavvio solo il video.", flush=True)
                            raise

                    try:
                        pipeline.start()
                    except Exception as start_err:
                        if qDepth is not None:
                            # never lose the video because of depth: retry the camera without it
                            depth_failed = True
                            with depth_lock:
                                depth_status, depth_payload = "off: " + str(start_err)[:120], None
                            print(f"⚠️ Profondità non avviata ({start_err}): riavvio solo il video.", flush=True)
                        raise
                    print(f"🚀 Stream Luxonis OAK attivo su http://localhost:{PORT}/video_feed (Velocità: {speed_str})", flush=True)

                    depth_seq = 0
                    while is_running and pipeline.isRunning():
                        if qDepth is not None:
                            dpk = qDepth.tryGet()
                            if dpk is not None:
                                while qDepth.has():
                                    dpk = qDepth.get()
                                dframe = dpk.getFrame()
                                small = cv2.resize(dframe, (DEPTH_W, DEPTH_H), interpolation=cv2.INTER_NEAREST).astype('<u2')
                                depth_seq = (depth_seq + 1) & 0xFFFFFFFF
                                head = b'MHTD' + struct.pack('<HHffffI', DEPTH_W, DEPTH_H, *depth_intr, depth_seq)
                                with depth_lock:
                                    depth_payload = head + small.tobytes()
                                    depth_status = "ok"
                        pkt = qRgb.tryGet()
                        if pkt is not None:
                            # Se ci sono frame accumulati nella coda, scartali e prendi il più recente per zero ritardo
                            while qRgb.has():
                                pkt = qRgb.get()
                            frame = pkt.getCvFrame()
                            flag, encoded = cv2.imencode(".jpg", frame, [cv2.IMWRITE_JPEG_QUALITY, 70])
                            if flag:
                                with frame_condition:
                                    output_frame = encoded.tobytes()
                                    frame_version += 1
                                    frame_condition.notify_all()
                        else:
                            time.sleep(0.001)
        except Exception as err:
            with depth_lock:
                depth_payload = None
                if depth_status == "ok":
                    depth_status = "reconnecting"
            print(f"⚠️ Errore/Riconnessione Luxonis: {err}", flush=True)
            with frame_condition:
                output_frame = encode_status_frame(f"Riconnessione fotocamera: {err}")
                frame_version += 1
                frame_condition.notify_all()
            time.sleep(1.5)

def main():
    t = threading.Thread(target=run_luxonis_camera, daemon=True)
    t.start()

    server_address = ('', PORT)
    try:
        httpd = ThreadedHTTPServer(server_address, CamHandler)
        print(f"📡 Server HTTP Stream avviato sulla porta {PORT}...", flush=True)
        httpd.serve_forever()
    except Exception as e:
        print(f"❌ Errore avvio server HTTP sulla porta {PORT}: {e}", flush=True)

if __name__ == "__main__":
    main()
