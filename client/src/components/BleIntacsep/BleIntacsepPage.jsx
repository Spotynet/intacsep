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
  getBluetoothSupport,
  getPhoneGps,
  pickBluetoothDevice,
  resolveLinkedBleId,
  startLeScan,
} from "./bleScan";
import {canAttemptBleProgram, programBleTxInterval} from "./bleProgram";

const NEAR_RSSI = -70;
const SIGHTING_TTL_MS = 2 * 60 * 1000;
/** Min gap between DB writes per tag during continuous scan. */
const SIGHTING_POST_THROTTLE_MS = 5000;
const PERM_KEY = "ble_intacsep";

const TX_STATUS_LABEL = {
  unknown: "Sin definir",
  configured: "Configurado",
  programmed_gatt: "Programado GATT",
  programmed_manual: "Programado HC Connect",
};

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
  const [scanMode, setScanMode] = useState("idle"); // idle | le
  const [statusMsg, setStatusMsg] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  const [selectedBleId, setSelectedBleId] = useState("");
  const [label, setLabel] = useState("");
  const [folioBle, setFolioBle] = useState("");
  const [cliente, setCliente] = useState("");
  const [txIntervalSeg, setTxIntervalSeg] = useState("");
  const [manualBleId, setManualBleId] = useState("");
  const [programmingBleId, setProgrammingBleId] = useState(null);

  const stopScanRef = useRef(null);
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
    // Tags store cliente uppercased; match case-insensitively for throttle / eventos.
    const map = {};
    for (const c of clients) {
      if (!c.razon_social) continue;
      map[c.razon_social] = c;
      map[String(c.razon_social).trim().toUpperCase()] = c;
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
    setScanMode("idle");
  };

  const throttleMsForTag = (bleId) => {
    const tag = registryRef.current.find((t) => t.bleId === bleId);
    const clientCfg = tag?.cliente ? clientsByNameRef.current[tag.cliente]?.ble : null;
    const appSeg = Number(clientCfg?.posicionIntervaloSeg);
    const txSeg = Number(tag?.txIntervalSeg);
    const candidates = [];
    if (Number.isFinite(appSeg) && appSeg >= 5) candidates.push(Math.round(appSeg));
    if (Number.isFinite(txSeg) && txSeg >= 1) candidates.push(Math.round(txSeg));
    if (!candidates.length) return SIGHTING_POST_THROTTLE_MS;
    // Do not report faster than the tag is expected to advertise (or app report cadence).
    return Math.max(...candidates) * 1000;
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
      delete lastPostRef.current[key];
      console.error("BLE sighting save failed:", err);
      setErrorMsg(err?.message || "Error al guardar detección en DB.");
    }
  };

  const ingestDevices = (devices, {recordSightings = true} = {}) => {
    const nowIso = new Date().toISOString();
    const registeredIds = new Set(registryRef.current.map((t) => t.bleId));

    setNearby((prev) => {
      const next = {...prev};
      for (const d of devices) {
        const linkedId = resolveLinkedBleId(d, registeredIds) || d.bleId;
        next[linkedId] = {...d, bleId: linkedId, seenAt: d.seenAt || nowIso};
      }
      return next;
    });

    if (!recordSightings) return;

    const currentGps = gpsRef.current;
    for (const d of devices) {
      const bleId = resolveLinkedBleId(d, registeredIds);
      if (!bleId) continue;
      const sighting = {
        bleId,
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
          "Escaneo LE no disponible. Usa «Elegir dispositivo» (Chrome Android recomendado).",
      );
      setStatusMsg("");
      setScanMode("idle");
    }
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
    let parsedTx = null;
    if (String(txIntervalSeg).trim() !== "") {
      const n = Number(txIntervalSeg);
      if (!Number.isFinite(n) || n < 1 || n > 60) {
        setErrorMsg("Intervalo de transmisión debe ser entre 1 y 60 segundos.");
        return;
      }
      parsedTx = Math.round(n);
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
        txIntervalSeg: parsedTx,
        txIntervalStatus: parsedTx != null ? "configured" : "unknown",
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
      setTxIntervalSeg("");
      setManualBleId("");
      setSelectedBleId("");
    } catch (err) {
      setErrorMsg(err?.message || "Error al registrar tag.");
      setStatusMsg("");
    }
  };

  const patchTagInRegistry = (saved) => {
    const normalized = normalizeTag(saved);
    setRegistry((prev) => {
      const rest = prev.filter((t) => t.bleId !== normalized.bleId);
      return [normalized, ...rest];
    });
    return normalized;
  };

  const handleMarkProgrammedManual = async (tag) => {
    setErrorMsg("");
    if (!canRegister) {
      setErrorMsg("No tienes permiso para actualizar tags BLE.");
      return;
    }
    const interval = Number(tag.txIntervalSeg);
    if (!Number.isFinite(interval) || interval < 1) {
      setErrorMsg("Define primero el intervalo de transmisión (1–60 s) en el tag.");
      return;
    }
    try {
      setStatusMsg(`Marcando «${tag.label}» como programado en HC Connect…`);
      const saved = await upsertBleTag({
        bleId: tag.bleId,
        label: tag.label,
        placa: tag.placa || null,
        cliente: tag.cliente,
        clienteId: tag.clienteId || null,
        name: tag.name || null,
        txIntervalSeg: Math.round(interval),
        txIntervalStatus: "programmed_manual",
        txIntervalLastError: null,
      });
      patchTagInRegistry(saved);
      setStatusMsg(`Intervalo ${Math.round(interval)} s marcado como programado (HC Connect).`);
    } catch (err) {
      setErrorMsg(err?.message || "No se pudo actualizar el estado de programación.");
      setStatusMsg("");
    }
  };

  const handleProgramOnDevice = async (tag) => {
    setErrorMsg("");
    if (!canRegister) {
      setErrorMsg("No tienes permiso para programar tags BLE.");
      return;
    }
    const interval = Number(tag.txIntervalSeg);
    if (!Number.isFinite(interval) || interval < 1 || interval > 60) {
      setErrorMsg("El tag necesita un intervalo de transmisión entre 1 y 60 s.");
      return;
    }
    if (!canAttemptBleProgram()) {
      setErrorMsg("Web Bluetooth no disponible. Usa HC Connect y «Marcar programado».");
      return;
    }
    setProgrammingBleId(tag.bleId);
    setStatusMsg(`Conectando a «${tag.label}» para programar ${Math.round(interval)} s…`);
    try {
      const result = await programBleTxInterval(interval);
      if (result.ok) {
        const saved = await upsertBleTag({
          bleId: tag.bleId,
          label: tag.label,
          placa: tag.placa || null,
          cliente: tag.cliente,
          clienteId: tag.clienteId || null,
          name: tag.name || result.deviceName || null,
          txIntervalSeg: result.intervalSeg ?? Math.round(interval),
          txIntervalStatus: "programmed_gatt",
          txIntervalLastError: null,
        });
        patchTagInRegistry(saved);
        setStatusMsg(
          `Programado por GATT (${result.method}): ${result.intervalSeg ?? interval} s.`,
        );
      } else {
        const saved = await upsertBleTag({
          bleId: tag.bleId,
          label: tag.label,
          placa: tag.placa || null,
          cliente: tag.cliente,
          clienteId: tag.clienteId || null,
          name: tag.name || null,
          txIntervalSeg: Math.round(interval),
          txIntervalStatus: tag.txIntervalStatus === "programmed_gatt" ? "programmed_gatt" : "configured",
          txIntervalLastError: result.error || "GATT program failed",
        });
        patchTagInRegistry(saved);
        setErrorMsg(
          result.error ||
            "No se pudo programar por GATT. Configura el intervalo en HC Connect y márcalo aquí.",
        );
        setStatusMsg("");
      }
    } catch (err) {
      setErrorMsg(err?.message || "Error al programar el tag.");
      setStatusMsg("");
    } finally {
      setProgrammingBleId(null);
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
      await clearBleSightings({ all: true });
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
                  Escaneo real: Chrome Android + HTTPS, con esta pestaña abierta y el teléfono
                  desbloqueado. El tag solo emite BLE; la ubicación reportada es el GPS del
                  teléfono. Al bloquear o cerrar el sitio el escaneo puede parar.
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
                  label={scanMode === "idle" ? "Escaneo off" : "Escaneando"}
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
                            Sin dispositivos aún. Acerca un tag y escanea.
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
                  El <strong>intervalo de transmisión</strong> es del hardware (cada cuánto emite el tag);
                  el reporte en Intacsep se configura por cliente.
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
                          Reporte en app: {selectedClientBle.posicionIntervaloSeg} s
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
                      <TextInput
                        label="Intervalo de transmisión (s)"
                        type="number"
                        placeholder="1–60"
                        value={txIntervalSeg}
                        onChange={(e) => setTxIntervalSeg(e.target.value)}
                      />
                    </div>
                    <p className="ble-test__meta">
                      Tras guardar, puedes intentar programar el H8 por GATT (Chrome Android) o
                      configurarlo en HC Connect y marcarlo aquí.
                    </p>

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
                        <th>Transmisión</th>
                        <th>Registrado</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {registry.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="ble-test__empty">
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
                            <td>
                              {t.txIntervalSeg != null ? `${t.txIntervalSeg} s` : "—"}
                              <div className="small text-muted">
                                {TX_STATUS_LABEL[t.txIntervalStatus] || TX_STATUS_LABEL.unknown}
                              </div>
                              {t.txIntervalLastError && (
                                <div className="small text-danger" title={t.txIntervalLastError}>
                                  Error GATT
                                </div>
                              )}
                            </td>
                            <td>{formatTime(t.registeredAt)}</td>
                            <td>
                              <div className="ble-test__actions" style={{flexWrap: "wrap"}}>
                                {canRegister && t.txIntervalSeg != null && (
                                  <>
                                    <button
                                      type="button"
                                      className="ble-btn ble-btn--sm"
                                      disabled={programmingBleId === t.bleId}
                                      onClick={() => handleProgramOnDevice(t)}
                                      title="Intentar programar intervalo por Web Bluetooth GATT"
                                    >
                                      {programmingBleId === t.bleId ? "Programando…" : "Programar"}
                                    </button>
                                    <button
                                      type="button"
                                      className="ble-btn ble-btn--sm"
                                      onClick={() => handleMarkProgrammedManual(t)}
                                      title="Ya lo configuraste en HC Connect"
                                    >
                                      HC Connect
                                    </button>
                                  </>
                                )}
                                {canDelete && (
                                  <button
                                    type="button"
                                    className="ble-btn ble-btn--danger ble-btn--sm"
                                    onClick={() => handleUnregister(t.bleId)}
                                  >
                                    Desvincular
                                  </button>
                                )}
                              </div>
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
