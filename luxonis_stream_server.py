#!/usr/bin/env python3
"""
Luxonis OAK HTTP Stream Server
Avvia la Luxonis OAK e trasmette lo stream video via HTTP MJPEG su http://localhost:8080/video_feed
"""

import time
import cv2
import depthai as dai
from http.server import BaseHTTPRequestHandler, HTTPServer
from socketserver import ThreadingMixIn
import threading

output_frame = None
lock = threading.Lock()

class ThreadedHTTPServer(ThreadingMixIn, HTTPServer):
    """Server HTTP multi-thread per gestire stream MJPEG"""
    daemon_threads = True

class CamHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        global output_frame, lock
        if self.path == '/video_feed' or self.path == '/':
            self.send_response(200)
            self.send_header('Content-Type', 'multipart/x-mixed-replace; boundary=frame')
            self.send_header('Access-Control-Allow-Origin', '*')
            self.end_headers()
            while True:
                with lock:
                    if output_frame is None:
                        continue
                    (flag, encodedImage) = cv2.imencode(".jpg", output_frame)
                    if not flag:
                        continue
                    byte_frame = encodedImage.tobytes()
                try:
                    self.wfile.write(b'--frame\r\n')
                    self.send_header('Content-Type', 'image/jpeg')
                    self.send_header('Content-Length', str(len(byte_frame)))
                    self.end_headers()
                    self.wfile.write(byte_frame)
                    self.wfile.write(b'\r\n')
                    time.sleep(0.03)
                except (BrokenPipeError, ConnectionResetError):
                    break
        else:
            self.send_error(404)

def run_camera():
    global output_frame, lock
    device = None
    try:
        # Tenta connessione USB standard o fallback a USB 2.0
        try:
            device = dai.Device()
        except Exception:
            device = dai.Device(maxUsbSpeed=dai.UsbSpeed.HIGH)
    except Exception as e:
        print(f"❌ Impossibile connettersi alla telecamera: {e}")
        return

    with device:
        speed = getattr(device.getUsbSpeed(), 'name', str(device.getUsbSpeed()))
        print(f"✅ Luxonis OAK connessa (Velocità USB: {speed})")
        with dai.Pipeline(device) as pipeline:
            cam = pipeline.create(dai.node.Camera).build(dai.CameraBoardSocket.CAM_A)
            out = cam.requestOutput((1280, 720))
            qRgb = out.createOutputQueue(maxSize=4, blocking=False)
            pipeline.start()
            print("✅ Luxonis OAK acquisizione avviata!")
            while True:
                inRgb = qRgb.get()
                frame = inRgb.getCvFrame()
                with lock:
                    output_frame = frame

def main():
    t = threading.Thread(target=run_camera, daemon=True)
    t.start()
    
    server_address = ('', 8080)
    httpd = ThreadedHTTPServer(server_address, CamHandler)
    print("--------------------------------------------------")
    print("🚀 Stream HTTP Luxonis attivo su http://localhost:8080/video_feed")
    print("--------------------------------------------------")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("Server arrestato.")

if __name__ == "__main__":
    main()
