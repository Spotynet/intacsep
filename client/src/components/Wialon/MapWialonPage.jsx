import {useState, useEffect} from "react";
import Sidebar from "../Sidebar";
import PageHeader from "../PageHeader";
import {useAuth} from "../../context/AuthContext";
import {useSidebar} from "../../context/SidebarContext";
import {useNavigate} from "react-router-dom";
import MapWialonPanel from "./MapWialonPanel";
import {fetchBleTags, fetchClients, fetchWialonUnitClientes} from "../../utils/api";

const normCliente = (value) => String(value || "").trim().toUpperCase();

const toBleMarkers = (tags, clients) => {
  const enabled = new Set(
    (clients || [])
      .filter((client) => client?.ble?.enabled)
      .map((client) => normCliente(client.razon_social)),
  );
  if (!enabled.size) return [];

  return (Array.isArray(tags) ? tags : [])
    .filter((tag) => enabled.has(normCliente(tag.cliente)))
    .map((tag) => {
      const last = tag.lastSighting || {};
      const lat = last.lat ?? tag.lat ?? null;
      const lng = last.lng ?? tag.lng ?? null;
      return {
        bleId: tag.bleId,
        label: tag.label || tag.name || tag.bleId,
        folioBle: tag.placa || null,
        placa: tag.placa || null,
        mac: tag.mac || null,
        cliente: tag.cliente || null,
        bitacoraId: tag.bitacoraId || null,
        txIntervalSeg: tag.txIntervalSeg ?? null,
        transporteId: tag.transporteId || null,
        transporteInternalId: tag.transporteInternalId || null,
        lat,
        lng,
        seenAt: last.seenAt || tag.seenAt || null,
        accuracy: last.accuracy ?? null,
        rssi: last.rssi ?? null,
      };
    })
    .filter((tag) => tag.lat != null && tag.lng != null);
};

const pollMsForClients = (clients) => {
  const intervals = (clients || [])
    .filter((client) => client?.ble?.enabled)
    .map((client) => Number(client?.ble?.posicionIntervaloSeg))
    .filter((value) => Number.isFinite(value) && value >= 5);
  const seconds = intervals.length ? Math.min(...intervals) : 30;
  return Math.round(seconds) * 1000;
};

const MapWialonPage = () => {
  const {user, verifyToken, setUser} = useAuth();
  const {isSidebarCollapsed, setIsMobileSidebarOpen} = useSidebar();
  const navigate = useNavigate();
  const baseUrl = import.meta.env.VITE_BASE_URL;
  const [searchTerm, setSearchTerm] = useState("");
  const [bleMarkers, setBleMarkers] = useState([]);
  const [clients, setClients] = useState([]);
  const [clientFilter, setClientFilter] = useState("");
  const [unitClientes, setUnitClientes] = useState(null);

  useEffect(() => {
    const init = async () => {
      try {
        const data = await verifyToken();
        setUser(data);
      } catch {
        navigate("/login");
      }
    };
    init();
  }, []);

  useEffect(() => {
    if (!user?.role) return undefined;
    let cancelled = false;
    let timer = null;

    const load = async () => {
      try {
        const response = await fetch(`${baseUrl}/roles/${user.role}`, {credentials: "include"});
        const role = await response.json();
        if (!role?.map_wialon?.read) {
          navigate("/");
          return;
        }
        const [tags, clientRows, unitClienteData] = await Promise.all([
          fetchBleTags({active: true}),
          fetchClients(role),
          fetchWialonUnitClientes(),
        ]);
        if (cancelled) return;
        setClients(clientRows);
        setUnitClientes(unitClienteData.byUnitId || {});
        setBleMarkers(toBleMarkers(tags, clientRows));
        const nextMs = pollMsForClients(clientRows);
        if (timer) clearInterval(timer);
        if (cancelled) return;
        timer = setInterval(() => {
          void loadTagsOnly(role);
        }, nextMs);
      } catch {
        if (!cancelled) setBleMarkers([]);
      }
    };

    const loadTagsOnly = async (role) => {
      try {
        const [tags, clientRows] = await Promise.all([
          fetchBleTags({active: true}),
          fetchClients(role),
        ]);
        if (!cancelled) {
          setClients(clientRows);
          setBleMarkers(toBleMarkers(tags, clientRows));
        }
      } catch {
        /* keep the last markers if a refresh fails */
      }
    };

    void load();
    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
    };
  }, [user, baseUrl, navigate]);

  return (
    <section id="mapWialonPage" className="settings-page">
      <div className="w-100 d-flex">
        <div className="sidebar-wrapper">
          <Sidebar />
        </div>
        <div className={`content-wrapper ${isSidebarCollapsed ? "sidebar-collapsed" : ""}`}>
          <PageHeader
            title="Mapa Intacsep"
            onToggleSidebar={() => setIsMobileSidebarOpen(true)}
          >
            <div className="map-wialon-header-filters">
              <select
                className="map-wialon-client-select"
                aria-label="Filtrar por cliente"
                value={clientFilter}
                onChange={(e) => setClientFilter(e.target.value)}
              >
                <option value="">Todos los clientes</option>
                {clients
                  .slice()
                  .sort((a, b) => String(a.razon_social || "").localeCompare(String(b.razon_social || "")))
                  .map((client) => (
                    <option key={client._id || client.razon_social} value={client.razon_social}>
                      {client.razon_social}
                    </option>
                  ))}
              </select>
              <input
                type="text"
                className="wialon-map-search"
                placeholder="Buscar unidad o tag..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>
          </PageHeader>

          <div className="content-area">
            <MapWialonPanel
              searchTerm={searchTerm}
              onSearchTermChange={setSearchTerm}
              bleMarkers={bleMarkers}
              clientFilter={clientFilter}
              clientOptions={clients
                .slice()
                .sort((a, b) => String(a.razon_social || "").localeCompare(String(b.razon_social || "")))
                .map((client) => client.razon_social)
                .filter(Boolean)}
              onClientFilterChange={setClientFilter}
              unitClientes={unitClientes}
            />
          </div>
        </div>
      </div>
    </section>
  );
};

export default MapWialonPage;
