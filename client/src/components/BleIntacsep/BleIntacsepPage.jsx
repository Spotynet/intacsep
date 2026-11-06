import {useEffect, useMemo, useRef, useState} from "react";
import Sidebar from "../Sidebar";
import PageHeader from "../PageHeader";
import CellBadge from "../CellBadge";
import {Select} from "../Select";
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
  fetchClients,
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
const PERM_KEY = "ble_intacsep";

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

const BleIntacsepPage = () => {
  const {user, verifyToken, setUser} = useAuth();
  const {isSidebarCollapsed, setIsMobileSidebarOpen} = useSidebar();
  const navigate = useNavigate();
  const baseUrl = import.meta.env.VITE_BASE_URL;

  const support = useMemo(() => getBluetoothSupport(), []);
  const [roleData, setRoleData] = useState(null);
  const [clients, setClients] = useState([]);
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
  const [folioBle, setFolioBle] = useState("");
  const [cliente, setCliente] = useState("");
  const [manualBleId, setManualBleId] = useState("");

  const stopScanRef = useRef(null);
  const mockTimerRef = useRef(null);
  const gpsRef = useRef(null);
  const registryRef = useRef(registry);
  const clientsByNameRef = useRef({});
  const lastPostRef = useRef({});

  const canCreate = !!roleData?.[PERM_KEY]?.create;
  const canUpdate = !!roleData?.[PERM_KEY]?.update;
  const canDelete = !!roleData?.[PERM_KEY]?.delete;
  const canRegister = canCreate || canUpdate;

  const bleClients = useMemo(
    () => clients.filter((c) => !!c.ble?.enabled),
    [clients],
  );

  const clientOptions = useMemo(
    () =>
      [...bleClients]
        .sort((a, b) => (a.razon_social || "").localeCompare(b.razon_social || ""))
        .map((c) => ({value: c.razon_social, label: c.razon_social})),
    [bleClients],
  );

  const selectedClientBle = useMemo(() => {
    const match = bleClients.find((c) => c.razon_social === cliente);
    const intervalo = Number(match?.ble?.posicionIntervaloSeg);
    return {
      eventosEnabled: !!match?.ble?.eventosEnabled,
      posicionIntervaloSeg:
        Number.isFinite(intervalo) && intervalo >= 5 ? Math.round(intervalo) : 30,
    };
  }, [bleClients, cliente]);

  const clientsByName = useMemo(() => {
    const map = {};
    for (const c of clients) {
      if (c.razon_social) map[c.razon_social] = c;
    }
    return map;
  }, [clients]);

  useEffect(() => {
    clientsByNameRef.current = clientsByName;
  }, [clientsByName]);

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
    if (!user?.role) return;
    fetch(`${baseUrl}/roles/${user.role}`, {credentials: "include"})
      .then((r) => r.json())
      .then(async (role) => {
        if (!role?.[PERM_KEY]?.read) {
          navigate("/");
          return;
        }
        setRoleData(role);
        const list = await fetchClients(role);
        setClients(list || []);
      })
      .catch(() => {});
  }, [user, baseUrl, navigate]);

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

  const throttleMsForTag = (bleId) => {
    const tag = registryRef.current.find((t) => t.bleId === bleId);
    const clientCfg = tag?.cliente ? clientsByNameRef.current[tag.cliente]?.ble : null;
    const intervalo = Number(clientCfg?.posicionIntervaloSeg);
    if (Number.isFinite(intervalo) && intervalo >= 5) return Math.round(intervalo) * 1000;
    return SIGHTING_POST_THROTTLE_MS;
  };

  const persistSighting = async (sighting) => {
    const key = sighting.bleId;
    const now = Date.now();
    const last = lastPostRef.current[key] || 0;
    const throttleMs = throttleMsForTag(key);
    if (now - last < throttleMs) {
      setSightings((prev) => [sighting, ...prev].slice(0, 100));
      return;
    }
    lastPostRef.current[key] = now;

    setSightings((prev) => [sighting, ...prev].slice(0, 100));
    try {
      const tag = registryRef.current.find((t) => t.bleId === sighting.bleId);
      const eventosEnabled = !!clientsByNameRef.current[tag?.cliente]?.ble?.eventosEnabled;
      const saved = await createBleSighting({...sighting, createEvent: eventosEnabled});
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
    const intervalMs = Math.max(5, selectedClientBle.posicionIntervaloSeg || 30) * 1000;
    setStatusMsg(
      `Simulación activa cada ${Math.round(intervalMs / 1000)} s (tags mock) — detecciones se guardan en DB.`,
    );
    setScanMode("mock");
    if (!gps) await handleRefreshGps();
    const tick = () => ingestDevices(createMockScanTick());
    tick();
    mockTimerRef.current = setInterval(tick, intervalMs);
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
    if (!canRegister) {
      setErrorMsg("No tienes permiso para registrar tags BLE.");
      return;
    }
    if (!effectiveBleId) {
      setErrorMsg("Escanea o elige un tag, o pega el ID manualmente.");
      return;
    }
    if (!label.trim()) {
      setErrorMsg("La etiqueta es obligatoria.");
      return;
    }
    if (!cliente) {
      setErrorMsg("Selecciona el cliente al que se asignará el tag.");
      return;
    }
    const nearbyHit = nearby[effectiveBleId];
    const norm = (s) => String(s || "").trim().toUpperCase();
    const clientDoc = clients.find((c) => norm(c.razon_social) === norm(cliente));
    if (!clientDoc?.ble?.enabled) {
      setErrorMsg("El cliente seleccionado no tiene BLE activado.");
      return;
    }
    try {
      setStatusMsg("Guardando tag en inventario…");
      const saved = await upsertBleTag({
        bleId: effectiveBleId,
        label: label.trim(),
        placa: folioBle.trim() || null,
        cliente: norm(clientDoc.razon_social || cliente),
        clienteId: clientDoc?._id || null,
        name: nearbyHit?.name || null,
      });
      const normalized = normalizeTag(saved);
      setRegistry((prev) => {
        const rest = prev.filter((t) => t.bleId !== normalized.bleId);
        return [normalized, ...rest];
      });
      setStatusMsg(`Registrado en inventario: ${normalized.label}`);
      setLabel("");
      setFolioBle("");
      setCliente("");
      setManualBleId("");
      setSelectedBleId("");
    } catch (err) {
      setErrorMsg(err?.message || "Error al registrar tag.");
      setStatusMsg("");
    }
  };

  const handleUnregister = async (bleId) => {
    setErrorMsg("");
    if (!canDelete) {
      setErrorMsg("No tienes permiso para eliminar tags BLE.");
      return;
    }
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
    if (!canDelete) {
      setErrorMsg("No tienes permiso para limpiar el historial BLE.");
      return;
    }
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
    <section id="bleIntacsepPage" className="settings-page">
      <div className="w-100 d-flex">
        <div className="sidebar-wrapper">
          <Sidebar />
        </div>
        <div className={`content-wrapper ${isSidebarCollapsed ? "sidebar-collapsed" : ""}`}>
          <PageHeader
            title="BLE Intacsep"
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
                    <i className="fa fa-warehouse" /> Inventario BLE
                  </h2>
                </div>
                <p className="ble-test__meta">
                  Registro de tags por cliente. Un tag solo puede usarse en bitácoras de su cliente asignado.
                </p>

                {canRegister && (
                  <>
                    <div className="ble-test__form">
                      <Select
                        label="Cliente *"
                        placeholder={
                          clientOptions.length
                            ? "Cliente que podrá usar el tag"
                            : "Ningún cliente con BLE activado"
                        }
                        value={cliente}
                        onChange={(v) => setCliente(v || "")}
                        options={clientOptions}
                      />
                      {cliente && (
                        <p className="ble-test__meta" style={{gridColumn: "1 / -1", margin: 0}}>
                          Intervalo posición: {selectedClientBle.posicionIntervaloSeg} s
                          {" · "}
                          Eventos BLE:{" "}
                          {selectedClientBle.eventosEnabled ? "sí" : "no"}
                        </p>
                      )}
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
                        label="Folio BLE"
                        placeholder="Folio del tag"
                        value={folioBle}
                        onChange={(e) => setFolioBle(e.target.value)}
                      />
                    </div>

                    <div className="ble-test__actions">
                      <button type="button" className="ble-btn ble-btn--primary" onClick={handleRegister}>
                        Registrar tag
                      </button>
                    </div>
                  </>
                )}

                <div className="ble-test__table-wrap" style={{marginTop: 16}}>
                  <table className="ble-test__table">
                    <thead>
                      <tr>
                        <th>Etiqueta</th>
                        <th>ID</th>
                        <th>Folio BLE</th>
                        <th>Cliente</th>
                        <th>Registrado</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {registry.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="ble-test__empty">
                            {loadingDb ? "Cargando…" : "Ningún tag en inventario todavía."}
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
                            <td>{t.cliente || "—"}</td>
                            <td>{formatTime(t.registeredAt)}</td>
                            <td>
                              {canDelete && (
                                <button
                                  type="button"
                                  className="ble-btn ble-btn--danger ble-btn--sm"
                                  onClick={() => handleUnregister(t.bleId)}
                                >
                                  Desvincular
                                </button>
                              )}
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
                  {canDelete && (
                    <div className="ble-test__actions">
                      <button type="button" className="ble-btn ble-btn--sm" onClick={handleClearSightings}>
                        Limpiar historial DB
                      </button>
                    </div>
                  )}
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

export default BleIntacsepPage;
