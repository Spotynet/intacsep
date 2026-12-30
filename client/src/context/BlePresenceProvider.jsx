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
import {
  bindBleTagRadio,
  createBleSighting,
  fetchBleTags,
  fetchPendingBleLocateRequests,
} from "../utils/api";
import {getBluetoothSupport, getPhoneGps, startLeScan, watchPhoneGps} from "../components/BleIntacsep/bleScan";
import {findAdvertisementForMac, isLikelyIntacsepBeacon, suggestClosestBeacon} from "../components/BleIntacsep/bleMac";
import {
  buildSightingPayload,
  computePresenceIntent,
  DEFAULT_POSICION_INTERVALO_SEG,
  findRegisteredTag,
  isGestureRequiredError,
  isSessionPresenceOptedOut,
  macForTag,
  matchDeviceToRegisteredTag,
  matchDeviceToTrackableTag,
  MIN_THROTTLE_MS,
  radioIdsFromDevice,
  selectTrackableTags,
  setSessionPresenceOptOut,
  shouldPostSighting,
} from "../components/BleIntacsep/blePresenceLogic";

const BLE_PRESENCE_CONTEXT_KEY = "__intacsepBlePresenceContext";
const BlePresenceContext = globalThis[BLE_PRESENCE_CONTEXT_KEY] || createContext(undefined);
globalThis[BLE_PRESENCE_CONTEXT_KEY] = BlePresenceContext;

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
  const learnedRadioRef = useRef({});
  const nearbyBeaconsRef = useRef(new Map());
  const liveLocateIdsRef = useRef(new Set());
  const bindingRef = useRef(false);
  const preferredBindIdRef = useRef("");
  const stopGpsWatchRef = useRef(null);
  const startingRef = useRef(false);
  const startPromiseRef = useRef(null);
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
    if (stopGpsWatchRef.current) {
      stopGpsWatchRef.current();
      stopGpsWatchRef.current = null;
    }
    setMode("idle");
  }, []);

  const tagsForMatch = useCallback(() => (
    (tagsRef.current || []).map((tag) => ({
      ...tag,
      radioIds: [...new Set([...(tag.radioIds || []), ...(learnedRadioRef.current[tag.bleId] || [])])],
    }))
  ), []);

  const rememberNearbyBeacon = useCallback((device) => {
    if (!isLikelyIntacsepBeacon(device)) return;
    const key = String(device.bleId || device.deviceId || "");
    if (!key) return;
    nearbyBeaconsRef.current.set(key, {...device, heardAt: Date.now()});
  }, []);

  const recentBeacons = useCallback(() => {
    const cutoff = Date.now() - 20000;
    const fresh = [];
    for (const [key, device] of nearbyBeaconsRef.current.entries()) {
      if ((device.heardAt || 0) < cutoff) nearbyBeaconsRef.current.delete(key);
      else fresh.push(device);
    }
    return fresh;
  }, []);

  const rememberRadio = useCallback(async (tag, device) => {
    const ids = radioIdsFromDevice(device);
    if (!tag?.bleId || !ids.length) return;
    const known = new Set([...(tag.radioIds || []), ...(learnedRadioRef.current[tag.bleId] || [])]);
    const missing = ids.filter((id) => !known.has(id));
    learnedRadioRef.current[tag.bleId] = [...known, ...missing];
    if (!missing.length) return;
    try {
      await bindBleTagRadio(tag.bleId, ids, device.name || null);
    } catch (err) {
      console.warn("BLE radio bind failed:", err);
    }
  }, []);

  const bindSoleUnboundTag = useCallback(async () => {
    const tags = tagsForMatch();
    const trackable = selectTrackableTags(tags);
    const preferred = trackable.find(
      (tag) => String(tag.bleId) === preferredBindIdRef.current && !(tag.radioIds || []).length,
    );
    const unbound = preferred
      ? [preferred]
      : trackable.filter((tag) => !(tag.radioIds || []).length);
    if (unbound.length !== 1) return null;
    const claimed = new Set(trackable.flatMap((tag) => tag.radioIds || []));
    const candidates = recentBeacons().filter(
      (device) => !radioIdsFromDevice(device).some((id) => claimed.has(id)),
    );
    const closest = suggestClosestBeacon(candidates);
    if (!closest) return null;
    await rememberRadio(unbound[0], closest);
    return {tag: unbound[0], device: closest};
  }, [recentBeacons, rememberRadio, tagsForMatch]);

  const refreshGps = useCallback(async () => {
    const result = await getPhoneGps();
    if (result.error) {
      gpsRef.current = null;
      return result;
    }
    gpsRef.current = result;
    return result;
  }, []);

  const locateWaitersRef = useRef([]);

  const notifyLocateWaiters = useCallback((device) => {
    if (locateWaitersRef.current.length === 0) return;
    const tags = tagsForMatch();
    const matched = [];
    locateWaitersRef.current = locateWaitersRef.current.filter((waiter) => {
      const tag = findRegisteredTag(waiter.bleId, tags);
      // Match this tag by its registered MAC, the same hints first registration uses.
      if (!tag || !matchDeviceToRegisteredTag(device, [tag])) return true;
      matched.push({waiter, tag});
      return false;
    });
    matched.forEach(({waiter, tag}) => waiter.resolve({device, tag}));
  }, [tagsForMatch]);

  const persistSighting = useCallback(async (device, {force = false, registeredOnly = false, tag: forcedTag = null} = {}) => {
    const tags = tagsForMatch();
    let tag = forcedTag;
    if (!tag) {
      tag = registeredOnly
        ? matchDeviceToRegisteredTag(device, tags)
        : matchDeviceToTrackableTag(device, tags);
    }
    if (!tag && !registeredOnly) {
      const live = tags.filter((item) => liveLocateIdsRef.current.has(String(item.bleId)));
      tag = matchDeviceToRegisteredTag(device, live);
    }
    if (!tag) return null;
    const now = Date.now();
    // While the phone keeps reading the tag, save a fresh position every few seconds.
    const throttleMs = MIN_THROTTLE_MS;
    if (!force && !shouldPostSighting({bleId: tag.bleId, now, lastPostById: lastPostRef.current, throttleMs})) {
      return null;
    }
    lastPostRef.current[tag.bleId] = now;
    const payload = buildSightingPayload({
      device,
      tag,
      gps: gpsRef.current,
      createEvent: false,
    });
    if (!payload) return null;
    try {
      await createBleSighting(payload);
      setLastSightingAt(payload.seenAt);
      setStatus(
        payload.lat != null
          ? `Sesión BLE activa · última detección ${tag.label || tag.bleId}`
          : `Tag detectado (${tag.label || tag.bleId}) sin GPS — permite ubicación`,
      );
      return payload;
    } catch (err) {
      delete lastPostRef.current[tag.bleId];
      console.warn("Session BLE sighting failed:", err);
      throw err;
    }
  }, [tagsForMatch]);

  const start = useCallback(
    async ({fromUser = false, scanFirst = false, allowEmpty = false} = {}) => {
      if (!support.canLeScan) {
        setError("Web Bluetooth LE scan no disponible (usa Chrome Android + HTTPS).");
        setNeedsGesture(false);
        return false;
      }
      // A locate tap and the session gesture can arrive together. Both must share one scan start.
      if (startPromiseRef.current) return startPromiseRef.current;
      if (optedOutRef.current) return false;
      if (pausedRef.current) return false;

      const trackable = selectTrackableTags(tagsRef.current);
      if (!trackable.length && !allowEmpty) {
        setStatus("No hay tags vinculados a bitácoras para detectar.");
        return false;
      }

      startingRef.current = true;
      const run = (async () => {
        setError("");
        stopScan();
        try {
          setStatus("Iniciando detección BLE de sesión…");
          const onDevice = (device) => {
            rememberNearbyBeacon(device);
            const matched = matchDeviceToTrackableTag(device, tagsForMatch())
              || matchDeviceToRegisteredTag(
                device,
                tagsForMatch().filter((tag) => liveLocateIdsRef.current.has(String(tag.bleId))),
              );
            if (matched) {
              void rememberRadio(matched, device);
              void persistSighting(device).catch(() => {});
              notifyLocateWaiters(device);
              return;
            }
            if (bindingRef.current) return;
            bindingRef.current = true;
            void bindSoleUnboundTag()
              .then((bound) => {
                if (!bound) return;
                void persistSighting(bound.device, {tag: bound.tag}).catch(() => {});
                notifyLocateWaiters(bound.device);
              })
              .finally(() => {
                bindingRef.current = false;
              });
          };
          // A tap must open the LE scan before GPS. Waiting on GPS first drops Chrome's user gesture.
          if (!fromUser && !scanFirst) await refreshGps();
          const stop = await startLeScan(onDevice);
          void refreshGps();
          stopScanRef.current = stop;
          stopGpsWatchRef.current = watchPhoneGps((fix) => {
            gpsRef.current = fix;
          });
          setMode("le");
          setNeedsGesture(false);
          setOptedOut(false);
          setSessionPresenceOptOut(false);
          gpsTimerRef.current = setInterval(() => {
            void refreshGps();
          }, MIN_THROTTLE_MS);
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
          startPromiseRef.current = null;
        }
      })();
      startPromiseRef.current = run;
      return run;
    },
    [bindSoleUnboundTag, notifyLocateWaiters, persistSighting, refreshGps, rememberNearbyBeacon, rememberRadio, stopScan, support.canLeScan, tagsForMatch],
  );

  const preferTag = useCallback((bleId) => {
    preferredBindIdRef.current = String(bleId || "");
  }, []);

  const remoteLocateRef = useRef(new Set());

  const locateTag = useCallback(
    async (bleId, {timeoutMs = 12000} = {}) => {
      const wanted = String(bleId || "");
      if (!wanted) {
        return {ok: false, code: "missing", message: "No hay tag para detectar."};
      }
      if (!support.canLeScan) {
        return {
          ok: false,
          code: "unsupported",
          message: "La detección BLE requiere Chrome en Android con HTTPS.",
        };
      }

      if (optedOutRef.current) {
        optedOutRef.current = false;
        setOptedOut(false);
        setSessionPresenceOptOut(false);
      }
      if (pausedRef.current) {
        pausedRef.current = false;
        setPaused(false);
      }

      // Open the scan before any network wait so this tap can still start Bluetooth.
      if (!stopScanRef.current) {
        const started = await start({fromUser: true, scanFirst: true, allowEmpty: true});
        if (!started) {
          return {
            ok: false,
            code: "scan",
            message: "No se pudo iniciar la detección BLE. Toca de nuevo si Chrome lo pide.",
          };
        }
      }

      const wantedTag = findRegisteredTag(wanted, tagsForMatch());
      const canonical = String(wantedTag?.bleId || wanted);
      liveLocateIdsRef.current.add(canonical);
      const seenPromise = new Promise((resolve) => {
        const waiter = {bleId: canonical, resolve: null};
        const timer = window.setTimeout(() => {
          locateWaitersRef.current = locateWaitersRef.current.filter((item) => item !== waiter);
          resolve(null);
        }, timeoutMs);
        waiter.resolve = (value) => {
          window.clearTimeout(timer);
          resolve(value);
        };
        locateWaitersRef.current.push(waiter);
      });
      void refreshTags();
      const gpsPromise = refreshGps();
      const seen = await seenPromise;
      const gps = await gpsPromise;

      let sighting = seen;
      const locatedTag = findRegisteredTag(canonical, tagsForMatch()) || wantedTag;
      if (!sighting && locatedTag) {
        const macHit = findAdvertisementForMac(recentBeacons(), macForTag(locatedTag));
        if (macHit) {
          await rememberRadio(locatedTag, macHit);
          sighting = {device: macHit, tag: locatedTag};
        }
      }
      if (!sighting) {
        const claimed = new Set(
          tagsForMatch()
            .filter((tag) => String(tag.bleId) !== canonical)
            .flatMap((tag) => tag.radioIds || []),
        );
        const candidates = recentBeacons().filter(
          (device) => !radioIdsFromDevice(device).some((id) => claimed.has(id)),
        );
        // First registration uses this only after the printed MAC is absent from nearby ads.
        const closest = suggestClosestBeacon(candidates);
        if (locatedTag && closest) {
          await rememberRadio(locatedTag, closest);
          sighting = {device: closest, tag: locatedTag};
        }
      }

      if (!sighting) {
        return {
          ok: false,
          code: "not_found",
          message: "No se detectó el tag cerca. Acerca el teléfono e inténtalo de nuevo.",
        };
      }

      try {
        const saved = await persistSighting(sighting.device, {
          force: true,
          registeredOnly: true,
          tag: sighting.tag,
        });
        if (!saved) {
          return {
            ok: false,
            code: "save_failed",
            message: "No se pudo guardar la detección.",
          };
        }
        const hasGps = typeof saved.lat === "number" && typeof saved.lng === "number";
        return {
          ok: true,
          code: hasGps ? "located" : "seen_no_gps",
          lat: saved.lat ?? null,
          lng: saved.lng ?? null,
          message: hasGps
            ? "Ubicación actualizada con el GPS del teléfono."
            : gps?.error
              ? `Tag detectado, pero sin GPS del teléfono: ${gps.error}`
              : "Tag detectado, pero el teléfono no dio ubicación.",
        };
      } catch (err) {
        return {
          ok: false,
          code: "save_failed",
          message: err?.message || "No se pudo guardar la detección.",
        };
      }
    },
    [persistSighting, recentBeacons, refreshGps, refreshTags, rememberRadio, start, support.canLeScan, tagsForMatch],
  );

  const requestLocate = useCallback(
    async (bleId) => {
      const wanted = String(bleId || "");
      if (!wanted) {
        return {ok: false, code: "missing", message: "No hay tag para detectar."};
      }

      // Same location save as the first bitácora link: current phone GPS for the registered MAC.
      const gpsPromise = getPhoneGps();
      const tagsPromise = refreshTags();
      const [gps, list] = await Promise.all([gpsPromise, tagsPromise]);
      const tag = findRegisteredTag(wanted, list?.length ? list : tagsRef.current);
      if (!tag?.bleId) {
        return {ok: false, code: "missing", message: "No encontré ese tag registrado por su MAC."};
      }
      if (gps?.error || typeof gps?.lat !== "number" || typeof gps?.lng !== "number") {
        return {
          ok: false,
          code: "no_gps",
          message: gps?.error
            ? `No se pudo obtener la ubicación: ${gps.error}`
            : "El teléfono no dio ubicación.",
        };
      }

      const payload = {
        bleId: tag.bleId,
        rssi: null,
        lat: gps.lat,
        lng: gps.lng,
        accuracy: typeof gps.accuracy === "number" ? gps.accuracy : null,
        seenAt: new Date().toISOString(),
        source: "phone",
        label: tag.label || null,
        createEvent: false,
      };
      try {
        await createBleSighting(payload);
        setLastSightingAt(payload.seenAt);
        return {
          ok: true,
          code: "located",
          lat: payload.lat,
          lng: payload.lng,
          message: "Ubicación actualizada con el GPS del teléfono.",
        };
      } catch (err) {
        return {
          ok: false,
          code: "save_failed",
          message: err?.message || "No se pudo guardar la ubicación.",
        };
      }
    },
    [refreshTags],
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
      void startRef.current?.({fromUser: true, scanFirst: true});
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

  // Any open Chrome Android session can fulfill a locate request from another device.
  useEffect(() => {
    if (!loggedIn || !support.canLeScan) return undefined;
    let cancelled = false;

    const poll = async () => {
      if (cancelled || document.visibilityState !== "visible") return;
      try {
        const pending = await fetchPendingBleLocateRequests();
        if (cancelled || !Array.isArray(pending)) return;
        for (const request of pending) {
          const id = String(request?._id || "");
          const bleId = String(request?.bleId || "");
          if (!id || !bleId || remoteLocateRef.current.has(id)) continue;
          remoteLocateRef.current.add(id);
          void locateTag(bleId)
            .catch(() => null)
            .finally(() => {
              remoteLocateRef.current.delete(id);
            });
        }
      } catch (err) {
        console.warn("BLE locate request poll failed:", err);
      }
    };

    void poll();
    const timer = window.setInterval(() => void poll(), 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [loggedIn, locateTag, support.canLeScan]);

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
      preferTag,
      locateTag,
      requestLocate,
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
      preferTag,
      locateTag,
      requestLocate,
    ],
  );

  return (
    <BlePresenceContext.Provider value={value}>
      {children}
      {loggedIn && needsGesture && intent.shouldRun && mode !== "le" && (
        <div className="ble-session-banner" role="status">
          <i className="fa-solid fa-broadcast-tower" aria-hidden="true" />
          <span>Detección BLE</span>
          <button type="button" className="ble-session-banner__btn" onClick={() => void start({fromUser: true})}>
            Activar
          </button>
        </div>
      )}
      {loggedIn && mode === "le" && (
        <div className="ble-session-banner ble-session-banner--active" role="status">
          <i className="fa-solid fa-location-crosshairs" aria-hidden="true" />
          <span>Escaneando</span>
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
      preferTag: () => {},
      locateTag: async () => ({
        ok: false,
        code: "no_provider",
        message: "La detección BLE no está disponible.",
      }),
      requestLocate: async () => ({
        ok: false,
        code: "no_provider",
        message: "La detección BLE no está disponible.",
      }),
    };
  }
  return ctx;
};
