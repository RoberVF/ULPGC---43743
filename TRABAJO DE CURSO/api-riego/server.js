const express = require('express');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const API_KEY = process.env.API_KEY || 'cambia-esta-clave';   // La misma que lleva el gateway
const FICHERO = path.join(__dirname, 'datos.json');
const MAX_MENSAJES = 500;

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ---------- Datos (en memoria y copiados a datos.json) ----------

let datos = {
  estado: {
    nivel_cm: null,      // Nivel de agua del depósito
    humedad: null,       // % de humedad del suelo
    riego: 'OFF',        // ON / OFF
    bloqueado: false,    // true si el último intento de riego se bloqueó por falta de agua
    actualizado: {}      // Fecha de la última actualización de cada dato
  },
  riegos: [],            // Historial de riegos terminados
  mensajes: []           // Últimos mensajes recibidos de la malla
};

try {
  datos = JSON.parse(fs.readFileSync(FICHERO, 'utf8'));
  console.log('Datos cargados de datos.json');
} catch {
  console.log('Sin datos previos, se empieza de cero');
}

function guardar() {
  fs.writeFile(FICHERO, JSON.stringify(datos, null, 2), (err) => {
    if (err) console.error('No se pudo guardar datos.json:', err.message);
  });
}

function parsearPayload(payload) {
  const campos = {};
  for (const parte of String(payload).trim().split(/\s+/)) {
    const [clave, valor] = parte.split('=');
    if (clave && valor !== undefined) campos[clave] = valor;
  }
  return campos;
}

function comprobarClave(req, res, next) {
  if (req.get('X-API-Key') !== API_KEY) {
    return res.status(401).json({ error: 'API key incorrecta' });
  }
  next();
}

// ---------- Entrada de datos (gateway) ----------

app.post('/api/mensajes', comprobarClave, (req, res) => {
  const { origen, id, via, saltos, rssi, snr, payload } = req.body || {};
  if (origen === undefined || payload === undefined) {
    return res.status(400).json({ error: 'Faltan los campos origen o payload' });
  }

  const ahora = new Date().toISOString();
  const campos = parsearPayload(payload);

  datos.mensajes.push({ recibido: ahora, origen, id, via, saltos, rssi, snr, payload });
  if (datos.mensajes.length > MAX_MENSAJES) datos.mensajes.shift();

  const e = datos.estado;

  if (campos.nivel !== undefined) {
    e.nivel_cm = parseFloat(campos.nivel);
    e.actualizado.nivel = ahora;
  }

  if (campos.hum !== undefined) {
    e.humedad = parseFloat(campos.hum);
    e.actualizado.humedad = ahora;
  }

  if (campos.riego !== undefined) {
    e.actualizado.riego = ahora;
    if (campos.riego === 'BLOQ') {
      e.bloqueado = true;
    } else if (campos.riego === 'ON') {
      e.riego = 'ON';
      e.bloqueado = false;
    } else if (campos.riego === 'OFF') {
      e.riego = 'OFF';
      datos.riegos.push({
        fin: ahora,
        duracion_s: parseInt(campos.t, 10) || 0,
        litros_estimados: parseFloat(campos.l) || 0
      });
    }
  }

  guardar();
  console.log(`[${ahora}] nodo ${origen} (saltos=${saltos}, RSSI=${rssi}): ${payload}`);
  res.status(201).json({ ok: true });
});

// ---------- Consulta ----------

app.get('/api/estado', (req, res) => {
  const litrosTotales = datos.riegos.reduce((suma, r) => suma + r.litros_estimados, 0);
  res.json({
    ...datos.estado,
    riegos_realizados: datos.riegos.length,
    litros_totales_estimados: Math.round(litrosTotales * 10) / 10
  });
});

app.get('/api/riegos', (req, res) => {
  res.json(datos.riegos);
});

app.get('/api/mensajes', (req, res) => {
  const limite = Math.min(parseInt(req.query.limite, 10) || 50, MAX_MENSAJES);
  res.json(datos.mensajes.slice(-limite).reverse());
});

app.listen(PORT, () => {
  console.log(`API de riego escuchando en http://localhost:${PORT}`);
});
