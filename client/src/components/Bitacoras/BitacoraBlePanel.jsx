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
  createMockScanTick,
  getBluetoothSupport,
  getPhoneGps,
  pickBluetoothDevice,
  startLeScan,
} from "../BleIntacsep/bleScan";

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

/**
 * BLE tab for a bitácora. Modal open can be controlled from PageHeader (`new-btn`).
 */
const BitacoraBlePanel = ({
  bitacoraMongoId,
  canEdit = false,
  linkModalOpen = false,
  onLinkModalOpenChange,
  eventosEnabled = false,
  posicionIntervaloSeg = 30,
}) => {
  const support = useMemo(() => getBluetoothSupport(), []);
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
  const [scanMode, setScanMode] = useState("idle"); // idle | le | mock
  const [detectedDevice, setDetectedDevice] = useState(null);
  const [gps, setGps] = useState(null);

  const stopScanRef = useRef(null);
  const mockTimerRef = useRef(null);
  const showModal = !!linkModalOpen;

  const load = useCallback(async () => {
    if (!bitacoraMongoId) return;
    setLoading(true);
    setError("");
    try {
      const data = await fetchBitacoraBleTags(bitacoraMongoId);
      setContext(data.context || null);
      setTags(data.tags || []);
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
    if (mockTimerRef.current) {
      clearInterval(mockTimerRef.current);
      mockTimerRef.current = null;
    }
    setScanMode("idle");
  }, []);

  useEffect(() => () => stopScans(), [stopScans]);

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
          "Escaneo LE no disponible. Usa «Detectar tag» (Chrome Android) o Simular.",
      );
      setModalStatus("");
      setScanMode("idle");
    }
  };

  const handleStartMock = () => {
    setModalError("");
    stopScans();
    setScanMode("mock");
    const intervalMs = Math.max(5, Number(posicionIntervaloSeg) || 30) * 1000;
    setModalStatus(
      `Simulación activa (cada ${Math.round(intervalMs / 1000)} s) — elige un tag mock de la lista.`,
    );
    void handleRefreshGps();
    const tick = () => ingestNearby(createMockScanTick());
    tick();
    mockTimerRef.current = setInterval(tick, intervalMs);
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

      // Position/presence report — always allowed when BLE is enabled for the client.
      // Bitácora event generation from BLE is gated by eventosEnabled (client config).
      if (mode === "detect" && (detectedDevice || gps)) {
        try {
          await createBleSighting({
            bleId,
            rssi: detectedDevice?.rssi ?? null,
            lat: gps?.lat ?? null,
            lng: gps?.lng ?? null,
            accuracy: gps?.accuracy ?? null,
            seenAt: detectedDevice?.seenAt || new Date().toISOString(),
            source: detectedDevice?.source || "phone",
            label: payloadLabel,
            createEvent: !!eventosEnabled,
          });
        } catch (sightErr) {
          console.warn("Sighting save failed after link:", sightErr);
        }
      }

      closeModal();
      await load();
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
          </div>
        </div>
      )}

      {error && (
        <div className="alert alert-danger py-2" role="alert">
          {error}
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
                  <th>Transporte</th>
                  <th>Última detección</th>
                  <th>RSSI / GPS</th>
                  {canEdit && <th />}
                </tr>
              </thead>
              <tbody>
                {tags.length === 0 ? (
                  <tr>
                    <td colSpan={canEdit ? 6 : 5} className="text-center text-muted py-4">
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
                onClick={handleStartMock}
                disabled={scanMode === "mock"}
              >
                Simular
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
                      : scanMode === "mock"
                        ? "Simulando"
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
