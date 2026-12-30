import {Fragment, useEffect, useState} from "react";
import PropTypes from "prop-types";
import {
  fetchBleScannerDevices,
  fetchBleScanners,
  updateBleScanner,
} from "../../utils/api";

const APK_URL = "/android/intacsep-ble-reader.apk";
const APK_NAME = "intacsep-ble-reader.apk";
const APK_MIME = "application/vnd.android.package-archive";
const REFRESH_MS = 10000;

const downloadApk = async (event) => {
  event.preventDefault();
  const response = await fetch(APK_URL);
  if (!response.ok) {
    window.location.href = APK_URL;
    return;
  }
  const bytes = await response.arrayBuffer();
  const blob = new Blob([bytes], {type: APK_MIME});
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = APK_NAME;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
};

/**
 * Native Android reader status for HoneyComm BLE tracking.
 * Drivers install the APK, tap Iniciar, and lock the phone. All installs
 * share one scanner credential. This panel lists each phone session, its
 * latest log, and the tags that phone saved.
 */
const BleScannerSetupPanel = ({canManage}) => {
  const [open, setOpen] = useState(false);
  const [scanners, setScanners] = useState([]);
  const [devices, setDevices] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [openDeviceId, setOpenDeviceId] = useState(null);
  const [sessionFilter, setSessionFilter] = useState("all");
  const [search, setSearch] = useState("");

  const loadPanel = async ({silent = false} = {}) => {
    if (!silent) setLoading(true);
    setError("");
    try {
      const [scannerList, devicePayload] = await Promise.all([
        fetchBleScanners(),
        fetchBleScannerDevices(),
      ]);
      setScanners(Array.isArray(scannerList) ? scannerList : []);
      setDevices(Array.isArray(devicePayload?.devices) ? devicePayload.devices : []);
    } catch (err) {
      setError(err?.message || "No se pudieron cargar las sesiones del lector Android.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return undefined;
    void loadPanel();
    const timer = setInterval(() => {
      void loadPanel({silent: true});
    }, REFRESH_MS);
    return () => clearInterval(timer);
  }, [open]);

  const handleToggleActive = async (scanner) => {
    if (!canManage) return;
    try {
      await updateBleScanner(scanner._id, {active: !scanner.active});
      await loadPanel();
    } catch (err) {
      setError(err?.message || "No se pudo actualizar el lector.");
    }
  };

  if (!open) {
    return (
      <div className="ble-scanner-setup">
        <div className="ble-scanner-setup__launch">
          <a
            className="ble-inv-btn ble-inv-btn--primary"
            href={APK_URL}
            download={APK_NAME}
            onClick={(event) => void downloadApk(event)}
          >
            <i className="fa fa-download"></i>
            Descargar APK
          </a>
          <button
            type="button"
            className="ble-inv-btn"
            onClick={() => setOpen(true)}
            title="Ver sesiones y reportes de cada Android"
          >
            <i className="fa fa-mobile-alt"></i>
            Lector Android
          </button>
        </div>
      </div>
    );
  }

  const shared = scanners.find((s) => s.name === "Android Intacsep") || scanners[0] || null;
  const activeCount = devices.filter((device) => device.active).length;
  const query = search.trim().toLowerCase();
  const visibleDevices = devices.filter((device) => {
    if (sessionFilter === "active" && !device.active) return false;
    if (!query) return true;
    const haystack = [
      device.deviceId,
      ...(Array.isArray(device.savedTags) ? device.savedTags : []).flatMap((tag) => [
        tag.label,
        tag.mac,
        tag.bleId,
      ]),
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return haystack.includes(query);
  });

  return (
    <div className="ble-scanner-setup ble-scanner-setup--open">
      <div className="ble-scanner-setup__header">
        <div>
          <h3>Lector Android</h3>
          <p>
            Cada teléfono con el APK aparece aquí cuando envía un reporte.
            Activo significa que reportó en los últimos 3 minutos.
          </p>
        </div>
        <button
          type="button"
          className="ble-inv-btn"
          onClick={() => setOpen(false)}
          aria-label="Cerrar"
        >
          <i className="fa fa-times"></i>
        </button>
      </div>

      <ol className="ble-scanner-setup__steps">
        <li>Descarga el archivo intacsep-ble-reader.apk. No lo descomprimas. Ábrelo en el Android para instalar Intacsep.</li>
        <li>Abre Intacsep y pulsa Iniciar.</li>
        <li>Concede Bluetooth, ubicación todo el tiempo y notificaciones.</li>
        <li>Puedes bloquear la pantalla. La lectura sigue en segundo plano.</li>
      </ol>

      <div className="ble-scanner-setup__copyrow">
        <a
          className="ble-inv-btn ble-inv-btn--primary"
          href={APK_URL}
          download={APK_NAME}
          onClick={(event) => void downloadApk(event)}
        >
          <i className="fa fa-download"></i>
          Descargar APK
        </a>
        <button
          type="button"
          className="ble-inv-btn"
          onClick={() => void loadPanel()}
          disabled={loading}
        >
          <i className="fa fa-sync"></i>Refrescar
        </button>
        {shared && canManage && (
          <button
            type="button"
            className="ble-inv-btn"
            onClick={() => void handleToggleActive(shared)}
          >
            {shared.active ? "Desactivar lectores" : "Activar lectores"}
          </button>
        )}
      </div>

      {error && <div className="ble-inv-toast is-error">{error}</div>}

      <div className="ble-scanner-setup__list">
        <div className="ble-scanner-setup__list-head">
          <strong>
            Sesiones de la app Android ({activeCount} activas / {devices.length})
          </strong>
          {shared && (
            <span className={`ble-scanner-setup__badge ${shared.active ? "is-ok" : "is-off"}`}>
              Lector compartido {shared.active ? "activo" : "inactivo"}
            </span>
          )}
        </div>
        <div className="ble-scanner-setup__filters">
          <button
            type="button"
            className={`ble-inv-btn ${sessionFilter === "all" ? "ble-inv-btn--primary" : ""}`}
            onClick={() => setSessionFilter("all")}
          >
            Todas ({devices.length})
          </button>
          <button
            type="button"
            className={`ble-inv-btn ${sessionFilter === "active" ? "ble-inv-btn--primary" : ""}`}
            onClick={() => setSessionFilter("active")}
          >
            Activas ({activeCount})
          </button>
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Buscar teléfono o tag"
            aria-label="Buscar teléfono o tag"
          />
        </div>
        {loading && devices.length === 0 ? (
          <p className="ble-scanner-setup__muted">Cargando…</p>
        ) : devices.length === 0 ? (
          <p className="ble-scanner-setup__muted">
            Todavía no hay teléfonos reportando. Cuando un Android con el APK
            envíe, su sesión, último log y tags guardados aparecerán en esta tabla.
          </p>
        ) : visibleDevices.length === 0 ? (
          <p className="ble-scanner-setup__muted">
            Ninguna sesión coincide con el filtro actual.
          </p>
        ) : (
          <div className="ble-scanner-setup__table-wrap">
            <table className="ble-scanner-setup__table">
              <thead>
                <tr>
                  <th>Teléfono</th>
                  <th>Sesión</th>
                  <th>Último reporte</th>
                  <th>GPS</th>
                  <th>Reportes</th>
                  <th>Último log</th>
                  <th>Tags guardados</th>
                  <th>Detalle</th>
                </tr>
              </thead>
              <tbody>
                {visibleDevices.map((device) => (
                  <DeviceRow
                    key={device.deviceId}
                    device={device}
                    open={openDeviceId === device.deviceId}
                    onToggle={() =>
                      setOpenDeviceId((current) =>
                        current === device.deviceId ? null : device.deviceId,
                      )
                    }
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};

const formatCoord = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(5) : "—";
};

const formatSavedTags = (tags) => {
  if (!Array.isArray(tags) || tags.length === 0) return "—";
  return tags
    .slice(0, 3)
    .map((tag) => tag.label || tag.mac || tag.bleId)
    .join(", ");
};

const formatLogSummary = (report) => {
  if (!report) return "Sin log";
  return `Oyó ${report.heard ?? 0}, guardó ${report.saved ?? 0}`;
};

const DeviceRow = ({device, open, onToggle}) => {
  const report = device.lastReport;
  const heard = Array.isArray(report?.devices) ? report.devices : [];
  const savedTags = Array.isArray(device.savedTags) ? device.savedTags : [];
  return (
    <Fragment>
      <tr className={device.active ? "" : "is-inactive"}>
        <td>
          <strong>{device.deviceId}</strong>
        </td>
        <td>
          <span className={`ble-scanner-setup__badge ${device.active ? "is-ok" : "is-off"}`}>
            {device.active ? "Activo" : "Inactivo"}
          </span>
        </td>
        <td>{formatDate(device.lastSeenAt)}</td>
        <td>
          {formatCoord(device.lastLat)}, {formatCoord(device.lastLng)}
        </td>
        <td>
          {device.totalReports || 0} / {device.totalSightings || 0}
        </td>
        <td>{formatLogSummary(report)}</td>
        <td>{formatSavedTags(savedTags)}</td>
        <td>
          <button type="button" className="ble-inv-btn" onClick={onToggle}>
            {open ? "Ocultar" : "Ver último"}
          </button>
        </td>
      </tr>
      {open && (
        <tr className="ble-scanner-setup__detail">
          <td colSpan={8}>
            {!report ? (
              <p className="ble-scanner-setup__muted">
                Este teléfono todavía no tiene un log guardado.
              </p>
            ) : (
              <div className="ble-scanner-setup__report">
                <p>
                  Último log: {formatDate(report.at)}. Oyó {report.heard ?? 0} dispositivo(s),
                  guardó {report.saved ?? 0} tag(s). Desconocidos: {report.unknown ?? 0}.
                  Inválidos: {report.invalid ?? 0}. Repetidos en menos de 60 s: {report.throttled ?? 0}.
                </p>
                <p>
                  GPS del celular: {formatCoord(report.lat)}, {formatCoord(report.lng)}
                  {report.accuracy != null ? ` · precisión ${Math.round(report.accuracy)} m` : ""}
                </p>
                {heard.length === 0 ? (
                  <p className="ble-scanner-setup__muted">
                    El último reporte no trajo dispositivos Bluetooth.
                  </p>
                ) : (
                  <ul>
                    {heard.map((item, index) => (
                      <li key={`${item.mac || item.name || "dev"}-${index}`}>
                        Oído: {item.name || "Sin nombre"}
                        {item.mac ? ` · ${item.mac}` : ""}
                        {item.rssi != null ? ` · ${item.rssi} dBm` : ""}
                      </li>
                    ))}
                  </ul>
                )}
                {savedTags.length === 0 ? (
                  <p className="ble-scanner-setup__muted">
                    Este teléfono todavía no ha guardado tags registrados en la base.
                  </p>
                ) : (
                  <ul>
                    {savedTags.map((tag) => (
                      <li key={`${tag.bleId}-${tag.seenAt}`}>
                        Guardado: {tag.label || tag.bleId}
                        {tag.mac ? ` · ${tag.mac}` : ""}
                        {` · ${formatDate(tag.seenAt)}`}
                        {tag.lat != null && tag.lng != null
                          ? ` · ${formatCoord(tag.lat)}, ${formatCoord(tag.lng)}`
                          : ""}
                      </li>
                    ))}
                  </ul>
                )}
                <details className="ble-scanner-setup__raw">
                  <summary>Log raw del celular</summary>
                  <pre>
                    {report.raw
                      ? (typeof report.raw === "string" ? report.raw : JSON.stringify(report.raw, null, 2))
                      : "Este reporte llegó sin log raw."}
                  </pre>
                </details>
              </div>
            )}
          </td>
        </tr>
      )}
    </Fragment>
  );
};

const formatDate = (value) => {
  if (!value) return "—";
  try {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return "—";
    return d.toLocaleString();
  } catch {
    return "—";
  }
};

BleScannerSetupPanel.propTypes = {
  canManage: PropTypes.bool,
};

DeviceRow.propTypes = {
  device: PropTypes.object,
  open: PropTypes.bool,
  onToggle: PropTypes.func,
};

export default BleScannerSetupPanel;
