# BLE tags — ubicación y mensajería (ops / ventas)

Documento corto para alinear anuncios y demos con lo que Intacsep hace hoy.
Complementa el [Manual de operadores](Manual_Tags_BLE_Operadores.pdf).

## Qué sí hace el tag

- Emite anuncios Bluetooth (p. ej. iBeacon HoneyComm H8) mientras tiene batería.
- Puede configurarse el intervalo de transmisión (HC Connect / inventario en BLE Intacsep).

## Qué no hace el tag

- **No tiene GPS propio.** La ubicación que guarda Intacsep es la del teléfono que lo oye.
- **No sube ubicación a Intacsep** por sí solo (sin celular, sin Wi‑Fi, sin app nativa en el tag).
- **En la ruta Chrome Android**, no sigue reportando con el teléfono bloqueado o Intacsep
  cerrado (límite de Web Bluetooth). En la **ruta del lector Android nativo** el teléfono
  sí reporta con pantalla bloqueada y Chrome cerrado (ver más abajo).

## Cómo Intacsep obtiene la ubicación (comportamiento actual)

Intacsep soporta **dos rutas** para transformar un anuncio BLE en una posición:

### Ruta A — Chrome Android (uso interactivo)

1. Operador en **Chrome Android** (HTTPS) con **sesión iniciada** en Intacsep.
2. Tag(s) **vinculados a alguna bitácora** (inventario sin vincular no se reporta).
3. `BlePresenceProvider` intenta detectar en **cualquier página** de la app (no solo la bitácora).
4. Si Chrome exige gesto, basta **un toque** (banner inferior o «Seguir ubicación» / «Activar»).
5. Con el teléfono **desbloqueado** y la pestaña de Intacsep abierta, el navegador escanea BLE, lee el **GPS del teléfono** y hace `POST /ble-sightings`.
6. Mientras el tag sigue cerca y la pestaña abierta, Intacsep guarda una posición nueva del teléfono cada 5 s y el mapa se actualiza con esa lectura.
7. «Detener» en el banner o en la bitácora opta por no reanudar automáticamente en esa sesión del navegador.

### Ruta B — Lector Android nativo (detección automática cada 60 s)

1. En **Tags BLE** se descarga el APK **Intacsep**.
2. El operador instala el APK, concede Bluetooth, ubicación y notificaciones, y pulsa **Iniciar**.
3. Cada ~60 s el teléfono escanea BLE, lee el GPS del Android y hace
   `POST /ble-scanner/:scannerKey` con el token compartido del APK.
4. Intacsep resuelve el anuncio contra el inventario (MAC o iBeacon UUID+Major+Minor) y
   guarda un `BleSighting` con `source: "android"`. El Android puede estar con **Chrome
   cerrado y la pantalla bloqueada**.
5. El mismo pipeline existente (mapa de bitácora, «Solicitar ubicación») recibe el sighting
   sin cambios de UI.

## Frases a evitar vs frases correctas

| Evitar | Mejor |
|--------|------|
| “Los tags reportan su ubicación solos / en segundo plano / con el teléfono bloqueado” | “Con la bitácora abierta en Chrome, Intacsep sigue la ubicación del teléfono al detectar el tag; el tag solo emite BLE” |
| “Hay que pulsar Seguir ubicación cada vez” | “Suele arrancar solo; Chrome a veces pide un toque. Detener cancela el auto en esa sesión” |
| “Funciona igual que un GPS de unidad Wialon” | “Wialon rastrea la unidad; el BLE es presencia cercana vía teléfono del operador” |

## Si el cliente pide tracking con teléfono bloqueado

### Opción recomendada: APK Intacsep

Un Android instala el lector nativo y cada ~60 s escanea tags HoneyComm, lee GPS y hace
`POST /ble-scanner/:scannerKey` con `Authorization: Bearer <token>`. El teléfono
puede estar bloqueado y Chrome cerrado. Todos los APK de este piloto usan el mismo
escáner compartido. No hay login en la app.

#### Alta en el Android del operador

1. En Intacsep → **Tags BLE** → **Descargar APK**.
2. Instala **Intacsep**.
3. Abre la app y pulsa **Iniciar**.
4. Concede permisos:
   - Ubicación → «Permitir siempre».
   - Dispositivos cercanos / Bluetooth.
   - Notificaciones.
5. A partir de ese momento se ejecuta cada ~60 s **sin abrir Chrome**. Intacsep
   guarda la ubicación del Android cada vez que detecta un tag registrado.

#### Comportamiento esperado

- Cada reporte genera, por tag reconocido, un `BleSighting` con
  `source: "android"` y las coordenadas del Android.
- Hay un **anti-rebote de 60 s por tag** en el servidor.
- Si el tag está vinculado a una bitácora el mapa de la bitácora y «Solicitar ubicación»
  se actualizan automáticamente.
- Tags **no registrados** se ignoran.
- El admin ve en **Lector Android** una tabla con cada teléfono que reportó,
  si la sesión está activa, el último log y los tags que ese Android guardó
  en la base.

#### Rotación / revocación

- Desactivar el lector compartido en BLE Intacsep **inhabilita el token al instante**
  (el servidor responde 401 a todos los APK).

### Otras opciones de producto

1. **Gateways / telemática** fijos o en el camión que oigan tags y envíen sightings
   (`source: "gateway"` sigue reservado para esta ruta).
2. **Trackers GPS** en lugar de (o además de) beacons BLE puros.
