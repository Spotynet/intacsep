/**
 * HoneyComm H1 tags print a MAC and encode the same value in a QR.
 * Chrome Android Web Bluetooth never exposes that MAC, so Intacsep
 * maps the printed/QR value onto advertisement hints (name / iBeacon).
 */

const HEX12 = /^[0-9A-F]{12}$/;

export const HONEYCOMM_DEFAULT_UUID = "FDA50693-A4E2-4FB1-AFCF-C6EB07647825";

export const parseMacAddress = (value) => {
  if (value == null) return null;
  if (typeof value === "object" && value.hex && HEX12.test(String(value.hex).toUpperCase())) {
    return macFromHex(String(value.hex).toUpperCase());
  }
  const raw = String(value).trim();
  if (!raw) return null;

  const labeled = raw.match(
    /(?:MAC(?:\s*ADDRESS)?|ADDR(?:ESS)?)\s*[:=]?\s*([0-9A-Fa-f:.\-\s]{12,})/i,
  );
  const candidate = (labeled ? labeled[1] : raw).trim();
  // UUID / iBeacon IDs contain hex but are not printed MACs.
  if (/[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-/.test(candidate)) return null;
  if (candidate.replace(/[0-9A-Fa-f:.\-\s]/g, "")) return null;
  const hex = candidate.toUpperCase().replace(/[^0-9A-F]/g, "");
  if (!HEX12.test(hex)) return null;
  return macFromHex(hex);
};

const macFromHex = (hex) => ({
  hex,
  colon: hex.match(/.{2}/g).join(":"),
  last6: hex.slice(-6),
  last8: hex.slice(-8),
});

export const formatMacAddress = (value) => parseMacAddress(value)?.colon || null;

export const findTagByMac = (tags, macInput) => {
  const mac = formatMacAddress(macInput);
  if (!mac) return null;
  return (Array.isArray(tags) ? tags : []).find((tag) => formatMacAddress(tag?.mac) === mac) || null;
};

export const macId = (value) => {
  const mac = parseMacAddress(value);
  return mac ? `mac:${mac.hex}` : null;
};

/**
 * Stable tag id when no Web Bluetooth advertisement could be linked
 * (QR / typed MAC, browsers without Web Bluetooth). Presence matching
 * still finds the tag later through its MAC (name hints, Major/Minor).
 */
export const macTagId = macId;

export const isMacTagId = (value) => /^mac:[0-9A-F]{12}$/i.test(String(value || "").trim());

export const macSuffixId = (value) => {
  const mac = parseMacAddress(value);
  return mac ? `mac6:${mac.last6}` : null;
};

/** HoneyComm default on several models: Major=AABB, Minor=CCDD from MAC AA:BB:CC:DD. */
export const macDerivedMajorMinor = (value) => {
  const mac = parseMacAddress(value);
  if (!mac) return null;
  return {
    major: parseInt(mac.hex.slice(4, 8), 16),
    minor: parseInt(mac.hex.slice(8, 12), 16),
  };
};

export const honeyCommNameHints = (value) => {
  const mac = parseMacAddress(value);
  if (!mac) return [];
  return [`KTBB${mac.last6}`, `K${mac.last6}`, mac.last6, mac.colon, mac.hex];
};

const compactHex = (value) => String(value || "").toUpperCase().replace(/[^0-9A-F]/g, "");

export const looksLikeHoneyCommName = (name) => {
  const text = String(name || "").trim().toUpperCase();
  if (!text) return false;
  return (
    /^KTBB[0-9A-F]{6}$/.test(text) ||
    /^K[0-9A-F]{6}$/.test(text) ||
    /^H1([-_ ].*)?$/.test(text) ||
    text.includes("HONEYCOMM") ||
    text.includes("HONEY COMM")
  );
};

export const advertisementMacCandidates = (device = {}) => {
  const ids = [];
  const fromDeviceId = parseMacAddress(device.deviceId);
  if (fromDeviceId) ids.push(`mac:${fromDeviceId.hex}`, `mac6:${fromDeviceId.last6}`);

  const name = String(device.name || "");
  const fromName = parseMacAddress(name);
  if (fromName) ids.push(`mac:${fromName.hex}`, `mac6:${fromName.last6}`);

  const compact = compactHex(name);
  if (compact.length >= 12) {
    const embedded = parseMacAddress(compact.slice(-12));
    if (embedded) ids.push(`mac:${embedded.hex}`, `mac6:${embedded.last6}`);
  }

  const honey = name.toUpperCase().match(/(?:KTBB|K)([0-9A-F]{6})\b/);
  if (honey) ids.push(`mac6:${honey[1].toUpperCase()}`);

  return [...new Set(ids)];
};

export const advertisementMatchesMac = (device, macInput) => {
  const mac = parseMacAddress(macInput);
  if (!mac || !device) return false;

  const deviceMac = parseMacAddress(device.deviceId) || parseMacAddress(device.name);
  if (deviceMac?.hex === mac.hex) return true;

  const compactName = compactHex(device.name);
  if (compactName.includes(mac.hex)) return true;

  if (looksLikeHoneyCommName(device.name) && compactName.includes(mac.last6)) {
    return true;
  }

  const derived = macDerivedMajorMinor(mac);
  if (
    derived &&
    device.ibeacon &&
    Number(device.ibeacon.major) === derived.major &&
    Number(device.ibeacon.minor) === derived.minor
  ) {
    return true;
  }

  return false;
};

export const isLikelyIntacsepBeacon = (device) => {
  if (!device) return false;
  if (device.ibeacon?.uuid) return true;
  if (looksLikeHoneyCommName(device.name)) return true;
  if (parseMacAddress(device.deviceId) || parseMacAddress(device.name)) return true;
  return false;
};

export const findAdvertisementForMac = (devices, macInput) => {
  const list = Array.isArray(devices) ? devices : Object.values(devices || {});
  const matches = list.filter((d) => advertisementMatchesMac(d, macInput));
  if (!matches.length) return null;
  return matches.sort((a, b) => (b.rssi ?? -999) - (a.rssi ?? -999))[0];
};

export const suggestClosestBeacon = (devices, {minRssi = -65, minLeadDb = 8} = {}) => {
  const beacons = (Array.isArray(devices) ? devices : Object.values(devices || {}))
    .filter((d) => d?.ibeacon?.uuid)
    .sort((a, b) => (b.rssi ?? -999) - (a.rssi ?? -999));
  if (!beacons.length) return null;
  const best = beacons[0];
  if (best.rssi == null || best.rssi < minRssi) return null;
  const second = beacons[1];
  if (second && (best.rssi - (second.rssi ?? -999)) < minLeadDb) return null;
  return best;
};
