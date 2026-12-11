#include <SPI.h>
#include <LoRa.h>

#define LORA_SCK   5
#define LORA_MISO  19
#define LORA_MOSI  27
#define LORA_SS    18
#define LORA_RST   14
#define LORA_DIO0  26

#define FREQ       868.1E6      // Igual que los nodos MKR
const uint8_t MAGIC = 0xA5;     // Igual que los nodos MKR

// Misma cabecera de 7 bytes que usan los nodos
struct __attribute__((packed)) Cabecera {
  uint8_t  magic;
  uint8_t  origen;
  uint16_t id;
  uint8_t  ttl;
  uint8_t  saltos;
  uint8_t  ultimoSalto;
};

// El gateway oye el mensaje original y su reenvío: solo se cuenta una vez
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

void setup() {
  Serial.begin(115200);
  delay(1000);

  SPI.begin(LORA_SCK, LORA_MISO, LORA_MOSI, LORA_SS);
  LoRa.setPins(LORA_SS, LORA_RST, LORA_DIO0);

  if (!LoRa.begin(FREQ)) {
    Serial.println("Fallo al iniciar LoRa (revisar pines)");
    while (true) delay(1000);
  }
  LoRa.enableCrc();

  Serial.println("Gateway escuchando la malla en 868,1 MHz...");
}

void loop() {
  int tam = LoRa.parsePacket();
  if (!tam) return;

  if (tam < (int)sizeof(Cabecera)) {
    while (LoRa.available()) LoRa.read();
    return;
  }

  Cabecera cab;
  LoRa.readBytes((uint8_t *)&cab, sizeof(cab));

  char payload[49];
  uint8_t len = 0;
  while (LoRa.available() && len < 48) payload[len++] = (char)LoRa.read();
  while (LoRa.available()) LoRa.read();
  payload[len] = '\0';

  if (cab.magic != MAGIC) return;

  bool duplicado = yaVisto(cab.origen, cab.id);
  if (!duplicado) marcarVisto(cab.origen, cab.id);

  Serial.print(duplicado ? "(duplicado) " : "NUEVO  ");
  Serial.print("origen=");
  Serial.print(cab.origen);
  Serial.print("  id=");
  Serial.print(cab.id);
  Serial.print("  via=");
  Serial.print(cab.ultimoSalto);
  Serial.print("  saltos=");
  Serial.print(cab.saltos);
  Serial.print("  RSSI=");
  Serial.print(LoRa.packetRssi());
  Serial.print("  SNR=");
  Serial.print(LoRa.packetSnr(), 1);
  Serial.print("  ");
  Serial.println(payload);
}