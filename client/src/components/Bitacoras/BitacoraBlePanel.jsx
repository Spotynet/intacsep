import {useCallback, useEffect, useMemo, useRef, useState} from "react";
import CellBadge from "../CellBadge";
import ModalTemplate from "../ModalTemplate";
import {Select} from "../Select";
import {
  createBleSighting,
  fetchBitacoraBleTags,
  fetchBleTags,
  linkBleTagToBitacora,
  unlinkBleTagFromBitacora,
} from "../../utils/api";
import {
  getBluetoothSupport,
  getPhoneGps,
  startLeScan,
} from "../BleIntacsep/bleScan";
import {formatMacAddress} from "../BleIntacsep/bleMac";
import {matchDeviceToTrackableTag} from "../BleIntacsep/blePresenceLogic";
import {useBlePresence} from "../../context/BlePresenceProvider";

const formatTime = (iso) => {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("es-MX", {
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
};

const shortBleId = (id) => {
  const value = String(id || "");
  if (!value) return "—";
  return value.length > 24 ? `${value.slice(0, 12)}…${value.slice(-8)}` : value;
};

const formatCoords = (lat, lng) => {
  if (lat == null || lng == null) return "—";
  return `${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}`;
};

const transporteLabel = (t) => {
  if (!t) return "—";
  const parts = [t.id];
  if (t.tractoPlaca) parts.push(`tracto ${t.tractoPlaca}`);
  if (t.remolquePlaca) parts.push(`remolque ${t.remolquePlaca}`);
  if (t.gpsUnits?.length) parts.push(`${t.gpsUnits.length} GPS`);
  return parts.filter(Boolean).join(" · ");
};

const SIGHTING_POST_THROTTLE_MS = 5000;

const bleOptOutKey = (bitacoraId) => `intacsep:blePresenceOptOut:${bitacoraId}`;

const isBlePresenceOptedOut = (bitacoraId) => {
  if (!bitacoraId || typeof sessionStorage === "undefined") return false;
  try {
    return sessionStorage.getItem(bleOptOutKey(bitacoraId)) === "1";
  } catch {
    return false;
  }
};

const setBlePresenceOptOut = (bitacoraId, optedOut) => {
  if (!bitacoraId || typeof sessionStorage === "undefined") return;
  try {
    if (optedOut) sessionStorage.setItem(bleOptOutKey(bitacoraId), "1");
    else sessionStorage.removeItem(bleOptOutKey(bitacoraId));
  } catch {
    /* ignore quota / private mode */
  }
};

/**
 * BLE tab for a bitácora. Modal open can be controlled from PageHeader (`new-btn`).
 * While open with linked tags, can run continuous LE scan to post location sightings.
 * Auto-starts when possible; Chrome still needs a user tap for requestLEScan.
 */
const BitacoraBlePanel = ({
  bitacoraMongoId,
  canEdit = false,
  linkModalOpen = false,
  onLinkModalOpenChange,
  eventosEnabled = false,
  posicionIntervaloSeg = 30,
  onSightingPosted,
  onTagsChanged,
  onTrackingStateChange,
}) => {
  const support = useMemo(() => getBluetoothSupport(), []);
  const sessionPresence = useBlePresence();
  const useSessionScan = !!sessionPresence.enabled;
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [modalError, setModalError] = useState("");
  const [modalStatus, setModalStatus] = useState("");
  const [context, setContext] = useState(null);
  const [tags, setTags] = useState([]);
  const [inventoryTags, setInventoryTags] = useState([]);
  const [inventoryLoading, setInventoryLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  const [selectedBleId, setSelectedBleId] = useState(null);
  const [transporteKey, setTransporteKey] = useState(null);
  const [gps, setGps] = useState(null);

  // Continuous presence tracking for already-linked tags (panel open)
  const [trackingMode, setTrackingMode] = useState("idle"); // idle | le
  const [trackingStatus, setTrackingStatus] = useState("");
  const [trackingGps, setTrackingGps] = useState(null);
  const [trackingError, setTrackingError] = useState("");
  /** Chrome blocked auto-start; waiting for a tap to call requestLEScan. */
  const [needsGesture, setNeedsGesture] = useState(false);
  const [optedOut, setOptedOut] = useState(() => isBlePresenceOptedOut(bitacoraMongoId));

  const stopPresenceRef = useRef(null);
  const presenceGpsTimerRef = useRef(null);
  const linkedIdsRef = useRef(new Set());
  const tagsByIdRef = useRef({});
  const tagsRef = useRef([]);
  const clientTagsRef = useRef([]);
  const lastPostRef = useRef({});
  const trackingGpsRef = useRef(null);
  const unmatchedAdsRef = useRef(0);
  const eventosEnabledRef = useRef(eventosEnabled);
  const posicionIntervaloSegRef = useRef(posicionIntervaloSeg);
  const onSightingPostedRef = useRef(onSightingPosted);
  const onTagsChangedRef = useRef(onTagsChanged);
  const onTrackingStateChangeRef = useRef(onTrackingStateChange);
  const startPresenceLeScanRef = useRef(null);
  const presenceStartingRef = useRef(false);
  const userStoppedRef = useRef(optedOut);
  const showModal = !!linkModalOpen;

  useEffect(() => {
    linkedIdsRef.current = new Set((tags || []).map((t) => t.bleId));
    const byId = {};
    for (const t of tags || []) byId[t.bleId] = t;
    tagsByIdRef.current = byId;
    tagsRef.current = tags || [];
  }, [tags]);

  useEffect(() => {
    eventosEnabledRef.current = eventosEnabled;
  }, [eventosEnabled]);

  useEffect(() => {
    posicionIntervaloSegRef.current = posicionIntervaloSeg;
  }, [posicionIntervaloSeg]);

  useEffect(() => {
    onSightingPostedRef.current = onSightingPosted;
  }, [onSightingPosted]);

  useEffect(() => {
    onTagsChangedRef.current = onTagsChanged;
  }, [onTagsChanged]);

  useEffect(() => {
    onTrackingStateChangeRef.current = onTrackingStateChange;
  }, [onTrackingStateChange]);

  useEffect(() => {
    trackingGpsRef.current = trackingGps;
  }, [trackingGps]);

  useEffect(() => {
    const stopped = isBlePresenceOptedOut(bitacoraMongoId);
    userStoppedRef.current = stopped;
    setOptedOut(stopped);
  }, [bitacoraMongoId]);

  useEffect(() => {
    userStoppedRef.current = optedOut;
  }, [optedOut]);

  useEffect(() => {
    if (useSessionScan) {
      onTrackingStateChangeRef.current?.({
        mode: sessionPresence.mode,
        needsGesture: sessionPresence.needsGesture,
        tagCount: tags.length,
        canLeScan: !!sessionPresence.canLeScan,
        optedOut: !!sessionPresence.optedOut,
      });
      return;
    }
    onTrackingStateChangeRef.current?.({
      mode: trackingMode,
      needsGesture,
      tagCount: tags.length,
      canLeScan: !!support.canLeScan,
      optedOut,
    });
  }, [
    useSessionScan,
    sessionPresence.mode,
    sessionPresence.needsGesture,
    sessionPresence.trackableCount,
    sessionPresence.canLeScan,
    sessionPresence.optedOut,
    trackingMode,
    needsGesture,
    tags.length,
    support.canLeScan,
    optedOut,
  ]);

  const load = useCallback(async () => {
    if (!bitacoraMongoId) return;
    setLoading(true);
    setError("");
    try {
      const data = await fetchBitacoraBleTags(bitacoraMongoId);
      setContext(data.context || null);
      setTags(data.tags || []);
      onTagsChangedRef.current?.(data?.tags || []);
    } catch (err) {
      setError(err?.message || "No se pudieron cargar los tags BLE.");
    } finally {
      setLoading(false);
    }
  }, [bitacoraMongoId]);

  useEffect(() => {
    load();
  }, [load]);

  const stopPresenceTracking = useCallback(() => {
    if (stopPresenceRef.current) {
      stopPresenceRef.current();
      stopPresenceRef.current = null;
    }
    if (presenceGpsTimerRef.current) {
      clearInterval(presenceGpsTimerRef.current);
      presenceGpsTimerRef.current = null;
    }
    setTrackingMode("idle");
  }, []);

  useEffect(
    () => () => {
      stopPresenceTracking();
    },
    [stopPresenceTracking],
  );

  const throttleMsForTag = useCallback((bleId) => {
    const tag = tagsByIdRef.current[bleId];
    const appSeg = Number(posicionIntervaloSegRef.current);
    const txSeg = Number(tag?.txIntervalSeg);
    const candidates = [];
    if (Number.isFinite(appSeg) && appSeg >= 5) candidates.push(Math.round(appSeg));
    if (Number.isFinite(txSeg) && txSeg >= 1) candidates.push(Math.round(txSeg));
    if (!candidates.length) return SIGHTING_POST_THROTTLE_MS;
    return Math.max(...candidates) * 1000;
  }, []);

  const persistLinkedSighting = useCallback(
    async (device) => {
      // Match opaque requestDevice ids, iBeacon uuid:major:minor, and printed H1 MAC hints.
      const tag = matchDeviceToTrackableTag(device, tagsRef.current);
      const bleId = tag?.bleId || null;
      if (!bleId) {
        unmatchedAdsRef.current += 1;
        if (unmatchedAdsRef.current === 8) {
          setTrackingStatus(
            "Escaneo activo, pero los beacons cercanos no coinciden con los IDs vinculados. Re-vincula con «Escanear LE» para guardar el UUID:major:minor.",
          );
        }
        return;
      }

      const now = Date.now();
      const throttleMs = throttleMsForTag(bleId);
      if (now - (lastPostRef.current[bleId] || 0) < throttleMs) return;

      const gpsNow = trackingGpsRef.current;
      const seenAt = device.seenAt || new Date().toISOString();
      const hasGps =
        typeof gpsNow?.lat === "number" && typeof gpsNow?.lng === "number";
      const sightingPayload = {
        bleId,
        rssi: typeof device.rssi === "number" ? device.rssi : null,
        lat: hasGps ? gpsNow.lat : null,
        lng: hasGps ? gpsNow.lng : null,
        accuracy: typeof gpsNow?.accuracy === "number" ? gpsNow.accuracy : null,
        seenAt,
        source: device.source || "leScan",
        label: tagsByIdRef.current[bleId]?.label || null,
        createEvent: !!eventosEnabledRef.current,
      };

      // Reserve the throttle slot only after a successful write so transient
      // API failures can retry on the next advertisement.
      lastPostRef.current[bleId] = now;

      try {
        const saved = await createBleSighting(sightingPayload);
        unmatchedAdsRef.current = 0;
        const lastSighting = {
          bleId,
          rssi: sightingPayload.rssi,
          lat: sightingPayload.lat,
          lng: sightingPayload.lng,
          accuracy: sightingPayload.accuracy,
          seenAt: saved?.seenAt || seenAt,
          source: sightingPayload.source,
        };
        setTags((prev) =>
          prev.map((t) => (t.bleId === bleId ? {...t, lastSighting} : t)),
        );
        onSightingPostedRef.current?.(lastSighting);
        if (!hasGps) {
          setTrackingStatus(
            "Tag detectado, pero sin GPS del teléfono — permite ubicación para verlo en el mapa.",
          );
        } else {
          setTrackingStatus(
            "Seguimiento activo: posición reportada al detectar tags vinculados cerca.",
          );
        }
      } catch (err) {
        // Allow immediate retry on next ad for this tag.
        delete lastPostRef.current[bleId];
        console.warn("Presence sighting failed:", err);
        setTrackingError(
          err?.message || "No se pudo guardar la detección BLE. Reintentando…",
        );
      }
    },
    [throttleMsForTag],
  );

  const refreshTrackingGps = useCallback(async () => {
    const result = await getPhoneGps();
    if (result.error) {
      setTrackingGps(null);
      trackingGpsRef.current = null;
      setTrackingStatus((prev) =>
        prev ? `${prev.split(" · GPS")[0]} · GPS: ${result.error}` : `GPS: ${result.error}`,
      );
      return null;
    }
    setTrackingGps(result);
    trackingGpsRef.current = result;
    return result;
  }, []);

  const startPresenceGpsRefresh = useCallback(() => {
    if (presenceGpsTimerRef.current) {
      clearInterval(presenceGpsTimerRef.current);
    }
    const intervalMs = Math.max(5, Number(posicionIntervaloSegRef.current) || 30) * 1000;
    presenceGpsTimerRef.current = setInterval(() => {
      void refreshTrackingGps();
    }, intervalMs);
  }, [refreshTrackingGps]);

  const startPresenceLeScan = useCallback(async ({fromUser = false} = {}) => {
    if (useSessionScan) {
      userStoppedRef.current = false;
      setOptedOut(false);
      setBlePresenceOptOut(bitacoraMongoId, false);
      await sessionPresence.refreshTags?.();
      const ok = await sessionPresence.start({fromUser});
      setTrackingStatus(
        ok
          ? sessionPresence.status || "Detección BLE de sesión activa."
          : sessionPresence.status ||
              "Toca la pantalla o «Seguir ubicación» para activar la detección.",
      );
      setNeedsGesture(!!sessionPresence.needsGesture && !ok);
      return ok;
    }

    if (!support.canLeScan) {
      setNeedsGesture(false);
      setTrackingError(
        "Este navegador no soporta requestLEScan. Usa Chrome Android + HTTPS.",
      );
      return false;
    }
    if (presenceStartingRef.current) return false;
    if (linkedIdsRef.current.size === 0) {
      setTrackingStatus("Vincula al menos un tag para seguir ubicación.");
      return false;
    }

    presenceStartingRef.current = true;
    setTrackingError("");
    unmatchedAdsRef.current = 0;
    stopPresenceTracking();
    try {
      setTrackingStatus("Obteniendo GPS e iniciando escaneo…");
      const gpsResult = await refreshTrackingGps();
      const stop = await startLeScan((device) => {
        void persistLinkedSighting(device);
      });
      stopPresenceRef.current = stop;
      setTrackingMode("le");
      setNeedsGesture(false);
      userStoppedRef.current = false;
      setOptedOut(false);
      setBlePresenceOptOut(bitacoraMongoId, false);
      startPresenceGpsRefresh();
      setTrackingStatus(
        gpsResult
          ? "Seguimiento automático activo: reporta ubicación al detectar tags vinculados cerca."
          : "Escaneo activo sin GPS. Permite ubicación del navegador o pulsa «Actualizar GPS».",
      );
      return true;
    } catch (err) {
      setTrackingMode("idle");
      const msg =
        err?.message ||
        "No se pudo iniciar escaneo LE. Usa Chrome Android + HTTPS (requestLEScan).";
      const needsTap =
        !fromUser ||
        /user gesture|Must be handling a user gesture|SecurityError|NotAllowedError/i.test(
          `${err?.name || ""} ${msg}`,
        );
      setNeedsGesture(needsTap);
      setTrackingError(needsTap ? "" : msg);
      setTrackingStatus(
        needsTap
          ? "Chrome pide un toque para Bluetooth. Toca la pantalla o «Seguir ubicación»."
          : "",
      );
      return false;
    } finally {
      presenceStartingRef.current = false;
    }
  }, [
    bitacoraMongoId,
    persistLinkedSighting,
    refreshTrackingGps,
    sessionPresence,
    startPresenceGpsRefresh,
    stopPresenceTracking,
    support.canLeScan,
    useSessionScan,
  ]);

  startPresenceLeScanRef.current = startPresenceLeScan;

  // Pause Bluetooth while the link modal runs; session scan resumes afterward.
  const pausedByModalRef = useRef(false);
  const sessionPause = sessionPresence.pause;
  const sessionResume = sessionPresence.resume;
  const sessionMode = sessionPresence.mode;
  useEffect(() => {
    if (showModal) {
      if (useSessionScan && sessionMode === "le") {
        pausedByModalRef.current = true;
        sessionPause();
        setTrackingStatus("Seguimiento de sesión pausado mientras vinculas un tag.");
      } else if (stopPresenceRef.current) {
        pausedByModalRef.current = true;
        stopPresenceTracking();
        setTrackingStatus("Seguimiento pausado mientras vinculas un tag.");
      }
      return undefined;
    }
    if (pausedByModalRef.current) {
      pausedByModalRef.current = false;
      if (useSessionScan) {
        sessionResume();
        setTrackingStatus("Reanudando detección BLE de sesión…");
      } else if (tags.length > 0 && !userStoppedRef.current && support.canLeScan) {
        void startPresenceLeScanRef.current?.({fromUser: false}).then((ok) => {
          if (!ok) {
            setTrackingStatus(
              "Seguimiento listo: toca la pantalla o «Seguir ubicación» para reanudar.",
            );
          }
        });
      }
    }
    return undefined;
  }, [
    showModal,
    stopPresenceTracking,
    tags.length,
    support.canLeScan,
    useSessionScan,
    sessionMode,
    sessionPause,
    sessionResume,
  ]);

  // Local auto-scan only when session provider is absent (fallback).
  useEffect(() => {
    if (useSessionScan) return undefined;
    if (tags.length === 0 && trackingMode !== "idle") {
      stopPresenceTracking();
      setNeedsGesture(false);
      setTrackingStatus("");
      setTrackingError("");
    }
    return undefined;
  }, [useSessionScan, tags.length, trackingMode, stopPresenceTracking]);

  useEffect(() => {
    if (useSessionScan) return undefined;
    if (loading || showModal) return undefined;
    if (!support.canLeScan || tags.length === 0) return undefined;
    if (userStoppedRef.current) return undefined;
    if (stopPresenceRef.current || presenceStartingRef.current) return undefined;
    void startPresenceLeScanRef.current?.({fromUser: false});
    return undefined;
  }, [useSessionScan, loading, tags.length, showModal, support.canLeScan, bitacoraMongoId]);

  useEffect(() => {
    if (useSessionScan) return undefined;
    if (!support.canLeScan || tags.length === 0 || showModal) return undefined;
    if (userStoppedRef.current) return undefined;
    if (trackingMode === "le") return undefined;

    const onGesture = () => {
      if (userStoppedRef.current || presenceStartingRef.current) return;
      if (stopPresenceRef.current) return;
      void startPresenceLeScanRef.current?.({fromUser: true});
    };

    document.addEventListener("pointerdown", onGesture, true);
    document.addEventListener("keydown", onGesture, true);
    return () => {
      document.removeEventListener("pointerdown", onGesture, true);
      document.removeEventListener("keydown", onGesture, true);
    };
  }, [useSessionScan, support.canLeScan, tags.length, showModal, trackingMode, needsGesture]);

  useEffect(() => {
    if (useSessionScan) return undefined;
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (userStoppedRef.current || showModal) return;
      if (!support.canLeScan || linkedIdsRef.current.size === 0) return;
      if (stopPresenceRef.current || presenceStartingRef.current) return;
      void startPresenceLeScanRef.current?.({fromUser: false});
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", onVisible);
    };
  }, [useSessionScan, support.canLeScan, showModal, bitacoraMongoId]);

  // Mirror session status into the bitácora panel copy.
  useEffect(() => {
    if (!useSessionScan) return;
    if (sessionPresence.status) setTrackingStatus(sessionPresence.status);
    if (sessionPresence.error) setTrackingError(sessionPresence.error);
    else setTrackingError("");
    setNeedsGesture(!!sessionPresence.needsGesture && sessionPresence.mode !== "le");
  }, [
    useSessionScan,
    sessionPresence.status,
    sessionPresence.error,
    sessionPresence.needsGesture,
    sessionPresence.mode,
  ]);

  const tagIsUsed = (tag) => !!(tag?.bitacora || tag?.bitacoraId);

  const selectedTag = useMemo(
    () => inventoryTags.find((t) => t.bleId === selectedBleId) || null,
    [inventoryTags, selectedBleId],
  );

  const inventoryOptions = useMemo(
    () =>
      [...inventoryTags]
        .sort((a, b) => Number(tagIsUsed(a)) - Number(tagIsUsed(b)))
        .map((tag) => {
          const used = tagIsUsed(tag);
          const usedOn = tag.bitacoraId || tag.bitacora;
          const status = used ? `En ${usedOn}` : "Libre";
          const name = tag.label || "Sin etiqueta";
          const identity = tag.mac || shortBleId(tag.bleId);
          return {
            value: tag.bleId,
            label: [name, identity, status].filter(Boolean).join(" · "),
            display: (
              <span className="bit-ble-option">
                <span className="bit-ble-option__text">
                  <strong>{name}</strong>
                  <span>{identity}</span>
                </span>
                <CellBadge
                  label={status}
                  variant={used ? "yellow" : "green"}
                  className="cell-badge--nowrap"
                />
              </span>
            ),
          };
        }),
    [inventoryTags],
  );

  const transporteOptions = useMemo(() => {
    const list = context?.transportes || [];
    return list.map((t) => ({
      value: t.internalId || t.id,
      label: transporteLabel(t),
    }));
  }, [context]);

  const resetModalForm = useCallback(() => {
    setSelectedBleId(null);
    setTransporteKey(null);
    setModalError("");
    setModalStatus("");
    setGps(null);
  }, []);

  const closeModal = () => {
    onLinkModalOpenChange?.(false);
  };

  // When parent opens the modal via PageHeader new-btn
  useEffect(() => {
    if (!showModal) return undefined;
    resetModalForm();
    // Wait for bitácora client context so we never list tags of other clients.
    if (!context?.cliente) {
      setInventoryTags([]);
      clientTagsRef.current = [];
      return undefined;
    }
    let cancelled = false;
    setInventoryLoading(true);
    (async () => {
      try {
        const all = await fetchBleTags({
          active: true,
          cliente: context.cliente,
        });
        const list = all || [];
        if (!cancelled) {
          clientTagsRef.current = list;
          setInventoryTags(list);
        }
      } catch {
        if (!cancelled) {
          setInventoryTags([]);
          clientTagsRef.current = [];
          setModalError("No se pudo cargar el inventario de tags.");
        }
      } finally {
        if (!cancelled) setInventoryLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [showModal, resetModalForm, context?.cliente]);

  const handleRefreshGps = async () => {
    const result = await getPhoneGps();
    if (result.error) {
      setGps(null);
      setModalStatus(`GPS: ${result.error}`);
      return null;
    }
    setGps(result);
    setModalStatus("GPS del teléfono listo.");
    return result;
  };

  const resolveTransporte = () => {
    let transporteInternalId = null;
    let transporteId = null;
    if (transporteKey) {
      const match = (context?.transportes || []).find(
        (t) => t.internalId === transporteKey || t.id === transporteKey,
      );
      if (match) {
        transporteInternalId = match.internalId || null;
        transporteId = match.id || null;
      }
    }
    return {transporteInternalId, transporteId};
  };

  const handleLink = async (e) => {
    e.preventDefault();
    setSaving(true);
    setModalError("");
    try {
      const picked = inventoryTags.find((t) => t.bleId === selectedBleId);
      if (!picked?.bleId) {
        throw new Error("Elige un tag del inventario.");
      }
      if (tagIsUsed(picked)) {
        throw new Error(
          `Ese tag ya está en la bitácora ${picked.bitacoraId || picked.bitacora}.`,
        );
      }
      const bleId = picked.bleId;
      const payloadLabel = picked.label || null;
      const {transporteInternalId, transporteId} = resolveTransporte();
      const payload = {
        bleId,
        transporteInternalId,
        transporteId,
        label: payloadLabel,
        name: picked.name || null,
        mac: formatMacAddress(picked.mac) || null,
      };

      await linkBleTagToBitacora(bitacoraMongoId, payload);

      // Always try to seed a presence/location sighting on link (any mode).
      // Continuous tracking auto-starts after link when LE scan is available.
      let gpsForSighting = gps;
      if (!gpsForSighting || typeof gpsForSighting.lat !== "number") {
        try {
          gpsForSighting = (await handleRefreshGps()) || gpsForSighting;
        } catch {
          /* keep prior gps */
        }
      }
      let sightingSaved = false;
      let bleEventCreated = false;
      try {
        const saved = await createBleSighting({
          bleId,
          rssi: null,
          lat: typeof gpsForSighting?.lat === "number" ? gpsForSighting.lat : null,
          lng: typeof gpsForSighting?.lng === "number" ? gpsForSighting.lng : null,
          accuracy:
            typeof gpsForSighting?.accuracy === "number" ? gpsForSighting.accuracy : null,
          seenAt: new Date().toISOString(),
          source: "phone",
          label: payloadLabel,
          createEvent: !!eventosEnabled,
        });
        sightingSaved = true;
        bleEventCreated = !!saved?.bleEventCreated;
      } catch (sightErr) {
        console.warn("Sighting save failed after link:", sightErr);
        setTrackingError(
          sightErr?.message ||
            "Tag vinculado, pero no se pudo guardar la detección/posición en la base de datos.",
        );
      }

      closeModal();
      userStoppedRef.current = false;
      setOptedOut(false);
      setBlePresenceOptOut(bitacoraMongoId, false);
      await load();
      if (useSessionScan) {
        await sessionPresence.refreshTags?.();
      }
      const parts = ["Tag vinculado."];
      if (sightingSaved) {
        parts.push(
          typeof gpsForSighting?.lat === "number"
            ? "Posición inicial guardada en DB."
            : "Detección guardada (sin GPS — permite ubicación para el mapa).",
        );
      }
      if (bleEventCreated) parts.push("Evento de bitácora creado.");
      else if (eventosEnabled && sightingSaved && typeof gpsForSighting?.lat === "number") {
        parts.push("Evento BLE no creado (dedupe o configuración).");
      }
      const started = support.canLeScan
        ? await startPresenceLeScanRef.current?.({fromUser: true})
        : false;
      if (started) {
        parts.push(
          useSessionScan
            ? "Detección BLE de sesión iniciada (cualquier página de Intacsep)."
            : "Seguimiento automático iniciado.",
        );
      } else if (support.canLeScan) {
        parts.push("Toca la pantalla o «Seguir ubicación» para iniciar el escaneo.");
      }
      setTrackingStatus(parts.join(" "));
    } catch (err) {
      setModalError(err?.message || "No se pudo vincular el tag.");
    } finally {
      setSaving(false);
    }
  };

  const handleUnlink = async (bleId) => {
    if (!window.confirm("¿Desvincular este tag de la bitácora? El tag seguirá en el registro global.")) {
      return;
    }
    setError("");
    try {
      await unlinkBleTagFromBitacora(bitacoraMongoId, bleId);
      await load();
    } catch (err) {
      setError(err?.message || "No se pudo desvincular.");
    }
  };

  const scanning =
    (useSessionScan ? sessionPresence.mode : trackingMode) === "le";
  const gestureNeeded =
    !!(useSessionScan ? sessionPresence.needsGesture : needsGesture) &&
    support.canLeScan &&
    !scanning;
  const intervalSeg = Math.max(5, Number(posicionIntervaloSeg) || 30);
  const linkReady = !!selectedTag && !tagIsUsed(selectedTag);

  const startTrackingFromUser = () => {
    userStoppedRef.current = false;
    setOptedOut(false);
    setBlePresenceOptOut(bitacoraMongoId, false);
    void startPresenceLeScan({fromUser: true});
  };

  if (loading && !context) {
    return (
      <div className="bit-ble-panel">
        <div className="bit-ble-loading" role="status" aria-label="Cargando tags">
          <i className="fa fa-spinner fa-spin" />
        </div>
      </div>
    );
  }

  return (
    <div className="bit-ble-panel">
      <div className="bit-ble-toolbar">
        <div className="bit-ble-metrics">
          <div className="bit-ble-metric">
            <i className="fa-solid fa-broadcast-tower" aria-hidden="true" />
            <div>
              <strong>{tags.length}</strong>
              <span>Tags</span>
            </div>
          </div>
          <div className={`bit-ble-metric ${scanning ? "is-live" : ""}`}>
            <i className="fa-solid fa-location-crosshairs" aria-hidden="true" />
            <div>
              <strong>{scanning ? "Activo" : "Pausa"}</strong>
              <span>Seguimiento</span>
            </div>
          </div>
          <div className="bit-ble-metric">
            <i className="fa-solid fa-clock" aria-hidden="true" />
            <div>
              <strong>{intervalSeg}s</strong>
              <span>Posición</span>
            </div>
          </div>
          <div className="bit-ble-metric">
            <i className="fa-solid fa-bolt" aria-hidden="true" />
            <div>
              <strong>{eventosEnabled ? "Sí" : "No"}</strong>
              <span>Eventos</span>
            </div>
          </div>
        </div>
      </div>

      {gestureNeeded && tags.length > 0 && (
        <button type="button" className="bit-ble-gesture" onClick={startTrackingFromUser}>
          <i className="fa-solid fa-hand-pointer" aria-hidden="true" />
          <span>Activar detección</span>
        </button>
      )}

      {(error || trackingError) && (
        <div className="bit-ble-toast is-error" role="alert">
          <i className="fa-solid fa-circle-exclamation" aria-hidden="true" />
          {error || trackingError}
        </div>
      )}

      {tags.length === 0 ? (
        <div className="bit-ble-empty">
          <span className="bit-ble-empty__icon" aria-hidden="true">
            <i className="fa-solid fa-broadcast-tower" />
          </span>
          <strong>Sin tags vinculados</strong>
          {canEdit && (
            <button
              type="button"
              className="bit-ble-btn bit-ble-btn--primary"
              onClick={() => onLinkModalOpenChange?.(true)}
            >
              <i className="fa-solid fa-plus" aria-hidden="true" />
              Vincular tag
            </button>
          )}
        </div>
      ) : (
        <div className="bit-ble-list">
          {tags.map((t) => {
            const tr = (context?.transportes || []).find(
              (x) =>
                (t.transporteInternalId && x.internalId === t.transporteInternalId) ||
                (t.transporteId && x.id === t.transporteId),
            );
            const last = t.lastSighting;
            const hasGps = last?.lat != null && last?.lng != null;
            return (
              <article key={t.bleId} className={`bit-ble-card ${last?.seenAt ? "is-seen" : ""}`}>
                <div className="bit-ble-card__icon" aria-hidden="true">
                  <i className="fa-solid fa-broadcast-tower" />
                </div>
                <div className="bit-ble-card__main">
                  <div className="bit-ble-card__title">
                    <strong>{t.label}</strong>
                    {t.txIntervalSeg != null && (
                      <CellBadge label={`${t.txIntervalSeg} s`} variant="gray" />
                    )}
                    {last?.rssi != null && (
                      <CellBadge label={`${last.rssi} dBm`} variant="blue" />
                    )}
                  </div>
                  <div className="bit-ble-card__meta">
                    <span title={t.bleId}>
                      <i className="fa-solid fa-fingerprint" aria-hidden="true" />
                      {t.mac || shortBleId(t.bleId)}
                    </span>
                    <span>
                      <i className="fa-solid fa-truck" aria-hidden="true" />
                      {tr ? transporteLabel(tr) : "Toda la bitácora"}
                    </span>
                  </div>
                </div>
                <div className="bit-ble-card__sighting">
                  <span className="bit-ble-card__when">{formatTime(last?.seenAt)}</span>
                  <span className={`bit-ble-card__gps ${hasGps ? "is-ready" : ""}`}>
                    <i className={`fa-solid ${hasGps ? "fa-location-dot" : "fa-location-crosshairs"}`} aria-hidden="true" />
                    {hasGps ? formatCoords(last.lat, last.lng) : "Sin posición"}
                  </span>
                </div>
                {canEdit && (
                  <button
                    type="button"
                    className="bit-ble-card__unlink"
                    title="Desvincular"
                    aria-label={`Desvincular ${t.label}`}
                    onClick={() => handleUnlink(t.bleId)}
                  >
                    <i className="fa-solid fa-link-slash" />
                  </button>
                )}
              </article>
            );
          })}
        </div>
      )}

      <ModalTemplate
        show={showModal}
        title={
          <div className="ble-wizard-title">
            <span className="ble-wizard-title__icon" aria-hidden="true">
              <i className="fa-solid fa-broadcast-tower" />
            </span>
            <div>
              <h2>Vincular tag</h2>
            </div>
          </div>
        }
        onClose={closeModal}
        onSubmit={handleLink}
        cancelText="Cancelar"
        submitText={saving ? "Vinculando…" : "Vincular"}
        submitClass="btn btn-primary"
        cancelClass="btn btn-secondary"
        submitDisabled={saving || !linkReady}
        wide
        className="ble-wizard-modal bit-ble-link-modal"
        formId="bitacora-ble-link-form"
      >
        <div className="bit-ble-link">
          {(modalError || modalStatus) && (
            <div className={`bit-ble-toast ${modalError ? "is-error" : "is-info"}`} role="status">
              <i
                className={`fa-solid ${modalError ? "fa-circle-exclamation" : "fa-circle-info"}`}
                aria-hidden="true"
              />
              {modalError || modalStatus}
            </div>
          )}

          <Select
            label="Tag"
            placeholder="Selecciona un tag del inventario"
            value={selectedBleId}
            onChange={(v) => {
              setSelectedBleId(v);
              const picked = inventoryTags.find((t) => t.bleId === v);
              if (picked && tagIsUsed(picked)) {
                setModalError(
                  `Ese tag ya está en la bitácora ${picked.bitacoraId || picked.bitacora}.`,
                );
              } else {
                setModalError("");
              }
            }}
            options={inventoryOptions}
            loading={inventoryLoading}
            emptyText={inventoryLoading ? "Cargando inventario…" : "Sin tags en el inventario"}
          />
          <Select
            label="Transporte"
            placeholder="Toda la bitácora"
            value={transporteKey}
            onChange={(v) => setTransporteKey(v)}
            options={transporteOptions}
            clearable
          />
        </div>
      </ModalTemplate>
    </div>
  );
};

export default BitacoraBlePanel;
