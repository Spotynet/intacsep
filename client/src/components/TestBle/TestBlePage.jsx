import {useEffect, useMemo, useRef, useState} from "react";
import Sidebar from "../Sidebar";
import PageHeader from "../PageHeader";
import CellBadge from "../CellBadge";
import {TextInput} from "../TextInput";
import {useAuth} from "../../context/AuthContext";
import {useSidebar} from "../../context/SidebarContext";
import {useNavigate} from "react-router-dom";
import {
  clearBleSightings,
  createBleSighting,
  deleteBleTag,
  fetchBleSightings,
  fetchBleTags,
  upsertBleTag,
} from "../../utils/api";
import {
  createMockScanTick,
  getBluetoothSupport,
  getPhoneGps,
  pickBluetoothDevice,
  startLeScan,
} from "./bleScan";

const NEAR_RSSI = -70;
const SIGHTING_TTL_MS = 2 * 60 * 1000;
/** Min gap between DB writes per tag during continuous scan. */
const SIGHTING_POST_THROTTLE_MS = 5000;

const formatTime = (iso) => {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
};

const formatCoords = (lat, lng, accuracy) => {
  if (lat == null || lng == null) return "—";
  const acc = accuracy != null ? ` (±${Math.round(accuracy)} m)` : "";
  return `${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}${acc}`;
};

const normalizeTag = (tag) => ({
  ...tag,
  registeredAt: tag.registeredAt || tag.createdAt || null,
});

const normalizeSighting = (s) => ({
  ...s,
  seenAt: s.seenAt || s.createdAt || null,
});

const TestBlePage = () => {
  const {user, verifyToken, setUser} = useAuth();
  const {isSidebarCollapsed, setIsMobileSidebarOpen} = useSidebar();
  const navigate = useNavigate();

  const support = useMemo(() => getBluetoothSupport(), []);
  const [registry, setRegistry] = useState([]);
  const [sightings, setSightings] = useState([]);
  const [loadingDb, setLoadingDb] = useState(true);
  const [nearby, setNearby] = useState({});
  const [gps, setGps] = useState(null);
  const [gpsError, setGpsError] = useState(null);
  const [scanMode, setScanMode] = useState("idle"); // idle | le | mock
  const [statusMsg, setStatusMsg] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  const [selectedBleId, setSelectedBleId] = useState("");
  const [label, setLabel] = useState("");
  const [placa, setPlaca] = useState("");
  const [transporteId, setTransporteId] = useState("");
  const [manualBleId, setManualBleId] = useState("");

  const stopScanRef = useRef(null);
  const mockTimerRef = useRef(null);
  const gpsRef = useRef(null);
  const registryRef = useRef(registry);
  const lastPostRef = useRef({});

  const loadFromDb = async () => {
    setLoadingDb(true);
    try {
      const [tags, rows] = await Promise.all([
        fetchBleTags(),
        fetchBleSightings({limit: 100}),
      ]);
      setRegistry((tags || []).map(normalizeTag));
      setSightings((rows || []).map(normalizeSighting));
    } catch (err) {
      setErrorMsg(err?.message || "No se pudo cargar datos BLE desde la DB.");
    } finally {
      setLoadingDb(false);
    }
  };

  useEffect(() => {
    const init = async () => {
      try {
        const data = await verifyToken();
        setUser(data);
        await loadFromDb();
      } catch {
        navigate("/login");
      }
    };
    init();
    return () => {
      stopAllScans();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    gpsRef.current = gps;
  }, [gps]);

  useEffect(() => {
    registryRef.current = registry;
  }, [registry]);

  const registryById = useMemo(() => {
    const map = {};
    for (const t of registry) map[t.bleId] = t;
    return map;
  }, [registry]);

  const nearbyList = useMemo(() => {
    return Object.values(nearby).sort((a, b) => {
      const ar = a.rssi ?? -999;
      const br = b.rssi ?? -999;
      return br - ar;
    });
  }, [nearby]);

  const presenceRows = useMemo(() => {
    const cutoff = Date.now() - SIGHTING_TTL_MS;
    const latest = {};
    for (const s of sightings) {
      if (!registryById[s.bleId]) continue;
      if (!latest[s.bleId]) latest[s.bleId] = s;
    }
    return Object.values(latest)
      .filter((s) => new Date(s.seenAt).getTime() >= cutoff)
      .sort((a, b) => new Date(b.seenAt) - new Date(a.seenAt));
  }, [sightings, registryById]);

  const stopAllScans = () => {
    if (stopScanRef.current) {
      stopScanRef.current();
      stopScanRef.current = null;
    }
    if (mockTimerRef.current) {
      clearInterval(mockTimerRef.current);
      mockTimerRef.current = null;
    }
    setScanMode("idle");
  };

  const persistSighting = async (sighting) => {
    const key = sighting.bleId;
    const now = Date.now();
    const last = lastPostRef.current[key] || 0;
    if (now - last < SIGHTING_POST_THROTTLE_MS) {
      setSightings((prev) => [sighting, ...prev].slice(0, 100));
      return;
    }
    lastPostRef.current[key] = now;

    setSightings((prev) => [sighting, ...prev].slice(0, 100));
    try {
      const saved = await createBleSighting(sighting);
      setSightings((prev) => {
        const normalized = normalizeSighting(saved);
        const withoutOptimistic = prev.filter(
          (s) => !(s.bleId === sighting.bleId && s.seenAt === sighting.seenAt && !s._id),
        );
        return [normalized, ...withoutOptimistic].slice(0, 100);
      });
    } catch (err) {
      console.error("BLE sighting save failed:", err);
      setErrorMsg(err?.message || "Error al guardar detección en DB.");
    }
  };

  const ingestDevices = (devices, {recordSightings = true} = {}) => {
    const nowIso = new Date().toISOString();
    setNearby((prev) => {
      const next = {...prev};
      for (const d of devices) {
        next[d.bleId] = {...d, seenAt: d.seenAt || nowIso};
      }
      return next;
    });

    if (!recordSightings) return;

    const registered = {};
    for (const t of registryRef.current) registered[t.bleId] = true;

    const currentGps = gpsRef.current;
    for (const d of devices) {
      if (!registered[d.bleId]) continue;
      const sighting = {
        bleId: d.bleId,
        rssi: d.rssi,
        lat: currentGps?.lat ?? null,
        lng: currentGps?.lng ?? null,
        accuracy: currentGps?.accuracy ?? null,
        seenAt: d.seenAt || nowIso,
        source: d.source || "phone",
      };
      void persistSighting(sighting);
    }
  };

  const handleRefreshGps = async () => {
    setGpsError(null);
    setStatusMsg("Obteniendo GPS…");
    const result = await getPhoneGps();
    if (result.error) {
      setGps(null);
      setGpsError(result.error);
      setStatusMsg("");
      return;
    }
    setGps(result);
    setStatusMsg("GPS actualizado.");
  };

  const handlePickDevice = async () => {
    setErrorMsg("");
    try {
      setStatusMsg("Abriendo selector Bluetooth…");
      const device = await pickBluetoothDevice();
      ingestDevices([device], {recordSightings: true});
      setSelectedBleId(device.bleId);
      if (!label) setLabel(device.name || "");
      setStatusMsg(`Dispositivo elegido: ${device.name || device.bleId}`);
    } catch (err) {
      if (err?.name === "NotFoundError") {
        setStatusMsg("Selección cancelada.");
      } else {
        setErrorMsg(err?.message || "No se pudo elegir el dispositivo.");
        setStatusMsg("");
      }
    }
  };

  const handleStartLeScan = async () => {
    setErrorMsg("");
    stopAllScans();
    try {
      setStatusMsg("Iniciando escaneo LE…");
      await handleRefreshGps();
      const stop = await startLeScan((device) => ingestDevices([device]));
      stopScanRef.current = stop;
      setScanMode("le");
      setStatusMsg("Escaneando anuncios BLE… Acerca el tag al teléfono.");
    } catch (err) {
      setErrorMsg(
        err?.message ||
          "Escaneo LE no disponible. Usa «Elegir dispositivo» o «Simular» (Chrome Android recomendado).",
      );
      setStatusMsg("");
      setScanMode("idle");
    }
  };

  const handleStartMock = async () => {
    setErrorMsg("");
    stopAllScans();
    setStatusMsg("Simulación activa (tags mock) — detecciones se guardan en DB.");
    setScanMode("mock");
    if (!gps) await handleRefreshGps();
    const tick = () => ingestDevices(createMockScanTick());
    tick();
    mockTimerRef.current = setInterval(tick, 2500);
  };

  const handleStopScan = () => {
    stopAllScans();
    setStatusMsg("Escaneo detenido.");
  };

  const handleSelectNearby = (device) => {
    setSelectedBleId(device.bleId);
    setManualBleId("");
    if (!label) setLabel(device.name || "");
  };

  const effectiveBleId = (manualBleId.trim() || selectedBleId).trim();

  const handleRegister = async () => {
    setErrorMsg("");
    if (!effectiveBleId) {
      setErrorMsg("Escanea o elige un tag, o pega el ID manualmente.");
      return;
    }
    if (!label.trim()) {
      setErrorMsg("La etiqueta es obligatoria.");
      return;
    }
    const nearbyHit = nearby[effectiveBleId];
    try {
      setStatusMsg("Guardando tag en DB…");
      const saved = await upsertBleTag({
        bleId: effectiveBleId,
        label: label.trim(),
        placa: placa.trim() || null,
        transporteId: transporteId.trim() || null,
        name: nearbyHit?.name || null,
      });
      const normalized = normalizeTag(saved);
      setRegistry((prev) => {
        const rest = prev.filter((t) => t.bleId !== normalized.bleId);
        return [normalized, ...rest];
      });
      setStatusMsg(`Registrado en DB: ${normalized.label}`);
      setLabel("");
      setPlaca("");
      setTransporteId("");
      setManualBleId("");
      setSelectedBleId("");
    } catch (err) {
      setErrorMsg(err?.message || "Error al registrar tag.");
      setStatusMsg("");
    }
  };

  const handleUnregister = async (bleId) => {
    setErrorMsg("");
    try {
      await deleteBleTag(bleId);
      setRegistry((prev) => prev.filter((t) => t.bleId !== bleId));
      setStatusMsg("Tag eliminado de la DB.");
    } catch (err) {
      setErrorMsg(err?.message || "Error al desvincular tag.");
    }
  };

  const handleClearSightings = async () => {
    setErrorMsg("");
    try {
      await clearBleSightings();
      setSightings([]);
      lastPostRef.current = {};
      setStatusMsg("Historial de detecciones borrado en DB.");
    } catch (err) {
      setErrorMsg(err?.message || "Error al limpiar historial.");
    }
  };

  return (
    <section id="testBlePage" className="settings-page">
      <div className="w-100 d-flex">
        <div className="sidebar-wrapper">
          <Sidebar />
        </div>
        <div className={`content-wrapper ${isSidebarCollapsed ? "sidebar-collapsed" : ""}`}>
          <PageHeader
            title="Test BLE"
            onToggleSidebar={() => setIsMobileSidebarOpen(true)}
          />

          <div className="content-area">
            <div className="ble-test">
              <div className="ble-test__banner">
                <strong>¿Cómo obtengo el ID del tag?</strong> Acerca el H8 y usa{" "}
                <em>Elegir dispositivo</em> o <em>Escanear LE</em>. El ID aparece en la lista;
                al registrar se guarda en MongoDB. Las detecciones de tags registrados también
                se persisten (máx. 1 write / tag / 5 s).{" "}
                <span className="text-muted">
                  Escaneo real: Chrome Android + HTTPS. Reinicia el server si acabas de desplegar
                  las rutas nuevas.
                </span>
              </div>

              <div className="ble-test__capabilities">
                <CellBadge
                  label={support.hasApi ? "Web Bluetooth OK" : "Sin Web Bluetooth"}
                  variant={support.hasApi ? "green" : "red"}
                />
                <CellBadge
                  label={support.canLeScan ? "LE Scan OK" : "LE Scan N/A"}
                  variant={support.canLeScan ? "green" : "yellow"}
                />
                <CellBadge
                  label={loadingDb ? "Cargando DB…" : "DB conectada"}
                  variant={loadingDb ? "yellow" : "green"}
                />
                <CellBadge
                  label={
                    scanMode === "idle"
                      ? "Escaneo off"
                      : scanMode === "mock"
                        ? "Simulando"
                        : "Escaneando"
                  }
                  variant={scanMode === "idle" ? "gray" : "blue"}
                />
              </div>

              {(statusMsg || errorMsg || gpsError) && (
                <div className={`ble-test__status ${errorMsg || gpsError ? "is-error" : ""}`}>
                  {errorMsg || gpsError || statusMsg}
                </div>
              )}

              <section className="ble-test__card">
                <div className="ble-test__card-head">
                  <h2>
                    <i className="fa fa-bluetooth-b" /> Escáner
                  </h2>
                  <div className="ble-test__actions">
                    <button
                      type="button"
                      className="ble-btn ble-btn--primary"
                      onClick={handlePickDevice}
                      disabled={!support.canRequestDevice}
                    >
                      Elegir dispositivo
                    </button>
                    <button
                      type="button"
                      className="ble-btn"
                      onClick={handleStartLeScan}
                      disabled={!support.canLeScan || scanMode === "le"}
                    >
                      Escanear LE
                    </button>
                    <button
                      type="button"
                      className="ble-btn"
                      onClick={handleStartMock}
                      disabled={scanMode === "mock"}
                    >
                      Simular
                    </button>
                    <button
                      type="button"
                      className="ble-btn"
                      onClick={handleStopScan}
                      disabled={scanMode === "idle"}
                    >
                      Detener
                    </button>
                    <button type="button" className="ble-btn" onClick={handleRefreshGps}>
                      Obtener GPS
                    </button>
                    <button type="button" className="ble-btn" onClick={loadFromDb}>
                      Recargar DB
                    </button>
                  </div>
                </div>

                <p className="ble-test__meta">
                  GPS teléfono:{" "}
                  {gps ? formatCoords(gps.lat, gps.lng, gps.accuracy) : "aún no obtenido"}
                </p>

                <div className="ble-test__table-wrap">
                  <table className="ble-test__table">
                    <thead>
                      <tr>
                        <th>Nombre</th>
                        <th>ID (registrar este valor)</th>
                        <th>RSSI</th>
                        <th>Estado</th>
                        <th>Visto</th>
                      </tr>
                    </thead>
                    <tbody>
                      {nearbyList.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="ble-test__empty">
                            Sin dispositivos aún. Acerca un tag y escanea, o usa Simular.
                          </td>
                        </tr>
                      ) : (
                        nearbyList.map((d) => {
                          const registered = !!registryById[d.bleId];
                          const near = d.rssi != null && d.rssi >= NEAR_RSSI;
                          const selected = selectedBleId === d.bleId;
                          return (
                            <tr
                              key={d.bleId}
                              className={selected ? "is-selected" : ""}
                              onClick={() => handleSelectNearby(d)}
                            >
                              <td>{d.name || "—"}</td>
                              <td>
                                <code className="ble-test__id">{d.bleId}</code>
                              </td>
                              <td>{d.rssi != null ? `${d.rssi} dBm` : "—"}</td>
                              <td>
                                {registered && (
                                  <CellBadge label="Registrado" variant="green" />
                                )}{" "}
                                {near && <CellBadge label="Cerca" variant="blue" />}
                              </td>
                              <td>{formatTime(d.seenAt)}</td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="ble-test__card">
                <div className="ble-test__card-head">
                  <h2>
                    <i className="fa fa-link" /> Registro en DB
                  </h2>
                </div>
                <p className="ble-test__meta">
                  Colección <code>bletags</code> — upsert por <code>bleId</code>.
                </p>

                <div className="ble-test__form">
                  <TextInput
                    label="ID del tag"
                    placeholder="Se llena al elegir/escanear, o pégalo aquí"
                    value={manualBleId || selectedBleId}
                    onChange={(e) => {
                      setManualBleId(e.target.value);
                      setSelectedBleId("");
                    }}
                  />
                  <TextInput
                    label="Etiqueta *"
                    placeholder="Tarima 12 / Remolque XYZ"
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                  />
                  <TextInput
                    label="Placa (opcional)"
                    placeholder="ABC-123-D"
                    value={placa}
                    onChange={(e) => setPlaca(e.target.value)}
                  />
                  <TextInput
                    label="Transporte ID (opcional)"
                    placeholder="internalId o id de bitácora"
                    value={transporteId}
                    onChange={(e) => setTransporteId(e.target.value)}
                  />
                </div>

                <div className="ble-test__actions">
                  <button type="button" className="ble-btn ble-btn--primary" onClick={handleRegister}>
                    Registrar tag
                  </button>
                </div>

                <div className="ble-test__table-wrap" style={{marginTop: 16}}>
                  <table className="ble-test__table">
                    <thead>
                      <tr>
                        <th>Etiqueta</th>
                        <th>ID</th>
                        <th>Placa</th>
                        <th>Transporte</th>
                        <th>Registrado</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {registry.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="ble-test__empty">
                            {loadingDb ? "Cargando…" : "Ningún tag en DB todavía."}
                          </td>
                        </tr>
                      ) : (
                        registry.map((t) => (
                          <tr key={t.bleId}>
                            <td>{t.label}</td>
                            <td>
                              <code className="ble-test__id">{t.bleId}</code>
                            </td>
                            <td>{t.placa || "—"}</td>
                            <td>{t.transporteId || "—"}</td>
                            <td>{formatTime(t.registeredAt)}</td>
                            <td>
                              <button
                                type="button"
                                className="ble-btn ble-btn--danger ble-btn--sm"
                                onClick={() => handleUnregister(t.bleId)}
                              >
                                Desvincular
                              </button>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </section>

              <section className="ble-test__card">
                <div className="ble-test__card-head">
                  <h2>
                    <i className="fa fa-map-marker" /> Presencia / reportes (DB)
                  </h2>
                  <div className="ble-test__actions">
                    <button type="button" className="ble-btn ble-btn--sm" onClick={handleClearSightings}>
                      Limpiar historial DB
                    </button>
                  </div>
                </div>
                <p className="ble-test__meta">
                  Colección <code>blesightings</code>. Presencia = vistos en los últimos 2 min.
                  RSSI ≥ {NEAR_RSSI} dBm = cerca.
                </p>

                <h3 className="ble-test__subhead">Presencia actual</h3>
                <div className="ble-test__table-wrap">
                  <table className="ble-test__table">
                    <thead>
                      <tr>
                        <th>Etiqueta</th>
                        <th>RSSI</th>
                        <th>GPS</th>
                        <th>Última vez</th>
                      </tr>
                    </thead>
                    <tbody>
                      {presenceRows.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="ble-test__empty">
                            Registra un tag y vuelve a escanearlo cerca del teléfono.
                          </td>
                        </tr>
                      ) : (
                        presenceRows.map((s) => {
                          const tag = registryById[s.bleId];
                          const near = s.rssi != null && s.rssi >= NEAR_RSSI;
                          return (
                            <tr key={s.bleId}>
                              <td>
                                {tag?.label || s.label || s.bleId}{" "}
                                {near && <CellBadge label="Cerca" variant="blue" />}
                              </td>
                              <td>{s.rssi != null ? `${s.rssi} dBm` : "—"}</td>
                              <td>{formatCoords(s.lat, s.lng, s.accuracy)}</td>
                              <td>{formatTime(s.seenAt)}</td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>

                <h3 className="ble-test__subhead">Historial (últimos {sightings.length})</h3>
                <div className="ble-test__table-wrap ble-test__table-wrap--tall">
                  <table className="ble-test__table">
                    <thead>
                      <tr>
                        <th>Cuándo</th>
                        <th>Etiqueta</th>
                        <th>ID</th>
                        <th>RSSI</th>
                        <th>GPS</th>
                        <th>Fuente</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sightings.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="ble-test__empty">
                            Sin detecciones en DB.
                          </td>
                        </tr>
                      ) : (
                        sightings.slice(0, 50).map((s, idx) => (
                          <tr key={s._id || `${s.bleId}-${s.seenAt}-${idx}`}>
                            <td>{formatTime(s.seenAt)}</td>
                            <td>{registryById[s.bleId]?.label || s.label || "—"}</td>
                            <td>
                              <code className="ble-test__id">{s.bleId}</code>
                            </td>
                            <td>{s.rssi != null ? `${s.rssi} dBm` : "—"}</td>
                            <td>{formatCoords(s.lat, s.lng, s.accuracy)}</td>
                            <td>{s.source || "—"}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
};

export default TestBlePage;
