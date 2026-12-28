import {useCallback, useEffect, useMemo, useRef, useState} from "react";
import CellBadge from "../CellBadge";
import ModalTemplate from "../ModalTemplate";
import {Select} from "../Select";
import {TextInput} from "../TextInput";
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
  pickBluetoothDevice,
  resolveLinkedBleId,
  startLeScan,
} from "../BleIntacsep/bleScan";
import {useBlePresence} from "../../context/BlePresenceProvider";

const formatTime = (iso) => {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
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
  const [availableTags, setAvailableTags] = useState([]);
  const [saving, setSaving] = useState(false);

  const [mode, setMode] = useState("detect"); // detect | existing | manual
  const [selectedBleId, setSelectedBleId] = useState(null);
  const [manualBleId, setManualBleId] = useState("");
  const [label, setLabel] = useState("");
  const [transporteKey, setTransporteKey] = useState(null);

  const [nearby, setNearby] = useState({});
  const [scanMode, setScanMode] = useState("idle"); // idle | le (modal detect)
  const [detectedDevice, setDetectedDevice] = useState(null);
  const [gps, setGps] = useState(null);

  // Continuous presence tracking for already-linked tags (panel open)
  const [trackingMode, setTrackingMode] = useState("idle"); // idle | le
  const [trackingStatus, setTrackingStatus] = useState("");
  const [trackingGps, setTrackingGps] = useState(null);
  const [trackingError, setTrackingError] = useState("");
  /** Chrome blocked auto-start; waiting for a tap to call requestLEScan. */
  const [needsGesture, setNeedsGesture] = useState(false);
  const [optedOut, setOptedOut] = useState(() => isBlePresenceOptedOut(bitacoraMongoId));

  const stopScanRef = useRef(null);
  const stopPresenceRef = useRef(null);
  const presenceGpsTimerRef = useRef(null);
  const linkedIdsRef = useRef(new Set());
  const tagsByIdRef = useRef({});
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
        tagCount: Math.max(tags.length, sessionPresence.trackableCount || 0),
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

  const stopScans = useCallback(() => {
    if (stopScanRef.current) {
      stopScanRef.current();
      stopScanRef.current = null;
    }
    setScanMode("idle");
  }, []);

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
      stopScans();
      stopPresenceTracking();
    },
    [stopScans, stopPresenceTracking],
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
      // Match opaque requestDevice ids AND iBeacon uuid:major:minor for the same tag.
      const bleId = resolveLinkedBleId(device, linkedIdsRef.current);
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
    stopScans();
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
    stopScans,
    support.canLeScan,
    useSessionScan,
  ]);

  startPresenceLeScanRef.current = startPresenceLeScan;

  const stopPresenceTrackingUser = useCallback(() => {
    userStoppedRef.current = true;
    setOptedOut(true);
    setBlePresenceOptOut(bitacoraMongoId, true);
    setNeedsGesture(false);
    if (useSessionScan) {
      sessionPresence.stop();
      setTrackingStatus("Detección BLE de sesión detenida.");
    } else {
      stopPresenceTracking();
      setTrackingStatus("Seguimiento detenido (no se reanudará solo en esta sesión).");
    }
    setTrackingError("");
  }, [bitacoraMongoId, sessionPresence, stopPresenceTracking, useSessionScan]);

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

  const transporteOptions = useMemo(() => {
    const list = context?.transportes || [];
    return list.map((t) => ({
      value: t.internalId || t.id,
      label: transporteLabel(t),
    }));
  }, [context]);

  const availableOptions = useMemo(
    () =>
      availableTags.map((t) => ({
        value: t.bleId,
        label: `${t.label} (${t.bleId})`,
      })),
    [availableTags],
  );

  const nearbyList = useMemo(
    () =>
      Object.values(nearby).sort((a, b) => (b.rssi ?? -999) - (a.rssi ?? -999)),
    [nearby],
  );

  const ingestNearby = (devices) => {
    const nowIso = new Date().toISOString();
    setNearby((prev) => {
      const next = {...prev};
      for (const d of devices) {
        next[d.bleId] = {...d, seenAt: d.seenAt || nowIso};
      }
      return next;
    });
  };

  const resetModalForm = useCallback(() => {
    setMode("detect");
    setSelectedBleId(null);
    setManualBleId("");
    setLabel("");
    setTransporteKey(null);
    setNearby({});
    setDetectedDevice(null);
    setModalError("");
    setModalStatus("");
    setGps(null);
    stopScans();
  }, [stopScans]);

  const closeModal = () => {
    stopScans();
    onLinkModalOpenChange?.(false);
  };

  // When parent opens the modal via PageHeader new-btn
  useEffect(() => {
    if (!showModal) return undefined;
    resetModalForm();
    // Wait for bitácora client context so we never list tags of other clients.
    if (!context?.cliente) {
      setAvailableTags([]);
      return undefined;
    }
    let cancelled = false;
    (async () => {
      try {
        const free = await fetchBleTags({
          unassigned: true,
          active: true,
          cliente: context.cliente,
        });
        if (!cancelled) setAvailableTags(free || []);
      } catch {
        if (!cancelled) setAvailableTags([]);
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

  const handlePickDevice = async () => {
    setModalError("");
    try {
      setModalStatus("Abriendo selector Bluetooth… Acerca el tag.");
      const device = await pickBluetoothDevice();
      ingestNearby([device]);
      setDetectedDevice(device);
      setManualBleId(device.bleId);
      if (!label) setLabel(device.name && device.name !== "Sin nombre" ? device.name : "");
      setModalStatus(`Detectado: ${device.name || device.bleId}`);
      await handleRefreshGps();
    } catch (err) {
      if (err?.name === "NotFoundError") {
        setModalStatus("Selección cancelada.");
      } else {
        setModalError(err?.message || "No se pudo detectar el dispositivo.");
        setModalStatus("");
      }
    }
  };

  const handleStartLeScan = async () => {
    setModalError("");
    stopScans();
    try {
      setModalStatus("Escaneando BLE…");
      await handleRefreshGps();
      const stop = await startLeScan((device) => ingestNearby([device]));
      stopScanRef.current = stop;
      setScanMode("le");
      setModalStatus("Escaneo LE activo. Toca un dispositivo de la lista.");
    } catch (err) {
      setModalError(
        err?.message ||
          "Escaneo LE no disponible. Usa «Detectar tag» (Chrome Android).",
      );
      setModalStatus("");
      setScanMode("idle");
    }
  };

  const handleSelectDetected = (device) => {
    setDetectedDevice(device);
    setManualBleId(device.bleId);
    setSelectedBleId(null);
    if (!label.trim() && device.name && device.name !== "Sin nombre") {
      setLabel(device.name.replace(/^H8 Mock ·\s*/i, ""));
    }
    setModalStatus(`Seleccionado: ${device.bleId}`);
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
      let bleId = null;
      let payloadLabel = null;
      let deviceName = null;

      if (mode === "existing") {
        bleId = selectedBleId;
        const picked = availableTags.find((t) => t.bleId === bleId);
        payloadLabel = picked?.label || null;
      } else if (mode === "detect") {
        bleId = detectedDevice?.bleId || manualBleId.trim();
        deviceName = detectedDevice?.name || null;
        if (!label.trim()) {
          throw new Error("Pon una etiqueta al tag detectado (ej. Tarima 1).");
        }
        payloadLabel = label.trim();
      } else {
        bleId = manualBleId.trim();
        if (!label.trim()) {
          throw new Error("La etiqueta es obligatoria.");
        }
        payloadLabel = label.trim();
      }

      if (!bleId) {
        throw new Error(
          mode === "detect"
            ? "Detecta un tag primero (o elígelo de la lista)."
            : "Selecciona o escribe el ID del tag.",
        );
      }

      const {transporteInternalId, transporteId} = resolveTransporte();
      const payload = {
        bleId,
        transporteInternalId,
        transporteId,
        label: payloadLabel,
        name: deviceName && deviceName !== "Sin nombre" ? deviceName : null,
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
          rssi: detectedDevice?.rssi ?? null,
          lat: typeof gpsForSighting?.lat === "number" ? gpsForSighting.lat : null,
          lng: typeof gpsForSighting?.lng === "number" ? gpsForSighting.lng : null,
          accuracy:
            typeof gpsForSighting?.accuracy === "number" ? gpsForSighting.accuracy : null,
          seenAt: detectedDevice?.seenAt || new Date().toISOString(),
          source: detectedDevice?.source || "phone",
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

      const linkedWithOpaqueOnly =
        mode === "detect" &&
        detectedDevice &&
        !detectedDevice.ibeacon &&
        detectedDevice.source === "requestDevice";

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
      if (linkedWithOpaqueOnly) {
        parts.push(
          "Si el seguimiento no detecta el tag, re-vincula con «Escanear LE».",
        );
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

  const switchMode = (next) => {
    if (next !== "detect") stopScans();
    setMode(next);
    setModalError("");
  };

  if (loading && !context) {
    return (
      <div className="eventos-empty">
        <i className="fa fa-spinner fa-spin" />
        <p>Cargando tags BLE…</p>
      </div>
    );
  }

  return (
    <div className="bit-ble-panel">
      {context && (
        <div className="modern-card mb-3">
          <div className="card-header-modern">
            <h5 className="fw-bold mb-0">
              <i className="fa fa-bluetooth me-2" />
              Contexto heredado de la bitácora
            </h5>
          </div>
          <div className="card-body-modern">
            <div className="row">
              <div className="col-md-4">
                <div className="info-group mb-2">
                  <label className="info-label">Bitácora:</label>
                  <span className="info-value">{context.bitacora_id}</span>
                </div>
              </div>
              <div className="col-md-4">
                <div className="info-group mb-2">
                  <label className="info-label">Cliente:</label>
                  <span className="info-value">{context.cliente || "—"}</span>
                </div>
              </div>
              <div className="col-md-4">
                <div className="info-group mb-2">
                  <label className="info-label">Estatus:</label>
                  <span className="info-value">{context.status || "—"}</span>
                </div>
              </div>
            </div>
            <p className="text-muted small mb-0">
              Usa el botón <strong>+</strong> del encabezado para detectar un H8 y vincularlo.
              Hereda cliente, transportes y GPS de esta bitácora.
              Intervalo de posición: <strong>{Math.max(5, Number(posicionIntervaloSeg) || 30)} s</strong>
              {" · "}
              Eventos BLE:{" "}
              <strong>{eventosEnabled ? "activados" : "desactivados"}</strong>
              {" "}(configuración del cliente).
            </p>
            <p className="text-muted small mb-0 mt-2">
              El tag <strong>no tiene GPS propio</strong>: la ubicación guardada es el{" "}
              <strong>GPS del teléfono</strong> cuando detecta el beacon cerca.
              Con sesión iniciada, Intacsep intenta detectar tags vinculados en{" "}
              <strong>cualquier página</strong> (Chrome puede pedir un toque). Mantén el
              teléfono <strong>desbloqueado</strong>; al bloquear o cerrar el sitio el escaneo
              puede parar.
            </p>
          </div>
        </div>
      )}

      {error && (
        <div className="alert alert-danger py-2" role="alert">
          {error}
        </div>
      )}

      {tags.length > 0 && (
        <div className="modern-card mb-3">
          <div className="card-header-modern d-flex flex-wrap align-items-center justify-content-between gap-2">
            <h5 className="fw-bold mb-0">Seguimiento de ubicación</h5>
            <CellBadge
              label={
                (useSessionScan ? sessionPresence.mode : trackingMode) === "le"
                  ? useSessionScan
                    ? "Sesión escaneando"
                    : "Escaneando"
                  : "Detenido"
              }
              variant={
                (useSessionScan ? sessionPresence.mode : trackingMode) === "idle"
                  ? "gray"
                  : "blue"
              }
            />
          </div>
          <div className="card-body-modern">
            <p className="small text-muted mb-3">
              Permite GPS y acerca el teléfono a los tags vinculados. Chrome Android + HTTPS.
              {useSessionScan
                ? " La detección corre en toda la sesión Intacsep (no solo esta bitácora)."
                : " Puedes cambiar de pestaña dentro de esta bitácora sin detener el seguimiento."}{" "}
              Si Chrome bloquea el autoinicio, un toque en la pantalla lo reanuda.
            </p>
            {!support.canLeScan && (
              <div className="alert alert-warning py-2 small" role="alert">
                Este navegador no soporta <code>requestLEScan</code>. El seguimiento
                solo funciona en Chrome Android con HTTPS (no iOS / escritorio).
              </div>
            )}
            {(useSessionScan ? sessionPresence.needsGesture : needsGesture) &&
              support.canLeScan &&
              (useSessionScan ? sessionPresence.mode : trackingMode) === "idle" && (
              <div className="alert alert-info py-2 small" role="status">
                Toca <strong>Seguir ubicación</strong> (o cualquier parte de la página) para
                activar el escaneo BLE — Chrome lo exige una vez.
              </div>
            )}
            <div className="d-flex flex-wrap gap-2 mb-2">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  userStoppedRef.current = false;
                  setOptedOut(false);
                  setBlePresenceOptOut(bitacoraMongoId, false);
                  void startPresenceLeScan({fromUser: true});
                }}
                disabled={
                  !support.canLeScan ||
                  showModal ||
                  (useSessionScan
                    ? sessionPresence.mode === "le"
                    : trackingMode === "le" || tags.length === 0)
                }
                title={
                  support.canLeScan
                    ? "Escanea beacons vinculados y reporta GPS del teléfono"
                    : "requestLEScan no disponible (usa Chrome Android + HTTPS)"
                }
              >
                <i className="fa fa-map-marker me-1" />
                Seguir ubicación
              </button>
              <button
                type="button"
                className="btn btn-outline-secondary"
                onClick={() => stopPresenceTrackingUser()}
                disabled={
                  useSessionScan
                    ? sessionPresence.mode === "idle" && !sessionPresence.needsGesture
                    : trackingMode === "idle" && !needsGesture
                }
              >
                Detener
              </button>
              <button
                type="button"
                className="btn btn-outline-secondary"
                onClick={() => void refreshTrackingGps()}
                disabled={
                  useSessionScan
                    ? sessionPresence.mode === "idle"
                    : trackingMode === "idle"
                }
              >
                Actualizar GPS
              </button>
            </div>
            {(trackingError || trackingStatus) && (
              <div className={`small mb-0 ${trackingError ? "text-danger" : "text-muted"}`}>
                {trackingError || trackingStatus}
                {trackingGps && !trackingError
                  ? ` · GPS ${formatCoords(trackingGps.lat, trackingGps.lng)}`
                  : ""}
              </div>
            )}
          </div>
        </div>
      )}

      <div className="modern-card">
        <div className="card-header-modern">
          <h5 className="fw-bold mb-0">Tags BLE vinculados ({tags.length})</h5>
        </div>
        <div className="card-body-modern p-0">
          <div className="table-responsive">
            <table className="table table-hover mb-0">
              <thead>
                <tr>
                  <th>Etiqueta</th>
                  <th>ID tag</th>
                  <th>Transmisión</th>
                  <th>Transporte</th>
                  <th>Última detección</th>
                  <th>RSSI / GPS</th>
                  {canEdit && <th />}
                </tr>
              </thead>
              <tbody>
                {tags.length === 0 ? (
                  <tr>
                    <td colSpan={canEdit ? 7 : 6} className="text-center text-muted py-4">
                      No hay tags vinculados.
                      {canEdit && " Usa «Nuevo» en el encabezado para detectar o vincular."}
                    </td>
                  </tr>
                ) : (
                  tags.map((t) => {
                    const tr = (context?.transportes || []).find(
                      (x) =>
                        (t.transporteInternalId && x.internalId === t.transporteInternalId) ||
                        (t.transporteId && x.id === t.transporteId),
                    );
                    const last = t.lastSighting;
                    return (
                      <tr key={t.bleId}>
                        <td>
                          <strong>{t.label}</strong>
                          {t.name && <div className="small text-muted">{t.name}</div>}
                        </td>
                        <td>
                          <code className="small">{t.bleId}</code>
                        </td>
                        <td>
                          {t.txIntervalSeg != null ? `${t.txIntervalSeg} s` : "—"}
                        </td>
                        <td>
                          {tr ? (
                            <>
                              {transporteLabel(tr)}
                              {tr.gpsUnits?.length > 0 && (
                                <div className="mt-1">
                                  <CellBadge label={`${tr.gpsUnits.length} GPS`} variant="blue" />
                                </div>
                              )}
                            </>
                          ) : (
                            <span className="text-muted">Toda la bitácora</span>
                          )}
                        </td>
                        <td>{formatTime(last?.seenAt)}</td>
                        <td>
                          {last?.rssi != null ? `${last.rssi} dBm` : "—"}
                          <div className="small text-muted">
                            {formatCoords(last?.lat, last?.lng)}
                          </div>
                        </td>
                        {canEdit && (
                          <td>
                            <div className="action-buttons">
                              <button
                                type="button"
                                className="action-btn btn-danger"
                                title="Desvincular"
                                onClick={() => handleUnlink(t.bleId)}
                              >
                                <i className="fa fa-unlink" />
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <ModalTemplate
        show={showModal}
        title="Detectar y vincular tag BLE"
        onClose={closeModal}
        onSubmit={handleLink}
        cancelText="Cancelar"
        submitText={saving ? "Guardando…" : "Registrar y vincular"}
        submitClass="btn btn-primary"
        cancelClass="btn btn-secondary"
        submitDisabled={saving}
        wide
        formId="bitacora-ble-link-form"
      >
        <div className="mb-4">
          <div className="patio-tab-bar">
            <button
              type="button"
              className={`patio-tab-btn ${mode === "detect" ? "active" : ""}`}
              onClick={() => switchMode("detect")}
            >
              <i className="fa fa-bluetooth-b" />
              Detectar
            </button>
            <button
              type="button"
              className={`patio-tab-btn ${mode === "existing" ? "active" : ""}`}
              onClick={() => switchMode("existing")}
            >
              <i className="fa fa-link" />
              Existente
            </button>
            <button
              type="button"
              className={`patio-tab-btn ${mode === "manual" ? "active" : ""}`}
              onClick={() => switchMode("manual")}
            >
              <i className="fa fa-keyboard" />
              ID manual
            </button>
          </div>
        </div>

        {(modalError || modalStatus) && (
          <div className={`mb-3 small ${modalError ? "text-danger" : "text-muted"}`}>
            {modalError || modalStatus}
          </div>
        )}

        {mode === "detect" && (
          <div className="mb-4">
            <div className="d-flex flex-wrap gap-2 mb-3">
              <button
                type="button"
                className="btn btn-primary"
                onClick={handlePickDevice}
                disabled={!support.canRequestDevice}
                title={
                  support.canRequestDevice
                    ? "Abre el selector del sistema"
                    : "Web Bluetooth no disponible (usa Chrome Android)"
                }
              >
                <i className="fa fa-bluetooth-b me-1" />
                Detectar tag
              </button>
              <button
                type="button"
                className="btn btn-outline-secondary"
                onClick={handleStartLeScan}
                disabled={!support.canLeScan || scanMode === "le"}
              >
                Escanear LE
              </button>
              <button
                type="button"
                className="btn btn-outline-secondary"
                onClick={stopScans}
                disabled={scanMode === "idle"}
              >
                Detener
              </button>
            </div>

            <div className="d-flex flex-wrap align-items-center gap-2 mb-3">
              <CellBadge
                label={
                  !support.hasApi
                    ? "Sin Web Bluetooth"
                    : scanMode === "le"
                      ? "Escaneando"
                      : "Listo"
                }
                variant={!support.hasApi ? "red" : scanMode === "idle" ? "gray" : "blue"}
              />
              <span className="small text-muted">
                Chrome Android + HTTPS
                {gps ? ` · GPS ${formatCoords(gps.lat, gps.lng)}` : ""}
              </span>
            </div>

            <label className="pselect__label">Dispositivos cercanos</label>
            <div className="transport-grid mb-4" style={{maxHeight: 200, overflowY: "auto"}}>
              {nearbyList.length === 0 ? (
                <div className="small text-muted py-2">Sin dispositivos aún.</div>
              ) : (
                nearbyList.map((d) => {
                  const isSelected = detectedDevice?.bleId === d.bleId;
                  return (
                    <div
                      key={d.bleId}
                      className={`transportes-checkbox ${isSelected ? "checked" : ""}`}
                      onClick={() => handleSelectDetected(d)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(ev) => {
                        if (ev.key === "Enter" || ev.key === " ") {
                          ev.preventDefault();
                          handleSelectDetected(d);
                        }
                      }}
                    >
                      <div
                        className={`pselect__checkbox ${isSelected ? "pselect__checkbox--checked" : ""}`}
                      >
                        {isSelected && <i className="fa fa-check" />}
                      </div>
                      <span className="ms-2">
                        {d.name || "Sin nombre"}
                        <span className="text-muted small d-block">
                          <code>{d.bleId}</code>
                          {d.rssi != null ? ` · ${d.rssi} dBm` : ""}
                        </span>
                      </span>
                    </div>
                  );
                })
              )}
            </div>

            <TextInput
              label="ID detectado"
              value={manualBleId}
              onChange={(e) => {
                setManualBleId(e.target.value);
                setDetectedDevice((prev) =>
                  prev
                    ? {...prev, bleId: e.target.value}
                    : {bleId: e.target.value, name: null, rssi: null},
                );
              }}
              placeholder="Se llena al detectar / elegir de la lista"
              className="mb-4"
            />
            <TextInput
              label="Etiqueta *"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Ej. Tarima 1 / Remolque"
              className="mb-4"
            />
          </div>
        )}

        {mode === "existing" && (
          <div className="mb-4">
            <Select
              label="Tag del registro (sin bitácora)"
              placeholder={
                availableOptions.length
                  ? "Selecciona un tag…"
                  : "No hay tags libres — usa Detectar"
              }
              value={selectedBleId}
              onChange={(v) => setSelectedBleId(v)}
              options={availableOptions}
            />
          </div>
        )}

        {mode === "manual" && (
          <div className="mb-4">
            <TextInput
              label="ID del tag *"
              placeholder="UUID:Major:Minor o ID del navegador"
              value={manualBleId}
              onChange={(e) => setManualBleId(e.target.value)}
              className="mb-4"
            />
            <TextInput
              label="Etiqueta *"
              placeholder="Ej. Tarima 1 / Remolque"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              className="mb-4"
            />
          </div>
        )}

        <Select
          label="Transporte (opcional)"
          placeholder="Toda la bitácora"
          value={transporteKey}
          onChange={(v) => setTransporteKey(v)}
          options={transporteOptions}
          clearable
        />
      </ModalTemplate>
    </div>
  );
};

export default BitacoraBlePanel;
