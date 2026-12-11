// Simula al gateway: manda unos mensajes de prueba a la API y muestra el estado resultante.
// Uso: con la API arrancada en otra terminal ("npm run dev"), ejecutar "npm run prueba"

const URL = process.env.URL || 'http://localhost:3000';
const API_KEY = process.env.API_KEY;

if (!API_KEY) {
  console.error('Falta API_KEY (ponla en el archivo .env)');
  process.exit(1);
}

const mensajes = [
  { origen: 1, id: 1, via: 1, saltos: 1, rssi: -90, snr: 9.5, payload: 'nivel=72.5' },
  { origen: 2, id: 1, via: 2, saltos: 1, rssi: -95, snr: 9.0, payload: 'hum=28.4' },
  { origen: 2, id: 2, via: 2, saltos: 1, rssi: -95, snr: 9.0, payload: 'riego=ON' },
  { origen: 2, id: 3, via: 2, saltos: 1, rssi: -95, snr: 9.0, payload: 'hum=59.1' },
  { origen: 2, id: 4, via: 2, saltos: 1, rssi: -95, snr: 9.0, payload: 'riego=OFF t=16s l=2.7' },
  { origen: 1, id: 2, via: 1, saltos: 1, rssi: -90, snr: 9.5, payload: 'nivel=69.8' }
];

(async () => {
  for (const m of mensajes) {
    const r = await fetch(`${URL}/api/mensajes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-API-Key': API_KEY },
      body: JSON.stringify(m)
    });
    console.log(r.status, m.payload);
  }

  const estado = await (await fetch(`${URL}/api/estado`)).json();
  console.log('\nEstado actual:');
  console.log(estado);
})().catch((err) => console.error('Error:', err.message));
