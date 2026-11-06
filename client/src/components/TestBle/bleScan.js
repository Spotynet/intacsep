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

export const getBluetoothSupport = () => {
  const hasApi = typeof navigator !== "undefined" && !!navigator.bluetooth;
  return {
    hasApi,
    canRequestDevice: hasApi && typeof navigator.bluetooth.requestDevice === "function",
    canLeScan: hasApi && typeof navigator.bluetooth.requestLEScan === "function",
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

export const pickBluetoothDevice = async () => {
  const device = await navigator.bluetooth.requestDevice({
    acceptAllDevices: true,
    optionalServices: ["battery_service", "generic_access"],
  });
  return {
    bleId: String(device.id),
    name: device.name || "Sin nombre",
    rssi: null,
    source: "requestDevice",
    ibeacon: null,
    seenAt: new Date().toISOString(),
  };
};

/**
 * Start continuous LE advertisement scan when the browser supports it
 * (mainly Chrome on Android). Returns a stop() function.
 */
export const startLeScan = async (onAdvertisement) => {
  if (typeof navigator.bluetooth.requestLEScan !== "function") {
    throw new Error("requestLEScan no está disponible en este navegador.");
  }

  const scan = await navigator.bluetooth.requestLEScan({
    acceptAllAdvertisements: true,
    keepRepeatedDevices: true,
  });

  const handler = (event) => {
    const ibeacon = parseIBeacon(event.manufacturerData);
    const bleId = formatBleId({
      deviceId: event.device?.id,
      ibeacon,
      name: event.device?.name || event.name,
    });
    if (!bleId) return;

    onAdvertisement({
      bleId,
      name: event.device?.name || event.name || ibeacon?.uuid || "BLE device",
      rssi: typeof event.rssi === "number" ? event.rssi : null,
      source: "leScan",
      ibeacon,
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

const MOCK_TAGS = [
  {
    bleId: "E2C56DB5-DFFB-48D2-B060-D0F5A71096E0:1:101",
    name: "H8 Mock · Tarima A",
    rssi: -58,
    ibeacon: {
      uuid: "E2C56DB5-DFFB-48D2-B060-D0F5A71096E0",
      major: 1,
      minor: 101,
      txPower: -59,
    },
  },
  {
    bleId: "E2C56DB5-DFFB-48D2-B060-D0F5A71096E0:1:102",
    name: "H8 Mock · Tarima B",
    rssi: -72,
    ibeacon: {
      uuid: "E2C56DB5-DFFB-48D2-B060-D0F5A71096E0",
      major: 1,
      minor: 102,
      txPower: -59,
    },
  },
  {
    bleId: "aa:bb:cc:dd:ee:01",
    name: "H8 Mock · Remolque",
    rssi: -65,
    ibeacon: null,
  },
];

/** Simulated nearby tags with mild RSSI jitter — for desktop / no-BLE testing. */
export const createMockScanTick = () =>
  MOCK_TAGS.map((tag) => {
    const jitter = Math.round((Math.random() - 0.5) * 8);
    return {
      ...tag,
      rssi: tag.rssi + jitter,
      source: "mock",
      seenAt: new Date().toISOString(),
    };
  });
