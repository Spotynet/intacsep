import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import PropTypes from "prop-types";
import {useAuth} from "./AuthContext";
import {createBleSighting, fetchBleTags} from "../utils/api";
import {getBluetoothSupport, getPhoneGps, startLeScan} from "../components/BleIntacsep/bleScan";
import {
  buildSightingPayload,
  computePresenceIntent,
  DEFAULT_POSICION_INTERVALO_SEG,
  isGestureRequiredError,
  isSessionPresenceOptedOut,
  matchDeviceToTrackableTag,
  selectTrackableTags,
  setSessionPresenceOptOut,
  shouldPostSighting,
  throttleMsForTag,
} from "../components/BleIntacsep/blePresenceLogic";

const BlePresenceContext = createContext(undefined);

const TAG_REFRESH_MS = 60_000;

/**
 * While the user is logged into Intacsep, listen for linked BLE tags on any page
 * and POST sightings with the phone GPS. Chrome still requires one user tap for
 * requestLEScan; locked-screen / closed-tab scanning is not possible in the browser.
 */
const BlePresenceProvider = ({children}) => {
  const {user, verifyToken, setUser} = useAuth();
  const support = useMemo(() => getBluetoothSupport(), []);

  const [authReady, setAuthReady] = useState(false);
  const [tags, setTags] = useState([]);
  const [mode, setMode] = useState("idle"); // idle | le
  const [needsGesture, setNeedsGesture] = useState(false);
  const [optedOut, setOptedOut] = useState(() => isSessionPresenceOptedOut());
  const [paused, setPaused] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [lastSightingAt, setLastSightingAt] = useState(null);

  const tagsRef = useRef([]);
  const gpsRef = useRef(null);
  const stopScanRef = useRef(null);
  const gpsTimerRef = useRef(null);
  const lastPostRef = useRef({});
  const startingRef = useRef(false);
  const startRef = useRef(null);
  const optedOutRef = useRef(optedOut);
  const pausedRef = useRef(paused);

  const trackableTags = useMemo(() => selectTrackableTags(tags), [tags]);
  const trackableCount = trackableTags.length;
  const loggedIn = !!user;

  const intent = useMemo(
    () =>
      computePresenceIntent({
        loggedIn,
        optedOut,
        trackableCount,
        canLeScan: !!support.canLeScan,
        paused,
      }),
    [loggedIn, optedOut, trackableCount, support.canLeScan, paused],
  );

  useEffect(() => {
    tagsRef.current = tags;
  }, [tags]);
  useEffect(() => {
    optedOutRef.current = optedOut;
  }, [optedOut]);
  useEffect(() => {
    pausedRef.current = paused;
  }, [paused]);

  // Bootstrap session cookie → user so presence works on any deep link after refresh.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (!user) {
          const data = await verifyToken();
          if (!cancelled && data) setUser(data);
        }
      } catch {
        /* stay logged out */
      } finally {
        if (!cancelled) setAuthReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, verifyToken, setUser]);

  const refreshTags = useCallback(async () => {
    if (!user) {
      setTags([]);
      return [];
    }
    try {
      const list = await fetchBleTags({active: true});
      const next = Array.isArray(list) ? list : [];
      setTags(next);
      return next;
    } catch (err) {
      console.warn("BLE session tags refresh failed:", err);
      return tagsRef.current;
    }
  }, [user]);

  useEffect(() => {
    if (!user) {
      setTags([]);
      return undefined;
    }
    void refreshTags();
    const timer = setInterval(() => void refreshTags(), TAG_REFRESH_MS);
    return () => clearInterval(timer);
  }, [user, refreshTags]);

  const stopScan = useCallback(() => {
    if (stopScanRef.current) {
      stopScanRef.current();
      stopScanRef.current = null;
    }
    if (gpsTimerRef.current) {
      clearInterval(gpsTimerRef.current);
      gpsTimerRef.current = null;
    }
    setMode("idle");
  }, []);

  const refreshGps = useCallback(async () => {
    const result = await getPhoneGps();
    if (result.error) {
      gpsRef.current = null;
      return null;
    }
    gpsRef.current = result;
    return result;
  }, []);

  const persistSighting = useCallback(async (device) => {
    const tag = matchDeviceToTrackableTag(device, tagsRef.current);
    if (!tag) return;
    const now = Date.now();
    const throttleMs = throttleMsForTag(tag, DEFAULT_POSICION_INTERVALO_SEG);
    if (!shouldPostSighting({bleId: tag.bleId, now, lastPostById: lastPostRef.current, throttleMs})) {
      return;
    }
    lastPostRef.current[tag.bleId] = now;
    const payload = buildSightingPayload({
      device,
      tag,
      gps: gpsRef.current,
      createEvent: false,
    });
    if (!payload) return;
    try {
      await createBleSighting(payload);
      setLastSightingAt(payload.seenAt);
      setStatus(
        payload.lat != null
          ? `Sesión BLE activa · última detección ${tag.label || tag.bleId}`
          : `Tag detectado (${tag.label || tag.bleId}) sin GPS — permite ubicación`,
      );
    } catch (err) {
      delete lastPostRef.current[tag.bleId];
      console.warn("Session BLE sighting failed:", err);
    }
  }, []);

  const start = useCallback(
    async ({fromUser = false} = {}) => {
      if (!support.canLeScan) {
        setError("Web Bluetooth LE scan no disponible (usa Chrome Android + HTTPS).");
        setNeedsGesture(false);
        return false;
      }
      if (startingRef.current) return false;
      if (optedOutRef.current) return false;
      if (pausedRef.current) return false;

      const trackable = selectTrackableTags(tagsRef.current);
      if (!trackable.length) {
        setStatus("No hay tags vinculados a bitácoras para detectar.");
        return false;
      }

      startingRef.current = true;
      setError("");
      stopScan();
      try {
        setStatus("Iniciando detección BLE de sesión…");
        await refreshGps();
        const stop = await startLeScan((device) => {
          void persistSighting(device);
        });
        stopScanRef.current = stop;
        setMode("le");
        setNeedsGesture(false);
        setOptedOut(false);
        setSessionPresenceOptOut(false);
        gpsTimerRef.current = setInterval(() => {
          void refreshGps();
        }, DEFAULT_POSICION_INTERVALO_SEG * 1000);
        setStatus(
          "Detección BLE activa en toda la sesión Intacsep (teléfono desbloqueado).",
        );
        return true;
      } catch (err) {
        setMode("idle");
        const needsTap = !fromUser || isGestureRequiredError(err);
        setNeedsGesture(needsTap);
        setError(needsTap ? "" : err?.message || "No se pudo iniciar el escaneo BLE.");
        setStatus(
          needsTap
            ? "Toca la pantalla una vez para activar la detección BLE automática."
            : "",
        );
        return false;
      } finally {
        startingRef.current = false;
      }
    },
    [persistSighting, refreshGps, stopScan, support.canLeScan],
  );

  startRef.current = start;

  const stop = useCallback(() => {
    setOptedOut(true);
    setSessionPresenceOptOut(true);
    setNeedsGesture(false);
    stopScan();
    setStatus("Detección BLE de sesión detenida.");
    setError("");
  }, [stopScan]);

  const pause = useCallback(() => {
    setPaused(true);
    stopScan();
    setStatus("Detección BLE pausada (vinculación / otro escaneo).");
  }, [stopScan]);

  const resume = useCallback(() => {
    setPaused(false);
    if (!optedOutRef.current) {
      void startRef.current?.({fromUser: false});
    }
  }, []);

  // Auto-try when logged in with trackable tags (may need a later tap).
  useEffect(() => {
    if (!authReady) return undefined;
    if (!intent.shouldRun) {
      if (!loggedIn || optedOut) stopScan();
      return undefined;
    }
    if (mode === "le" || startingRef.current) return undefined;
    void startRef.current?.({fromUser: false});
    return undefined;
  }, [authReady, intent.shouldRun, intent.reason, loggedIn, optedOut, trackableCount, mode, stopScan]);

  // First tap anywhere while logged in satisfies Chrome's user-gesture rule.
  useEffect(() => {
    if (!intent.shouldRun || mode === "le") return undefined;
    const onGesture = () => {
      if (optedOutRef.current || pausedRef.current || startingRef.current) return;
      if (stopScanRef.current) return;
      void startRef.current?.({fromUser: true});
    };
    document.addEventListener("pointerdown", onGesture, true);
    document.addEventListener("keydown", onGesture, true);
    return () => {
      document.removeEventListener("pointerdown", onGesture, true);
      document.removeEventListener("keydown", onGesture, true);
    };
  }, [intent.shouldRun, mode, needsGesture]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (!intent.shouldRun || optedOutRef.current || pausedRef.current) return;
      if (stopScanRef.current || startingRef.current) return;
      void startRef.current?.({fromUser: false});
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", onVisible);
    };
  }, [intent.shouldRun]);

  // Tear down when logged out.
  useEffect(() => {
    if (loggedIn) return undefined;
    stopScan();
    setNeedsGesture(false);
    setStatus("");
    setError("");
    return undefined;
  }, [loggedIn, stopScan]);

  useEffect(
    () => () => {
      stopScan();
    },
    [stopScan],
  );

  const value = useMemo(
    () => ({
      enabled: true,
      loggedIn,
      mode,
      needsGesture,
      optedOut,
      paused,
      status,
      error,
      trackableCount,
      canLeScan: !!support.canLeScan,
      lastSightingAt,
      intent,
      start,
      stop,
      pause,
      resume,
      refreshTags,
    }),
    [
      loggedIn,
      mode,
      needsGesture,
      optedOut,
      paused,
      status,
      error,
      trackableCount,
      support.canLeScan,
      lastSightingAt,
      intent,
      start,
      stop,
      pause,
      resume,
      refreshTags,
    ],
  );

  return (
    <BlePresenceContext.Provider value={value}>
      {children}
      {loggedIn && needsGesture && intent.shouldRun && mode !== "le" && (
        <div className="ble-session-banner" role="status">
          <strong>BLE:</strong> toca la pantalla para activar detección automática de tags
          vinculados (Chrome). Sigue en cualquier página mientras estés en sesión.
          <button type="button" className="ble-session-banner__btn" onClick={() => void start({fromUser: true})}>
            Activar
          </button>
        </div>
      )}
      {loggedIn && mode === "le" && (
        <div className="ble-session-banner ble-session-banner--active" role="status">
          <span>{status || "Detección BLE de sesión activa"}</span>
          <button type="button" className="ble-session-banner__btn" onClick={stop}>
            Detener
          </button>
        </div>
      )}
    </BlePresenceContext.Provider>
  );
};

BlePresenceProvider.propTypes = {
  children: PropTypes.node.isRequired,
};

export {BlePresenceProvider, BlePresenceContext};

export const useBlePresence = () => {
  const ctx = useContext(BlePresenceContext);
  if (ctx === undefined) {
    return {
      enabled: false,
      loggedIn: false,
      mode: "idle",
      needsGesture: false,
      optedOut: false,
      paused: false,
      status: "",
      error: "",
      trackableCount: 0,
      canLeScan: false,
      lastSightingAt: null,
      intent: {shouldRun: false, reason: "no_provider"},
      start: async () => false,
      stop: () => {},
      pause: () => {},
      resume: () => {},
      refreshTags: async () => [],
    };
  }
  return ctx;
};
