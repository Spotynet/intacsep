import BleScannerDevice from "../models/BleScannerDevice.js";

export const BLE_SCANNER_DEVICE_ACTIVE_MS = 3 * 60 * 1000;

export const normalizeScannerDeviceId = (value) => {
  const text = String(value || "").trim();
  if (!text) return "sin-device-id";
  return text.slice(0, 80);
};

export const recordBleScannerDevice = async ({
  scanner,
  deviceId,
  lastReport,
  lat = null,
  lng = null,
  accuracy = null,
  ip = null,
  savedCount = 0,
}) => {
  const id = normalizeScannerDeviceId(deviceId);
  const $set = {
    scanner: scanner?._id || null,
    lastSeenAt: new Date(),
    lastReport: lastReport || null,
  };
  if (lat != null) $set.lastLat = lat;
  if (lng != null) $set.lastLng = lng;
  if (accuracy != null) $set.lastAccuracy = accuracy;
  if (ip) $set.lastIp = ip;

  return BleScannerDevice.findOneAndUpdate(
    { deviceId: id },
    {
      $set,
      $setOnInsert: { deviceId: id },
      $inc: {
        totalReports: 1,
        totalSightings: Number(savedCount) || 0,
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
};

export const isBleScannerDeviceActive = (lastSeenAt, now = Date.now()) => {
  if (!lastSeenAt) return false;
  const ts = new Date(lastSeenAt).getTime();
  return Number.isFinite(ts) && now - ts <= BLE_SCANNER_DEVICE_ACTIVE_MS;
};
