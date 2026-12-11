#include <SPI.h>
#include <LoRa.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>

// ===== Configuración =====
const char *WIFI_SSID = "LabTel-3";
const char *WIFI_PASS = "Campus03";
const char *API_URL   = "https://ulpgc-43743.onrender.com/api/mensajes";
const char *API_KEY   = "XXX";

// ===== Radio (mismos parámetros que los nodos MKR) =====
#define LORA_SCK   5
#define LORA_MISO  19
#define LORA_MOSI  27
#define LORA_SS    18
#define LORA_RST   14
#define LORA_DIO0  26
#define FREQ       868.1E6
const uint8_t MAGIC = 0xA5;

// Misma cabecera de 7 bytes que usan los nodos
struct __attribute__((packed)) Cabecera {
  uint8_t  magic;
  uint8_t  origen;
  uint16_t id;
  uint8_t  ttl;
  uint8_t  saltos;
  uint8_t  ultimoSalto;
};

// Mensaje que pasa de la radio a la tarea de envío
struct Mensaje {
  uint8_t  origen;
  uint16_t id;
  uint8_t  via;
  uint8_t  saltos;
  int16_t  rssi;
  float    snr;
  char     payload[49];
};

QueueHandle_t cola;

// Caché de duplicados (el gateway oye el original y el reenvío)
const uint8_t TAM_CACHE = 20;
uint8_t  cacheOrigen[TAM_CACHE];
uint16_t cacheId[TAM_CACHE];
uint8_t  cachePos = 0;

bool yaVisto(uint8_t origen, uint16_t id) {
  for (uint8_t i = 0; i < TAM_CACHE; i++) {
    if (cacheOrigen[i] == origen && cacheId[i] == id) return true;
  }
  return false;
}

void marcarVisto(uint8_t origen, uint16_t id) {
  cacheOrigen[cachePos] = origen;
  cacheId[cachePos] = id;
  cachePos = (cachePos + 1) % TAM_CACHE;
}

// ---------- Envío a la API ----------

// Devuelve true si no hay que reintentar (enviado, o error que no se arregla reintentando)
bool enviarALaApi(WiFiClientSecure &cliente, const Mensaje &m) {
  char cuerpo[220];
  snprintf(cuerpo, sizeof(cuerpo),
           "{\"origen\":%u,\"id\":%u,\"via\":%u,\"saltos\":%u,\"rssi\":%d,\"snr\":%.1f,\"payload\":\"%s\"}",
           (unsigned)m.origen, (unsigned)m.id, (unsigned)m.via, (unsigned)m.saltos,
           (int)m.rssi, m.snr, m.payload);

  HTTPClient http;
  http.setTimeout(30000);  // Render tarda ~1 min en despertar si estaba dormido
  if (!http.begin(cliente, API_URL)) {
    Serial.println("  API: no se pudo abrir la conexion");
    return false;
  }
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-API-Key", API_KEY);

  int codigo = http.POST(String(cuerpo));
  http.end();

  if (codigo == 201 || codigo == 200) {
    Serial.print("  API OK  <- ");
    Serial.println(m.payload);
    return true;
  }
  if (codigo == 401) {
    Serial.println("  API: clave incorrecta (API_KEY no coincide con la de Render)");
    return true;
  }
  if (codigo == 400) {
    Serial.println("  API: mensaje rechazado (400)");
    return true;
  }
  Serial.print("  API: fallo, codigo ");
  Serial.println(codigo);
  return false;
}

void tareaEnvio(void *param) {
  WiFiClientSecure cliente;
  cliente.setInsecure();  // No se verifica el certificado del servidor (suficiente para la demo)

  Mensaje m;
  for (;;) {
    if (xQueueReceive(cola, &m, portMAX_DELAY) != pdTRUE) continue;

    bool hecho = false;
    for (int intento = 1; intento <= 5 && !hecho; intento++) {
      while (WiFi.status() != WL_CONNECTED) vTaskDelay(pdMS_TO_TICKS(1000));
      hecho = enviarALaApi(cliente, m);
      if (!hecho) vTaskDelay(pdMS_TO_TICKS(5000));
    }
    if (!hecho) {
      Serial.print("  API: descartado tras 5 intentos -> ");
      Serial.println(m.payload);
    }
  }
}

// ---------- Programa principal ----------

void setup() {
  Serial.begin(115200);
  delay(1000);

  cola = xQueueCreate(30, sizeof(Mensaje));

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  Serial.print("Conectando a la WiFi \"");
  Serial.print(WIFI_SSID);
  Serial.println("\"...");

  SPI.begin(LORA_SCK, LORA_MISO, LORA_MOSI, LORA_SS);
  LoRa.setPins(LORA_SS, LORA_RST, LORA_DIO0);
  if (!LoRa.begin(FREQ)) {
    Serial.println("Fallo al iniciar LoRa (revisar pines)");
    while (true) delay(1000);
  }
  LoRa.enableCrc();
  Serial.println("Gateway escuchando la malla en 868,1 MHz");

  xTaskCreatePinnedToCore(tareaEnvio, "envioApi", 16384, NULL, 1, NULL, 0);
}

void vigilarWifi() {
  static bool conectadoAntes = false;
  bool conectado = (WiFi.status() == WL_CONNECTED);
  if (conectado == conectadoAntes) return;
  conectadoAntes = conectado;
  if (conectado) {
    Serial.print("WiFi conectada, IP ");
    Serial.println(WiFi.localIP());
  } else {
    Serial.println("WiFi desconectada, reintentando...");
  }
}

void loop() {
  vigilarWifi();

  int tam = LoRa.parsePacket();
  if (!tam) return;

  if (tam < (int)sizeof(Cabecera)) {
    while (LoRa.available()) LoRa.read();
    return;
  }

  Cabecera cab;
  LoRa.readBytes((uint8_t *)&cab, sizeof(cab));

  // Solo caracteres imprimibles y sin comillas ni barras, para no romper el JSON
  Mensaje m;
  uint8_t len = 0;
  while (LoRa.available()) {
    char c = (char)LoRa.read();
    if (len < sizeof(m.payload) - 1 && c >= 32 && c <= 126 && c != '"' && c != '\\') m.payload[len++] = c;
  }
  m.payload[len] = '\0';

  if (cab.magic != MAGIC) return;

  m.origen = cab.origen;
  m.id     = cab.id;
  m.via    = cab.ultimoSalto;
  m.saltos = cab.saltos;
  m.rssi   = (int16_t)LoRa.packetRssi();
  m.snr    = LoRa.packetSnr();

  if (yaVisto(cab.origen, cab.id)) {
    Serial.print("(duplicado) origen=");
    Serial.print(m.origen);
    Serial.print(" id=");
    Serial.println(m.id);
    return;
  }
  marcarVisto(cab.origen, cab.id);

  Serial.print("NUEVO  origen=");
  Serial.print(m.origen);
  Serial.print("  id=");
  Serial.print(m.id);
  Serial.print("  saltos=");
  Serial.print(m.saltos);
  Serial.print("  RSSI=");
  Serial.print(m.rssi);
  Serial.print("  ");
  Serial.println(m.payload);

  if (xQueueSend(cola, &m, 0) != pdTRUE) {
    Serial.println("  Cola llena: mensaje descartado");
  }
}