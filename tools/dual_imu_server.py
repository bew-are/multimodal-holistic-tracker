#!/usr/bin/env python3
import json
import math
import time
import socket
import struct
import threading
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
import serial

import argparse, os, socket as _socket
HERE = os.path.dirname(os.path.abspath(__file__))

def local_ip():
    """IP address of this Mac on the local network (for the phone / sensors)."""
    try:
        s = _socket.socket(_socket.AF_INET, _socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80)); ip = s.getsockname()[0]; s.close(); return ip
    except Exception:
        return "127.0.0.1"
import glob

def find_witmotion_port():
    """First USB-serial adapter found (WitMotion uses CH340/CP210x)."""
    for pat in ('/dev/cu.usbserial-*', '/dev/cu.wchusbserial*', '/dev/cu.SLAB_USBtoUART*', '/dev/cu.usbmodem*'):
        found = sorted(glob.glob(pat))
        if found:
            return found[0]
    return None

_ap = argparse.ArgumentParser(description="Dual-IMU kinematics server (WitMotion USB + Colmi ring)")
_ap.add_argument("--port", type=int, default=int(os.environ.get("IMU_PORT", 8000)), help="HTTP port")
_ap.add_argument("--serial", default=os.environ.get("WITMOTION_PORT"), help="WitMotion serial device (auto-detected if omitted)")
_args = _ap.parse_args()
HTTP_PORT = _args.port
WITMOTION_PORT = _args.serial or find_witmotion_port() or '/dev/cu.usbserial'
WITMOTION_BAUD = 9600

# Stato condiviso
state = {
    # Sensore 1: WitMotion (Braccio / Omero)
    "arm": {
        "roll": 0.0,
        "pitch": 0.0,
        "yaw": 0.0,
        "online": False
    },
    # Sensore 2: Colmi R02 (Avambraccio / Polso / Mano)
    "ring": {
        "pitch": 0.0,
        "roll": 0.0,
        "accX": 0.0,
        "accY": 0.0,
        "accZ": 0.0,
        "online": False
    },
    "hz_arm": 0,
    "hz_ring": 0
}

clients = []
clients_lock = threading.Lock()
state_lock = threading.Lock()

def broadcast(data):
    msg = f"data: {json.dumps(data)}\n\n".encode("utf-8")
    with clients_lock:
        to_remove = []
        for wfile in clients:
            try:
                wfile.write(msg)
                wfile.flush()
            except Exception:
                to_remove.append(wfile)
        for wfile in to_remove:
            clients.remove(wfile)

# Thread di lettura seriale WitMotion
def witmotion_reader():
    global state
    while True:
        try:
            ser = serial.Serial(WITMOTION_PORT, WITMOTION_BAUD, timeout=1.0)
            print(f"✅ WitMotion connected on {WITMOTION_PORT} at {WITMOTION_BAUD} baud", flush=True)
            buf = bytearray()
            arm_packets = 0
            last_sec = time.time()

            while True:
                b = ser.read(1)
                if not b:
                    continue
                buf += b
                
                # Cerca pacchetto WT55
                idx = buf.find(b'WT55')
                if idx != -1 and len(buf) >= idx + 44:
                    pkt = buf[idx:idx+44]
                    buf = buf[idx+44:]

                    try:
                        shorts = struct.unpack('<hhhhhhhhhhhh', pkt[16:40])
                        roll = shorts[6] / 32768.0 * 180.0
                        pitch = shorts[7] / 32768.0 * 180.0
                        yaw = shorts[8] / 32768.0 * 180.0

                        arm_packets += 1
                        now = time.time()
                        if now - last_sec >= 1.0:
                            state["hz_arm"] = arm_packets
                            arm_packets = 0
                            last_sec = now

                        with state_lock:
                            state["arm"]["roll"] = roll
                            state["arm"]["pitch"] = pitch
                            state["arm"]["yaw"] = yaw
                            state["arm"]["online"] = True

                        broadcast({
                            "type": "arm_update",
                            "arm": state["arm"],
                            "hz_arm": state["hz_arm"]
                        })
                    except Exception:
                        pass

        except Exception as e:
            with state_lock:
                state["arm"]["online"] = False
            time.sleep(2.0)

class DualSensorHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args): return

    def do_OPTIONS(self):
        self.send_response(200)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.send_header('Content-Length', '0')
        self.end_headers()

    def do_GET(self):
        global clients
        if self.path == '/' or self.path.startswith('/index.html'):
            try:
                with open(os.path.join(HERE, 'dual_imu_visualizer.html'), 'rb') as f:
                    content = f.read()
                self.send_response(200)
                self.send_header('Content-Type', 'text/html; charset=utf-8')
                self.send_header('Content-Length', str(len(content)))
                self.end_headers()
                self.wfile.write(content)
            except Exception as e:
                self.send_response(500)
                self.end_headers()
                self.wfile.write(str(e).encode('utf-8'))
        elif self.path == '/events':
            self.send_response(200)
            self.send_header('Content-Type', 'text/event-stream')
            self.send_header('Cache-Control', 'no-cache')
            self.send_header('Connection', 'keep-alive')
            self.send_header('Access-Control-Allow-Origin', '*')
            self.end_headers()
            with clients_lock:
                clients.append(self.wfile)
            try:
                while True: time.sleep(1)
            except Exception: pass
        else:
            self.send_response(404)
            self.end_headers()

    # Endpoint POST: riceve dati dall'Anello Colmi via WebBluetooth dal browser
    def do_POST(self):
        global state
        content_len = int(self.headers.get('Content-Length', 0))
        post_data = self.rfile.read(content_len)

        if self.path == '/colmi':
            try:
                data = json.loads(post_data.decode('utf-8'))
                with state_lock:
                    state["ring"]["pitch"] = float(data.get("pitch", 0.0))
                    state["ring"]["roll"] = float(data.get("roll", 0.0))
                    state["ring"]["accX"] = float(data.get("accX", 0.0))
                    state["ring"]["accY"] = float(data.get("accY", 0.0))
                    state["ring"]["accZ"] = float(data.get("accZ", 0.0))
                    state["ring"]["online"] = True

                broadcast({
                    "type": "ring_update",
                    "ring": state["ring"]
                })
            except Exception:
                pass

        self.send_response(200)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', '15')
        self.end_headers()
        self.wfile.write(b'{"status":"ok"}')

def run():
    # Avvia lettore seriale WitMotion in background
    t_wit = threading.Thread(target=witmotion_reader, daemon=True)
    t_wit.start()

    server_address = ('0.0.0.0', HTTP_PORT)
    httpd = ThreadingHTTPServer(server_address, DualSensorHandler)
    print(f"\n======================================================")
    print(f"🚀 Dual-IMU kinematics server on port {HTTP_PORT}")
    print(f"🔵 WitMotion: USB serial on {WITMOTION_PORT}")
    print(f"🟢 Colmi R02: Web Bluetooth inside the page")
    print(f"💻 Open: http://localhost:{HTTP_PORT}")
    print(f"======================================================\n", flush=True)
    httpd.serve_forever()

if __name__ == '__main__':
    run()
