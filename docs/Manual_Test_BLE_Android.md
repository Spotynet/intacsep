# Manual de prueba — lector Android BLE

Verifica que un tag HoneyComm registrado se detecta con el APK **Intacsep**,
sin Chrome, y que la ubicación del teléfono se guarda en Intacsep.

## Qué necesitas

- Tag HoneyComm encendido, por ejemplo `F0:12:04:B0:B1:59`
- Android con Bluetooth y GPS
- APK desde **Tags BLE → Descargar APK**
- Usuario Intacsep con permiso BLE Intacsep

## Pasos

1. En Intacsep abre **Monitoreo → Tags BLE** y confirma que el tag está en inventario.
2. Descarga `intacsep-ble-reader.apk`. No lo descomprimas: es el instalador. Ábrelo en el Android y, si lo pide, permite instalar apps de origen desconocido.
3. Abre **Intacsep**, pulsa **Iniciar** y concede Bluetooth, ubicación todo el tiempo y notificaciones.
4. Deja el tag a menos de 3 m y **bloquea la pantalla**.
5. Espera un minuto.
6. En Intacsep, **Tags BLE → Lector Android**. En la tabla de sesiones debe
   aparecer el `deviceId` del teléfono, **Activo**, el último log y los tags
   que ese Android guardó. **Ver último** muestra el detalle del reporte.
7. **Última vista** del tag debe actualizarse. En la bitácora, pestaña **Tags**, deben verse coordenadas recientes.

## Si no guarda

- HTTP 401: el lector compartido está inactivo o el APK no tiene el token del servidor.
- Reportes suben y tags guardados siguen en 0: el teléfono llegó, pero no oyó una MAC registrada.
- **Detener** en la app corta el envío.
