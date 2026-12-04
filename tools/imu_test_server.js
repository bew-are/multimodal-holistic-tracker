const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const cors = require('cors');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = socketIo(server, { cors: { origin: "*" } });

app.use(cors());
app.use(express.json({ limit: '20mb' }));
app.use(express.urlencoded({ extended: true, limit: '20mb' }));

// Stato di navigazione inerziale (Calcolo lato server per coerenza)
let state = {
  lastTime: null,
  // Naive (Doppia integrazione pura)
  naive_pos: { x: 0, y: 0, z: 0 },
  naive_vel: { x: 0, y: 0, z: 0 },
  
  // Smart / ZUPT (Zero-Velocity Update + Damping)
  smart_pos: { x: 0, y: 0, z: 0 },
  smart_vel: { x: 0, y: 0, z: 0 },
  
  // Ultima accelerazione lineare ricevuta
  acc: { x: 0, y: 0, z: 0 },
  rot: { roll: 0, pitch: 0, yaw: 0 },
  packetCount: 0,
  hz: 0
};

// Calcolo Hz
let lastHzTime = Date.now();
let packetsInSecond = 0;

setInterval(() => {
  state.hz = packetsInSecond;
  packetsInSecond = 0;
}, 1000);

// Endpoint di ricezione dati da Sensor Logger
app.post('/data', (req, res) => {
  res.status(200).send({ status: 'ok' });

  const payload = req.body.payload;
  if (!payload || !Array.isArray(payload)) return;

  packetsInSecond += payload.length;
  const nowSec = Date.now() / 1000;

  for (const item of payload) {
    const name = item.name ? item.name.toLowerCase() : '';
    const vals = item.values;
    if (!vals) continue;

    // Privilegia "linear_acceleration" (iOS toglie già la gravità) o "accelerometer"
    if (name.includes('linear_acceleration') || name.includes('accelerometer')) {
      const ax = vals.x || 0;
      const ay = vals.y || 0;
      const az = vals.z || 0;
      
      const t = item.time ? (item.time / 1e9) : nowSec; // da nanosecondi a secondi se presente
      
      if (state.lastTime !== null && t > state.lastTime) {
        let dt = t - state.lastTime;
        if (dt > 0.2) dt = 0.02; // protezione da salti o ritardi

        // 1. INTEGRAZIONE NAIVE (Fisica pura senza correzioni)
        state.naive_vel.x += ax * dt;
        state.naive_vel.y += ay * dt;
        state.naive_vel.z += az * dt;

        state.naive_pos.x += state.naive_vel.x * dt;
        state.naive_pos.y += state.naive_vel.y * dt;
        state.naive_pos.z += state.naive_vel.z * dt;

        // 2. INTEGRAZIONE "SMART" (ZUPT neurale/euristico + High-pass filter)
        // Magnitudo dell'accelerazione
        const accMag = Math.sqrt(ax * ax + ay * ay + az * az);
        
        // Soglia di rumore tipica dei MEMS per iPhone (circa 0.12 - 0.20 m/s^2)
        const NOISE_THRESHOLD = 0.15;
        
        if (accMag < NOISE_THRESHOLD) {
          // Zero Velocity Update (ZUPT): la mano è quasi ferma, smorza rapidamente la velocità
          state.smart_vel.x *= 0.70;
          state.smart_vel.y *= 0.70;
          state.smart_vel.z *= 0.70;
          if (accMag < 0.08) {
            state.smart_vel.x = 0;
            state.smart_vel.y = 0;
            state.smart_vel.z = 0;
          }
        } else {
          // Movimento attivo: integra sottraendo un minimo di banda morta (deadband)
          const factor = (accMag - NOISE_THRESHOLD) / accMag;
          state.smart_vel.x += (ax * factor) * dt;
          state.smart_vel.y += (ay * factor) * dt;
          state.smart_vel.z += (az * factor) * dt;
          
          // Damping leggero continuo per prevenire derive infinite
          state.smart_vel.x *= 0.985;
          state.smart_vel.y *= 0.985;
          state.smart_vel.z *= 0.985;
        }

        state.smart_pos.x += state.smart_vel.x * dt;
        state.smart_pos.y += state.smart_vel.y * dt;
        state.smart_pos.z += state.smart_vel.z * dt;
      }
      
      state.lastTime = t;
      state.acc = { x: ax, y: ay, z: az };
    }

    if (name.includes('orientation') || name.includes('device_motion')) {
      state.rot = {
        roll: vals.roll || vals.qx || 0,
        pitch: vals.pitch || vals.qy || 0,
        yaw: vals.yaw || vals.qz || 0
      };
    }
  }

  // Notifica la UI via websocket
  io.emit('imu_update', state);
});

// Reset delle coordinate
app.post('/reset', (req, res) => {
  state.naive_pos = { x: 0, y: 0, z: 0 };
  state.naive_vel = { x: 0, y: 0, z: 0 };
  state.smart_pos = { x: 0, y: 0, z: 0 };
  state.smart_vel = { x: 0, y: 0, z: 0 };
  io.emit('imu_reset');
  res.json({ ok: true });
});

// Serve pagina HTML
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'imu_visualizer.html'));
});

// Port: --port 8000 or IMU_PORT (default 8000)
const argPort = (() => { const i = process.argv.indexOf('--port'); return i > 0 ? parseInt(process.argv[i + 1], 10) : NaN; })();
const PORT = argPort || parseInt(process.env.IMU_PORT || '8000', 10);
const localIp = (() => {
  const nets = require('os').networkInterfaces();
  for (const list of Object.values(nets)) for (const n of list || []) if (n.family === 'IPv4' && !n.internal) return n.address;
  return '127.0.0.1';
})();
server.listen(PORT, '0.0.0.0', () => {
  console.log(`\n======================================================`);
  console.log(`🚀 IMU test server on port ${PORT}`);
  console.log(`📱 In Sensor Logger enter:`);
  console.log(`   http://${localIp}:${PORT}/data`);
  console.log(`💻 3D visualizer on this Mac:`);
  console.log(`   http://localhost:${PORT}`);
  console.log(`======================================================\n`);
});
