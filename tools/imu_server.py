#!/usr/bin/env python3
import json
import math
import time
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
import threading

import argparse, os, socket as _socket
HERE = os.path.dirname(os.path.abspath(__file__))

def local_ip():
    """IP address of this Mac on the local network (for the phone / sensors)."""
    try:
        s = _socket.socket(_socket.AF_INET, _socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80)); ip = s.getsockname()[0]; s.close(); return ip
    except Exception:
        return "127.0.0.1"

_ap = argparse.ArgumentParser(description="IMU test server (iPhone Sensor Logger -> 3D visualizer)")
_ap.add_argument("--port", type=int, default=int(os.environ.get("IMU_PORT", 8000)))
PORT = _ap.parse_args().port

state = {
    "last_time": None,
    "acc": {"x": 0.0, "y": 0.0, "z": 0.0},
    "naive_vel": {"x": 0.0, "y": 0.0, "z": 0.0},
    "naive_pos": {"x": 0.0, "y": 0.0, "z": 0.0},
    "smart_vel": {"x": 0.0, "y": 0.0, "z": 0.0},
    "smart_pos": {"x": 0.0, "y": 0.0, "z": 0.0},
    "hz": 0
}

clients = []
clients_lock = threading.Lock()

packet_count = 0
last_hz_check = time.time()
first_packet_logged = False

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

class IMUHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        return

    def do_OPTIONS(self):
        self.send_response(200)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-requested-with')
        self.send_header('Content-Length', '0')
        self.end_headers()

    def do_GET(self):
        global clients
        if self.path == '/' or self.path.startswith('/index.html'):
            try:
                with open(os.path.join(HERE, 'imu_visualizer.html'), 'rb') as f:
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
                while True:
                    time.sleep(1)
            except Exception:
                pass
        else:
            self.send_response(404)
            self.end_headers()

    def do_POST(self):
        global packet_count, last_hz_check, state, first_packet_logged
        content_len = int(self.headers.get('Content-Length', 0))
        post_data = self.rfile.read(content_len)

        if self.path == '/reset':
            state["naive_vel"] = {"x": 0.0, "y": 0.0, "z": 0.0}
            state["naive_pos"] = {"x": 0.0, "y": 0.0, "z": 0.0}
            state["smart_vel"] = {"x": 0.0, "y": 0.0, "z": 0.0}
            state["smart_pos"] = {"x": 0.0, "y": 0.0, "z": 0.0}
            self.send_response(200)
            self.send_header('Access-Control-Allow-Origin', '*')
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', '18')
            self.end_headers()
            self.wfile.write(b'{"status":"reset"}')
            broadcast({"type": "reset"})
            return

        # Risposta immediata con Content-Length esplicito per non confondere iOS NSURLSession
        resp_body = b'{"status":"ok"}'
        self.send_response(200)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(resp_body)))
        self.end_headers()
        self.wfile.write(resp_body)

        try:
            data = json.loads(post_data.decode('utf-8'))
        except Exception:
            return

        payload = data.get("payload", [])
        if not isinstance(payload, list):
            return

        if not first_packet_logged:
            print("📲 Ricevuto primo pacchetto di dati dall'iPhone con successo!", flush=True)
            first_packet_logged = True

        packet_count += len(payload)
        now_time = time.time()

        if now_time - last_hz_check >= 1.0:
            state["hz"] = packet_count
            packet_count = 0
            last_hz_check = now_time

        for item in payload:
            name = item.get("name", "").lower()
            vals = item.get("values", {})
            if not vals:
                continue

            if "linear_acceleration" in name or "accelerometer" in name:
                ax = float(vals.get("x", 0.0))
                ay = float(vals.get("y", 0.0))
                az = float(vals.get("z", 0.0))

                t_ns = item.get("time")
                t = (t_ns / 1e9) if t_ns else now_time

                if state["last_time"] is not None and t > state["last_time"]:
                    dt = t - state["last_time"]
                    if dt > 0.2:
                        dt = 0.02

                    # 1. NAIVE
                    state["naive_vel"]["x"] += ax * dt
                    state["naive_vel"]["y"] += ay * dt
                    state["naive_vel"]["z"] += az * dt

                    state["naive_pos"]["x"] += state["naive_vel"]["x"] * dt
                    state["naive_pos"]["y"] += state["naive_vel"]["y"] * dt
                    state["naive_pos"]["z"] += state["naive_vel"]["z"] * dt

                    # 2. SMART ZUPT
                    mag = math.sqrt(ax * ax + ay * ay + az * az)
                    NOISE_FLOOR = 0.14

                    if mag < NOISE_FLOOR:
                        state["smart_vel"]["x"] *= 0.65
                        state["smart_vel"]["y"] *= 0.65
                        state["smart_vel"]["z"] *= 0.65
                        if mag < 0.07:
                            state["smart_vel"]["x"] = 0.0
                            state["smart_vel"]["y"] = 0.0
                            state["smart_vel"]["z"] = 0.0
                    else:
                        factor = (mag - NOISE_FLOOR) / mag
                        state["smart_vel"]["x"] += (ax * factor) * dt
                        state["smart_vel"]["y"] += (ay * factor) * dt
                        state["smart_vel"]["z"] += (az * factor) * dt

                        state["smart_vel"]["x"] *= 0.985
                        state["smart_vel"]["y"] *= 0.985
                        state["smart_vel"]["z"] *= 0.985

                    state["smart_pos"]["x"] += state["smart_vel"]["x"] * dt
                    state["smart_pos"]["y"] += state["smart_vel"]["y"] * dt
                    state["smart_pos"]["z"] += state["smart_vel"]["z"] * dt

                state["last_time"] = t
                state["acc"] = {"x": ax, "y": ay, "z": az}

        broadcast({
            "type": "update",
            "acc": state["acc"],
            "naive_pos": state["naive_pos"],
            "smart_pos": state["smart_pos"],
            "hz": state["hz"]
        })

def run():
    server_address = ('0.0.0.0', PORT)
    httpd = ThreadingHTTPServer(server_address, IMUHandler)
    print(f"\n======================================================")
    print(f"🚀 IMU test server on port {PORT}")
    print(f"📱 In Sensor Logger (iPhone) enter:")
    print(f"   http://{local_ip()}:{PORT}/data")
    print(f"💻 Visualizer on this Mac: http://localhost:{PORT}")
    print(f"======================================================\n", flush=True)
    httpd.serve_forever()

if __name__ == '__main__':
    run()
