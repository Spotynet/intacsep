/**
 * Pure helpers for session-wide BLE presence (logged-in Intacsep).
 * Kept free of React / Web Bluetooth so Node can unit-test the rules.
 */

import {resolveLinkedBleId} from "./bleScan.js";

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

export const buildLinkedIdSet = (tags = []) =>
  new Set(selectTrackableTags(tags).map((t) => String(t.bleId)));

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

export const matchDeviceToTrackableTag = (device, tags = []) => {
  const trackable = selectTrackableTags(tags);
  const linked = new Set(trackable.map((t) => String(t.bleId)));
  const bleId = resolveLinkedBleId(device, linked);
  if (!bleId) return null;
  return trackable.find((t) => String(t.bleId) === String(bleId)) || null;
};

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
