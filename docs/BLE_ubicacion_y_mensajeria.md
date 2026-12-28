# BLE tags — ubicación y mensajería (ops / ventas)

Documento corto para alinear anuncios y demos con lo que Intacsep hace hoy.
Complementa el [Manual de operadores](Manual_Tags_BLE_Operadores.pdf).

## Qué sí hace el tag

- Emite anuncios Bluetooth (p. ej. iBeacon HoneyComm H8) mientras tiene batería.
- Puede configurarse el intervalo de transmisión (HC Connect / inventario en BLE Intacsep).

## Qué no hace el tag

- **No tiene GPS propio.**
- **No sube ubicación a Intacsep** por sí solo (sin celular, sin Wi‑Fi, sin app nativa en el tag).
- **No sigue reportando** con el teléfono bloqueado o Intacsep cerrado (límite de Web Bluetooth en Chrome).

## Cómo Intacsep obtiene la ubicación (comportamiento actual)

1. Operador en **Chrome Android** (HTTPS) con **sesión iniciada** en Intacsep.
2. Tag(s) **vinculados a alguna bitácora** (inventario sin vincular no se reporta).
3. `BlePresenceProvider` intenta detectar en **cualquier página** de la app (no solo la bitácora).
4. Si Chrome exige gesto, basta **un toque** (banner inferior o «Seguir ubicación» / «Activar»).
5. Con el teléfono **desbloqueado** y la pestaña de Intacsep abierta, el navegador escanea BLE, lee el **GPS del teléfono** y hace `POST /ble-sightings`.
6. Cadencia ≈ 30 s (o `txIntervalSeg` del tag si es mayor).
7. «Detener» en el banner o en la bitácora opta por no reanudar automáticamente en esa sesión del navegador.

## Frases a evitar vs frases correctas

| Evitar | Mejor |
|--------|------|
| “Los tags reportan su ubicación solos / en segundo plano / con el teléfono bloqueado” | “Con la bitácora abierta en Chrome, Intacsep sigue la ubicación del teléfono al detectar el tag; el tag solo emite BLE” |
| “Hay que pulsar Seguir ubicación cada vez” | “Suele arrancar solo; Chrome a veces pide un toque. Detener cancela el auto en esa sesión” |
| “Funciona igual que un GPS de unidad Wialon” | “Wialon rastrea la unidad; el BLE es presencia cercana vía teléfono del operador” |

## Si el cliente pide tracking con teléfono bloqueado

Hoy **no está implementado** en la web. Opciones de producto:

1. **App nativa Android** con escaneo BLE + ubicación en primer/segundo plano.
2. **Gateways / telemática** fijos o en el camión que oigan tags y envíen sightings (`source: "gateway"` ya está reservado en el API, sin cliente gateway).
3. **Trackers GPS** en lugar de (o además de) beacons BLE puros.
