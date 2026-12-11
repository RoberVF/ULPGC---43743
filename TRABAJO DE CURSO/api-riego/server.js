// API del sistema de riego
// El gateway (Heltec Wireless Bridge) hace POST /api/mensajes con cada mensaje nuevo de la malla.
// La API interpreta el contenido ("nivel=69.2", "hum=35.1", "riego=OFF t=16s l=2.7"...)
// y lo guarda en Supabase. La web (public/index.html) muestra el estado y las gráficas.

const express = require('express');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');

// ---------- Configuración (variables de entorno) ----------

const PORT = process.env.PORT || 3000;
const API_KEY = process.env.API_KEY;                            // La misma que lleva el gateway
const SUPABASE_URL = process.env.SUPABASE_URL;                  // https://xxxx.supabase.co
const SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY;    // sb_secret_... (solo en el servidor)

const faltan = ['API_KEY', 'SUPABASE_URL', 'SUPABASE_SECRET_KEY'].filter((v) => !process.env[v]);
if (faltan.length) {
  console.error(`Faltan variables de entorno: ${faltan.join(', ')}`);
  process.exit(1);
}

const db = createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, {
  auth: { persistSession: false, autoRefreshToken: false }
});

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ---------- Utilidades ----------

// "riego=OFF t=16s l=2.7"  ->  { riego: 'OFF', t: '16s', l: '2.7' }
function parsearPayload(payload) {
  const campos = {};
  for (const parte of String(payload).trim().split(/\s+/)) {
    const [clave, valor] = parte.split('=');
    if (clave && valor !== undefined) campos[clave] = valor;
  }
  return campos;
}

function numero(valor) {
  const n = parseFloat(valor);
  return Number.isFinite(n) ? n : null;
}

// Rango de tiempo pedido por la web: ?horas=1 | 24 | 168
function rango(req) {
  const horas = Math.min(Math.max(numero(req.query.horas) || 24, 0.1), 24 * 30);
  const desde = new Date(Date.now() - horas * 3600 * 1000).toISOString();
  // Tamaño de los intervalos para agrupar puntos en las gráficas
  const intervalo = horas <= 1 ? '15 seconds' : horas <= 24 ? '5 minutes' : '1 hour';
  return { horas, desde, intervalo };
}

function comprobarClave(req, res, next) {
  if (req.get('X-API-Key') !== API_KEY) {
    return res.status(401).json({ error: 'API key incorrecta' });
  }
  next();
}

// Para no repetir try/catch en cada ruta
const ruta = (fn) => (req, res) =>
  fn(req, res).catch((err) => {
    console.error(err);
    res.status(500).json({ error: 'Error en el servidor' });
  });

function comprobar({ error }) {
  if (error) throw error;
}

// ---------- Entrada de datos (gateway) ----------

app.post('/api/mensajes', comprobarClave, ruta(async (req, res) => {
  const { origen, id, via, saltos, rssi, snr, payload } = req.body || {};
  if (numero(origen) === null || typeof payload !== 'string') {
    return res.status(400).json({ error: 'Faltan los campos origen o payload' });
  }

  const recibido = new Date().toISOString();
  const campos = parsearPayload(payload);
  const inserciones = [
    db.from('mensajes').insert({
      recibido, origen, msg_id: numero(id), via: numero(via), saltos: numero(saltos),
      rssi: numero(rssi), snr: numero(snr), payload
    })
  ];

  const nivel = numero(campos.nivel);
  if (nivel !== null) {
    inserciones.push(db.from('lecturas').insert({ recibido, origen, tipo: 'nivel', valor: nivel }));
  }

  const humedad = numero(campos.hum);
  if (humedad !== null) {
    inserciones.push(db.from('lecturas').insert({ recibido, origen, tipo: 'humedad', valor: humedad }));
  }

  if (['ON', 'OFF', 'BLOQ'].includes(campos.riego)) {
    const esOff = campos.riego === 'OFF';
    inserciones.push(db.from('eventos_riego').insert({
      recibido,
      estado: campos.riego,
      duracion_s: esOff ? parseInt(campos.t, 10) || 0 : null,
      litros_estimados: esOff ? numero(campos.l) || 0 : null
    }));
  }

  (await Promise.all(inserciones)).forEach(comprobar);

  console.log(`[${recibido}] nodo ${origen} (saltos=${saltos}, RSSI=${rssi}): ${payload}`);
  res.status(201).json({ ok: true });
}));

// ---------- Consulta (web) ----------

// Estado actual: último nivel, última humedad, estado del riego y totales
app.get('/api/estado', ruta(async (req, res) => {
  const ultima = (tipo) =>
    db.from('lecturas').select('valor, recibido').eq('tipo', tipo)
      .order('recibido', { ascending: false }).limit(1).maybeSingle();

  const [nivel, humedad, riego, riegosOff] = await Promise.all([
    ultima('nivel'),
    ultima('humedad'),
    db.from('eventos_riego').select('estado, recibido')
      .order('recibido', { ascending: false }).limit(1).maybeSingle(),
    db.from('eventos_riego').select('litros_estimados').eq('estado', 'OFF')
  ]);
  [nivel, humedad, riego, riegosOff].forEach(comprobar);

  const litros = riegosOff.data.reduce((suma, r) => suma + (r.litros_estimados || 0), 0);

  res.json({
    nivel_cm: nivel.data ? nivel.data.valor : null,
    humedad: humedad.data ? humedad.data.valor : null,
    riego: riego.data && riego.data.estado === 'ON' ? 'ON' : 'OFF',
    bloqueado: !!(riego.data && riego.data.estado === 'BLOQ'),
    actualizado: {
      nivel: nivel.data ? nivel.data.recibido : null,
      humedad: humedad.data ? humedad.data.recibido : null,
      riego: riego.data ? riego.data.recibido : null
    },
    riegos_realizados: riegosOff.data.length,
    litros_totales_estimados: Math.round(litros * 10) / 10
  });
}));

// Serie temporal de un sensor para las gráficas: ?tipo=nivel|humedad&horas=24
app.get('/api/lecturas', ruta(async (req, res) => {
  const tipo = req.query.tipo;
  if (!['nivel', 'humedad'].includes(tipo)) {
    return res.status(400).json({ error: 'tipo debe ser nivel o humedad' });
  }
  const { desde, intervalo } = rango(req);
  const r = await db.rpc('lecturas_agregadas', { p_tipo: tipo, p_desde: desde, p_intervalo: intervalo });
  comprobar(r);
  res.json(r.data);
}));

// RSSI medio de cada nodo: ?horas=24
app.get('/api/rssi', ruta(async (req, res) => {
  const { desde, intervalo } = rango(req);
  const r = await db.rpc('rssi_agregado', { p_desde: desde, p_intervalo: intervalo });
  comprobar(r);
  res.json(r.data);
}));

// Riegos terminados (con duración y litros): ?horas=24
app.get('/api/riegos', ruta(async (req, res) => {
  const { desde } = rango(req);
  const r = await db.from('eventos_riego')
    .select('recibido, duracion_s, litros_estimados')
    .eq('estado', 'OFF').gte('recibido', desde)
    .order('recibido', { ascending: false }).limit(500);
  comprobar(r);
  res.json(r.data.reverse());
}));

// Últimos mensajes recibidos de la malla: ?limite=15
app.get('/api/mensajes', ruta(async (req, res) => {
  const limite = Math.min(parseInt(req.query.limite, 10) || 50, 500);
  const r = await db.from('mensajes')
    .select('recibido, origen, msg_id, via, saltos, rssi, snr, payload')
    .order('recibido', { ascending: false }).limit(limite);
  comprobar(r);
  res.json(r.data);
}));

app.listen(PORT, () => {
  console.log(`API de riego escuchando en http://localhost:${PORT}`);
});
