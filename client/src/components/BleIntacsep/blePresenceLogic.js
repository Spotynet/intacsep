/**
 * Pure helpers for session-wide BLE presence (logged-in Intacsep).
 * Kept free of React / Web Bluetooth so Node can unit-test the rules.
 */

import {resolveLinkedBleId} from "./bleScan.js";
import {advertisementMatchesMac, formatMacAddress, macId, macSuffixId} from "./bleMac.js";

export const SESSION_OPT_OUT_KEY = "intacsep:bleSessionPresenceOptOut";
export const DEFAULT_POSICION_INTERVALO_SEG = 30;
export const MIN_THROTTLE_MS = 5000;

export const isSessionPresenceOptedOut = (storage = globalThis.sessionStorage) => {
  if (!storage) return false;
  try {
    return storage.getItem(SESSION_OPT_OUT_KEY) === "1";
  } catch {
    return false;
  }
};

export const setSessionPresenceOptOut = (optedOut, storage = globalThis.sessionStorage) => {
  if (!storage) return;
  try {
    if (optedOut) storage.setItem(SESSION_OPT_OUT_KEY, "1");
    else storage.removeItem(SESSION_OPT_OUT_KEY);
  } catch {
    /* ignore */
  }
};

/** Active tags linked to a bitácora (eligible for automatic location posts). */
export const selectTrackableTags = (tags = []) =>
  (Array.isArray(tags) ? tags : []).filter(
    (t) => t && t.active !== false && t.bleId && (t.bitacora || t.bitacoraId),
  );

/** Printed MAC stored on the tag, or the MAC encoded in a mac: registry id. */
export const macForTag = (tag) => formatMacAddress(tag?.mac) || formatMacAddress(tag?.bleId);

export const findRegisteredTag = (wanted, tags = []) => {
  const value = String(wanted || "").trim();
  if (!value) return null;
  const list = (Array.isArray(tags) ? tags : []).filter((tag) => tag && tag.active !== false && tag.bleId);
  const byId = list.find((tag) => String(tag.bleId) === value);
  if (byId) return byId;
  const mac = formatMacAddress(value);
  if (!mac) return null;
  return list.find((tag) => macForTag(tag) === mac) || null;
};

export const registeredTagIds = (tag) => {
  const ids = [];
  if (tag?.bleId) ids.push(String(tag.bleId));
  const mac = macForTag(tag);
  const fullMac = macId(mac);
  const suffix = macSuffixId(mac);
  if (fullMac) ids.push(fullMac);
  if (suffix) ids.push(suffix);
  for (const radioId of tag?.radioIds || []) {
    if (radioId) ids.push(String(radioId));
  }
  return ids;
};

/** Stable advertisement identities worth remembering for later LE matches. */
export const radioIdsFromDevice = (device) => {
  const ids = [];
  const ibeaconId =
    device?.ibeacon?.uuid != null && device.ibeacon.major != null && device.ibeacon.minor != null
      ? `${device.ibeacon.uuid}:${device.ibeacon.major}:${device.ibeacon.minor}`
      : null;
  if (ibeaconId) ids.push(ibeaconId);
  if (device?.bleId && !String(device.bleId).startsWith("name:")) ids.push(String(device.bleId));
  if (device?.deviceId) ids.push(String(device.deviceId));
  return [...new Set(ids.filter(Boolean))];
};

export const buildLinkedIdSet = (tags = []) =>
  new Set(selectTrackableTags(tags).flatMap((t) => registeredTagIds(t)));

export const matchDeviceToRegisteredTag = (device, tags = []) => {
  const active = (Array.isArray(tags) ? tags : []).filter(
    (t) => t && t.active !== false && t.bleId,
  );
  const linked = new Set(active.flatMap((t) => registeredTagIds(t)));
  const matchedId = resolveLinkedBleId(device, linked);
  if (matchedId) {
    const byRadio = active.find((t) => String(t.bleId) === String(matchedId));
    if (byRadio) return byRadio;
    const byMac = active.find(
      (t) => registeredTagIds(t).includes(matchedId) || advertisementMatchesMac(device, macForTag(t)),
    );
    if (byMac) return byMac;
  }
  // Same MAC hints first registration uses: full MAC, HoneyComm name suffix, or MAC-derived major/minor.
  return active.find((t) => advertisementMatchesMac(device, macForTag(t))) || null;
};

export const throttleMsForTag = (tag, appIntervalSeg = DEFAULT_POSICION_INTERVALO_SEG) => {
  const appSeg = Number(appIntervalSeg);
  const txSeg = Number(tag?.txIntervalSeg);
  const candidates = [];
  if (Number.isFinite(appSeg) && appSeg >= 5) candidates.push(Math.round(appSeg));
  if (Number.isFinite(txSeg) && txSeg >= 1) candidates.push(Math.round(txSeg));
  if (!candidates.length) return MIN_THROTTLE_MS;
  return Math.max(...candidates) * 1000;
};

export const shouldPostSighting = ({bleId, now, lastPostById, throttleMs}) => {
  if (!bleId) return false;
  const last = lastPostById?.[bleId] || 0;
  const wait = Number.isFinite(throttleMs) ? throttleMs : MIN_THROTTLE_MS;
  return now - last >= wait;
};

export const matchDeviceToTrackableTag = (device, tags = []) =>
  matchDeviceToRegisteredTag(device, selectTrackableTags(tags));

export const buildSightingPayload = ({device, tag, gps, createEvent = false}) => {
  if (!tag?.bleId) return null;
  const hasGps = typeof gps?.lat === "number" && typeof gps?.lng === "number";
  return {
    bleId: tag.bleId,
    rssi: typeof device?.rssi === "number" ? device.rssi : null,
    lat: hasGps ? gps.lat : null,
    lng: hasGps ? gps.lng : null,
    accuracy: typeof gps?.accuracy === "number" ? gps.accuracy : null,
    seenAt: device?.seenAt || new Date().toISOString(),
    source: device?.source || "leScan",
    label: tag.label || null,
    createEvent: !!createEvent,
  };
};

/**
 * Decide whether session presence should try to run.
 * Chrome may still require a user tap before requestLEScan succeeds.
 */
export const computePresenceIntent = ({
  loggedIn,
  optedOut,
  trackableCount,
  canLeScan,
  paused = false,
}) => {
  if (!loggedIn) {
    return {shouldRun: false, reason: "not_logged_in"};
  }
  if (optedOut) {
    return {shouldRun: false, reason: "opted_out"};
  }
  if (!canLeScan) {
    return {shouldRun: false, reason: "no_le_scan"};
  }
  if (!trackableCount) {
    return {shouldRun: false, reason: "no_trackable_tags"};
  }
  if (paused) {
    return {shouldRun: false, reason: "paused"};
  }
  return {shouldRun: true, reason: "ready"};
};

export const isGestureRequiredError = (err) => {
  const text = `${err?.name || ""} ${err?.message || ""}`;
  return /user gesture|Must be handling a user gesture|SecurityError|NotAllowedError/i.test(
    text,
  );
};
