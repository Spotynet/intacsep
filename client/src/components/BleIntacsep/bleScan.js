import {advertisementMacCandidates} from "./bleMac.js";

/** Parse Apple iBeacon from BLE manufacturer data (company 0x004C). */
export const parseIBeacon = (manufacturerData) => {
  if (!manufacturerData) return null;
  try {
    const apple = manufacturerData.get(0x004c);
    if (!apple || apple.byteLength < 23) return null;
    const view = new DataView(apple.buffer, apple.byteOffset, apple.byteLength);
    if (view.getUint8(0) !== 0x02 || view.getUint8(1) !== 0x15) return null;

    const uuidBytes = [];
    for (let i = 2; i < 18; i++) {
      uuidBytes.push(view.getUint8(i).toString(16).padStart(2, "0"));
    }
    const uuid = [
      uuidBytes.slice(0, 4).join(""),
      uuidBytes.slice(4, 6).join(""),
      uuidBytes.slice(6, 8).join(""),
      uuidBytes.slice(8, 10).join(""),
      uuidBytes.slice(10, 16).join(""),
    ].join("-");

    return {
      uuid: uuid.toUpperCase(),
      major: view.getUint16(18),
      minor: view.getUint16(20),
      txPower: view.getInt8(22),
    };
  } catch {
    return null;
  }
};

export const formatBleId = ({deviceId, ibeacon, name}) => {
  if (ibeacon?.uuid != null && ibeacon?.major != null && ibeacon?.minor != null) {
    return `${ibeacon.uuid}:${ibeacon.major}:${ibeacon.minor}`;
  }
  if (deviceId) return String(deviceId);
  if (name) return `name:${name}`;
  return null;
};

/** All IDs that can identify the same physical tag across requestDevice vs LE ads. */
export const buildBleCandidateIds = ({deviceId, ibeacon, name, bleId} = {}) => {
  const ids = [];
  const preferred = bleId || formatBleId({deviceId, ibeacon, name});
  if (preferred) ids.push(String(preferred));
  if (deviceId) ids.push(String(deviceId));
  if (ibeacon?.uuid != null && ibeacon?.major != null && ibeacon?.minor != null) {
    ids.push(`${ibeacon.uuid}:${ibeacon.major}:${ibeacon.minor}`);
  }
  if (name) ids.push(`name:${name}`);
  ids.push(...advertisementMacCandidates({deviceId, ibeacon, name}));
  return [...new Set(ids.filter(Boolean))];
};

/**
 * Resolve a linked registry bleId from an advertisement/detection payload.
 * Handles the common footgun: link via requestDevice opaque id, follow via iBeacon id.
 */
export const resolveLinkedBleId = (device, linkedIds) => {
  if (!device || !linkedIds) return null;
  const has =
    typeof linkedIds.has === "function"
      ? (id) => linkedIds.has(id)
      : (id) => Array.isArray(linkedIds) && linkedIds.includes(id);

  for (const id of buildBleCandidateIds(device)) {
    if (has(id)) return id;
  }
  return null;
};

const LE_SCAN_FLAG = "chrome://flags/#enable-experimental-web-platform-features";

/**
 * Chrome Android ships requestDevice (system picker) but keeps requestLEScan
 * behind an experimental flag, and hides navigator.bluetooth on http://.
 */
export const getBluetoothSupport = () => {
  const secure = typeof window === "undefined" || window.isSecureContext !== false;
  const hasApi = typeof navigator !== "undefined" && !!navigator.bluetooth;
  const canRequestDevice = hasApi && typeof navigator.bluetooth.requestDevice === "function";
  const canLeScan = hasApi && typeof navigator.bluetooth.requestLEScan === "function";
  let reason = "";
  if (!secure) {
    reason = "Bluetooth y cámara requieren HTTPS. Abre Intacsep con https://.";
  } else if (!hasApi) {
    reason = "Este navegador no tiene Web Bluetooth. Usa Chrome en Android, o registra con QR o MAC.";
  } else if (!canLeScan) {
    reason = `Chrome no tiene activado el escaneo continuo. Usa «Elegir dispositivo», o activa ${LE_SCAN_FLAG} y reinicia Chrome.`;
  }
  return {secure, hasApi, canRequestDevice, canLeScan, reason};
};

export const watchPhoneGps = (onFix, onError) => {
  if (!navigator.geolocation) {
    onError?.("Geolocalización no disponible en este navegador.");
    return () => {};
  }
  const watchId = navigator.geolocation.watchPosition(
    (pos) => {
      onFix?.({
        lat: pos.coords.latitude,
        lng: pos.coords.longitude,
        accuracy: pos.coords.accuracy,
        seenAt: new Date(pos.timestamp).toISOString(),
      });
    },
    (err) => onError?.(err?.message || "No se pudo obtener GPS."),
    {enableHighAccuracy: true, timeout: 15000, maximumAge: 2000},
  );
  return () => {
    try {
      navigator.geolocation.clearWatch(watchId);
    } catch {
      /* ignore */
    }
  };
};

export const getPhoneGps = () =>
  new Promise((resolve) => {
    if (!navigator.geolocation) {
      resolve({error: "Geolocalización no disponible en este navegador."});
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        resolve({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          seenAt: new Date(pos.timestamp).toISOString(),
        });
      },
      (err) => resolve({error: err.message || "No se pudo obtener GPS."}),
      {enableHighAccuracy: true, timeout: 12000, maximumAge: 5000},
    );
  });

const waitForDeviceAdvertisement = async (device, waitMs = 2500) => {
  if (!device || typeof device.watchAdvertisements !== "function") {
    return {ibeacon: null, rssi: null};
  }

  return new Promise((resolve) => {
    let ibeacon = null;
    let rssi = null;
    let settled = false;

    const finish = () => {
      if (settled) return;
      settled = true;
      try {
        device.removeEventListener("advertisementreceived", onAd);
      } catch {
        /* ignore */
      }
      resolve({ibeacon, rssi});
    };

    const timer = setTimeout(finish, waitMs);
    const onAd = (event) => {
      if (typeof event.rssi === "number") rssi = event.rssi;
      const parsed = parseIBeacon(event.manufacturerData);
      if (parsed) {
        ibeacon = parsed;
        clearTimeout(timer);
        finish();
      }
    };

    device.addEventListener("advertisementreceived", onAd);
    device.watchAdvertisements().catch(() => {
      clearTimeout(timer);
      finish();
    });
  });
};

/**
 * Open Chrome's Bluetooth picker. With `namePrefixes` (derived from a printed
 * MAC) the picker lists only the matching tag instead of every device.
 */
export const pickBluetoothDevice = async ({namePrefixes = []} = {}) => {
  if (!navigator.bluetooth?.requestDevice) {
    throw new Error(getBluetoothSupport().reason || "Web Bluetooth no disponible.");
  }
  const optionalServices = ["battery_service", "generic_access"];
  const device = await navigator.bluetooth.requestDevice(
    namePrefixes.length
      ? {filters: namePrefixes.map((namePrefix) => ({namePrefix})), optionalServices}
      : {acceptAllDevices: true, optionalServices},
  );

  // Prefer stable iBeacon uuid:major:minor when the browser exposes ads after pick.
  const {ibeacon, rssi} = await waitForDeviceAdvertisement(device);
  const deviceId = device.id ? String(device.id) : null;
  const bleId = formatBleId({
    deviceId,
    ibeacon,
    name: device.name,
  });

  return {
    bleId,
    deviceId,
    name: device.name || "Sin nombre",
    rssi,
    source: "requestDevice",
    ibeacon,
    candidateIds: buildBleCandidateIds({deviceId, ibeacon, name: device.name, bleId}),
    seenAt: new Date().toISOString(),
  };
};

/**
 * Start continuous LE advertisement scan when the browser supports it
 * (mainly Chrome on Android). Returns a stop() function.
 */
export const startLeScan = async (onAdvertisement) => {
  if (!navigator.bluetooth || typeof navigator.bluetooth.requestLEScan !== "function") {
    throw new Error(getBluetoothSupport().reason);
  }

  const scan = await navigator.bluetooth.requestLEScan({
    acceptAllAdvertisements: true,
    keepRepeatedDevices: true,
  });

  const handler = (event) => {
    const ibeacon = parseIBeacon(event.manufacturerData);
    const deviceId = event.device?.id ? String(event.device.id) : null;
    const name = event.device?.name || event.name || null;
    const bleId = formatBleId({deviceId, ibeacon, name});
    if (!bleId) return;

    onAdvertisement({
      bleId,
      deviceId,
      name: name || ibeacon?.uuid || "BLE device",
      rssi: typeof event.rssi === "number" ? event.rssi : null,
      source: "leScan",
      ibeacon,
      candidateIds: buildBleCandidateIds({deviceId, ibeacon, name, bleId}),
      seenAt: new Date().toISOString(),
    });
  };

  navigator.bluetooth.addEventListener("advertisementreceived", handler);

  return () => {
    try {
      scan.stop();
    } catch {
      /* ignore */
    }
    navigator.bluetooth.removeEventListener("advertisementreceived", handler);
  };
};
