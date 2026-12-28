/**
 * Pluggable Web Bluetooth GATT programmers for BLE advertising interval.
 *
 * HoneyComm H8 is known to support interval config via HC Connect / SDK, but
 * public GATT UUIDs are not documented. Adapters try known maps when available;
 * otherwise ProbeAdapter returns diagnostics and the UI falls back to manual.
 */

/** Eddystone Configuration Service (when firmware exposes it). */
const EDDYSTONE_CONFIG_SERVICE = "a3c87500-8ed3-4bdf-8a39-a01bebede295";
const EDDYSTONE_ADV_INTERVAL_CHAR = "a3c87503-8ed3-4bdf-8a39-a01bebede295";

/**
 * Optional HoneyComm H8 map — fill when vendor provides UUIDs.
 * Leave serviceUuid null to skip this adapter.
 */
const HONEYCOMM_H8 = {
  serviceUuid: null,
  intervalCharacteristicUuid: null,
  /** "uint16_ms_be" | "uint16_ms_le" | "uint8_sec" */
  encoding: "uint16_ms_be",
};

const encodeInterval = (seconds, encoding) => {
  const sec = Math.max(1, Math.min(60, Math.round(Number(seconds) || 1)));
  if (encoding === "uint8_sec") {
    return new Uint8Array([sec]);
  }
  const ms = sec * 1000;
  const buf = new ArrayBuffer(2);
  const view = new DataView(buf);
  view.setUint16(0, ms, encoding === "uint16_ms_le");
  return new Uint8Array(buf);
};

const listServicesProbe = async (server) => {
  const services = await server.getPrimaryServices();
  const found = [];
  for (const service of services) {
    let chars = [];
    try {
      const list = await service.getCharacteristics();
      chars = list.map((c) => ({
        uuid: c.uuid,
        properties: {
          read: !!c.properties?.read,
          write: !!c.properties?.write,
          writeWithoutResponse: !!c.properties?.writeWithoutResponse,
        },
      }));
    } catch {
      chars = [];
    }
    found.push({uuid: service.uuid, characteristics: chars});
  }
  return found;
};

const tryWriteInterval = async (server, {serviceUuid, characteristicUuid, encoding}, intervalSeg) => {
  if (!serviceUuid || !characteristicUuid) {
    return {ok: false, error: "Adapter UUID not configured"};
  }
  const service = await server.getPrimaryService(serviceUuid);
  const characteristic = await service.getCharacteristic(characteristicUuid);
  const canWrite =
    !!characteristic.properties?.write || !!characteristic.properties?.writeWithoutResponse;
  if (!canWrite) {
    return {ok: false, error: "Characteristic is not writable"};
  }
  const value = encodeInterval(intervalSeg, encoding);
  if (characteristic.properties?.writeWithoutResponse && !characteristic.properties?.write) {
    await characteristic.writeValueWithoutResponse(value);
  } else {
    await characteristic.writeValue(value);
  }
  return {ok: true, intervalSeg: Math.round(Number(intervalSeg))};
};

const HoneyCommH8Adapter = {
  name: "honeycomm_h8",
  async tryProgram(server, intervalSeg) {
    if (!HONEYCOMM_H8.serviceUuid || !HONEYCOMM_H8.intervalCharacteristicUuid) {
      return {
        ok: false,
        skipped: true,
        error: "HoneyComm H8 GATT map not configured (use HC Connect until vendor UUIDs are available)",
      };
    }
    try {
      const result = await tryWriteInterval(
        server,
        {
          serviceUuid: HONEYCOMM_H8.serviceUuid,
          characteristicUuid: HONEYCOMM_H8.intervalCharacteristicUuid,
          encoding: HONEYCOMM_H8.encoding,
        },
        intervalSeg,
      );
      return {...result, method: "honeycomm_h8"};
    } catch (err) {
      return {ok: false, method: "honeycomm_h8", error: err?.message || String(err)};
    }
  },
};

const EddystoneConfigAdapter = {
  name: "eddystone_config",
  async tryProgram(server, intervalSeg) {
    try {
      const result = await tryWriteInterval(
        server,
        {
          serviceUuid: EDDYSTONE_CONFIG_SERVICE,
          characteristicUuid: EDDYSTONE_ADV_INTERVAL_CHAR,
          encoding: "uint16_ms_be",
        },
        intervalSeg,
      );
      return {...result, method: "eddystone_config"};
    } catch (err) {
      return {
        ok: false,
        skipped: /not found|no services matching|BluetoothGATT/i.test(err?.message || ""),
        method: "eddystone_config",
        error: err?.message || String(err),
      };
    }
  },
};

const ProbeAdapter = {
  name: "probe",
  async tryProgram(server) {
    try {
      const servicesFound = await listServicesProbe(server);
      return {
        ok: false,
        method: "probe",
        servicesFound,
        error:
          "No writable advertising-interval characteristic matched. Configure with HC Connect and mark as programmed manually.",
      };
    } catch (err) {
      return {ok: false, method: "probe", error: err?.message || String(err)};
    }
  },
};

const ADAPTERS = [HoneyCommH8Adapter, EddystoneConfigAdapter, ProbeAdapter];

export const canAttemptBleProgram = () => {
  const bt = typeof navigator !== "undefined" ? navigator.bluetooth : null;
  return !!(bt && typeof bt.requestDevice === "function");
};

/**
 * Request a device, connect GATT, try adapters in order.
 * Must be called from a user gesture (click).
 *
 * @param {number} intervalSeg 1–60
 * @returns {Promise<{ok:boolean, method?:string, intervalSeg?:number, servicesFound?:any[], error?:string}>}
 */
export const programBleTxInterval = async (intervalSeg) => {
  const sec = Math.max(1, Math.min(60, Math.round(Number(intervalSeg) || 0)));
  if (!Number.isFinite(sec) || sec < 1) {
    return {ok: false, error: "Intervalo inválido (1–60 s)"};
  }
  if (!canAttemptBleProgram()) {
    return {
      ok: false,
      error: "Web Bluetooth no disponible (usa Chrome Android + HTTPS).",
    };
  }

  let device;
  try {
    device = await navigator.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: [
        EDDYSTONE_CONFIG_SERVICE,
        ...(HONEYCOMM_H8.serviceUuid ? [HONEYCOMM_H8.serviceUuid] : []),
        "battery_service",
        "generic_access",
        "device_information",
      ],
    });
  } catch (err) {
    if (err?.name === "NotFoundError") {
      return {ok: false, error: "Selección de dispositivo cancelada."};
    }
    return {ok: false, error: err?.message || "No se pudo elegir el dispositivo."};
  }

  if (!device?.gatt) {
    return {ok: false, error: "El dispositivo no expone GATT."};
  }

  let server;
  try {
    server = await device.gatt.connect();
  } catch (err) {
    return {
      ok: false,
      error: err?.message || "No se pudo conectar al GATT del tag.",
    };
  }

  try {
    let lastFail = {ok: false, error: "Ningún adaptador disponible"};
    let probeResult = null;

    for (const adapter of ADAPTERS) {
      const result = await adapter.tryProgram(server, sec);
      if (result?.ok) {
        return {
          ok: true,
          method: result.method || adapter.name,
          intervalSeg: result.intervalSeg ?? sec,
          deviceName: device.name || null,
          deviceId: device.id || null,
        };
      }
      if (adapter.name === "probe") {
        probeResult = result;
      } else if (!result?.skipped) {
        lastFail = result;
      }
    }

    return {
      ok: false,
      method: probeResult?.method || lastFail.method,
      servicesFound: probeResult?.servicesFound || [],
      error:
        probeResult?.error ||
        lastFail.error ||
        "No se pudo programar el intervalo por GATT. Usa HC Connect.",
    };
  } finally {
    try {
      if (device.gatt.connected) device.gatt.disconnect();
    } catch {
      /* ignore */
    }
  }
};
