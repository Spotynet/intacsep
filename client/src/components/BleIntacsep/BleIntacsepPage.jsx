import {useEffect, useMemo, useRef, useState} from "react";
import Sidebar from "../Sidebar";
import PageHeader from "../PageHeader";
import FilterBar from "../FilterBar";
import {Select} from "../Select";
import CellBadge from "../CellBadge";
import {useAuth} from "../../context/AuthContext";
import {useBlePresence} from "../../context/BlePresenceProvider";
import {useSidebar} from "../../context/SidebarContext";
import {useNavigate} from "react-router-dom";
import {
  createBleSighting,
  deleteBleTag,
  fetchBleTags,
  fetchClients,
  upsertBleTag,
} from "../../utils/api";
import {
  getBluetoothSupport,
  getPhoneGps,
  startLeScan,
} from "./bleScan";
import {canAttemptBleProgram, programBleTxInterval} from "./bleProgram";
import {
  findAdvertisementForMac,
  findTagByMac,
  formatMacAddress,
  isMacTagId,
  macTagId,
  parseMacAddress,
  suggestClosestBeacon,
} from "./bleMac";
import {matchDeviceToRegisteredTag} from "./blePresenceLogic";
import BleQrScanner from "./BleQrScanner";
import BleTagRegisterWizard from "./BleTagRegisterWizard";
import BleTagInventoryList from "./BleTagInventoryList";
import BleScannerSetupPanel from "./BleScannerSetupPanel";

/** Min gap between DB writes per tag during continuous scan. */
const SIGHTING_POST_THROTTLE_MS = 5000;
const PERM_KEY = "ble_intacsep";

const normalizeTag = (tag) => ({
  ...tag,
  registeredAt: tag.registeredAt || tag.createdAt || null,
});

const BleIntacsepPage = () => {
  const {user, verifyToken, setUser} = useAuth();
  const blePresence = useBlePresence();
  const {isSidebarCollapsed, setIsMobileSidebarOpen} = useSidebar();
  const navigate = useNavigate();
  const baseUrl = import.meta.env.VITE_BASE_URL;

  const support = useMemo(() => getBluetoothSupport(), []);
  const [roleData, setRoleData] = useState(null);
  const [clients, setClients] = useState([]);
  const [clientsLoading, setClientsLoading] = useState(false);
  const [clientsError, setClientsError] = useState("");
  const [registry, setRegistry] = useState([]);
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
  const [macInput, setMacInput] = useState("");
  const [qrOpen, setQrOpen] = useState(false);
  const [macSearchActive, setMacSearchActive] = useState(false);
  const [programmingBleId, setProgrammingBleId] = useState(null);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardStep, setWizardStep] = useState(1);
  const [existingTag, setExistingTag] = useState(null);
  const [bindSuggested, setBindSuggested] = useState(false);
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState("");
  const [clienteFilter, setClienteFilter] = useState("");
  const [assignment, setAssignment] = useState("");
  const [locatingBleId, setLocatingBleId] = useState("");

  const stopScanRef = useRef(null);
  const gpsRef = useRef(null);
  const nearbyRef = useRef({});
  const macSearchRef = useRef("");
  const registryRef = useRef(registry);
  const clientsByNameRef = useRef({});
  const lastPostRef = useRef({});
  const wizardOpenRef = useRef(false);
  const labelRef = useRef("");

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

  useEffect(() => {
    if (wizardOpen && wizardStep === 2 && !cliente && clientOptions.length === 1) {
      setCliente(clientOptions[0].value);
    }
  }, [wizardOpen, wizardStep, cliente, clientOptions]);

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
      if (!c.razon_social) continue;
      map[c.razon_social] = c;
      map[String(c.razon_social).trim().toUpperCase()] = c;
    }
    return map;
  }, [clients]);

  useEffect(() => {
    clientsByNameRef.current = clientsByName;
  }, [clientsByName]);

  useEffect(() => {
    wizardOpenRef.current = wizardOpen;
  }, [wizardOpen]);

  useEffect(() => {
    labelRef.current = label;
  }, [label]);

  const loadFromDb = async () => {
    setLoadingDb(true);
    try {
      const tags = await fetchBleTags();
      setRegistry((tags || []).map(normalizeTag));
    } catch (err) {
      setErrorMsg(err?.message || "No se pudo cargar datos BLE desde la DB.");
    } finally {
      setLoadingDb(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    const reload = () => {
      void fetchBleTags()
        .then((tags) => {
          if (!cancelled) setRegistry((tags || []).map(normalizeTag));
        })
        .catch((err) => console.warn("BLE inventory sighting reload failed:", err));
    };
    if (blePresence.lastSightingAt) reload();
    const timer = setInterval(reload, 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [blePresence.lastSightingAt]);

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

  const loadClients = async (role = roleData) => {
    if (!role) return;
    setClientsLoading(true);
    setClientsError("");
    try {
      setClients((await fetchClients(role, {throwOnError: true})) || []);
    } catch {
      setClientsError("No se pudieron cargar los clientes.");
    } finally {
      setClientsLoading(false);
    }
  };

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
        await loadClients(role);
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

  const inventoryStats = useMemo(() => {
    const linked = registry.filter((t) => t.bitacora || t.bitacoraId).length;
    return {
      total: registry.length,
      linked,
      free: registry.length - linked,
    };
  }, [registry]);

  const inventoryClientOptions = useMemo(() => {
    const names = [...new Set(registry.map((t) => t.cliente).filter(Boolean))].sort();
    return names.map((name) => ({value: name, label: name}));
  }, [registry]);

  const filteredRegistry = useMemo(() => {
    const q = query.trim().toLowerCase();
    return registry.filter((tag) => {
      if (q) {
        const hay = [tag.label, tag.mac, tag.placa, tag.cliente, tag.bleId, tag.bitacoraId, tag.name]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (clienteFilter && String(tag.cliente || "") !== clienteFilter) return false;
      const linked = !!(tag.bitacora || tag.bitacoraId);
      if (assignment === "free" && linked) return false;
      if (assignment === "linked" && !linked) return false;
      return true;
    });
  }, [registry, query, clienteFilter, assignment]);

  const hasActiveFilters = !!(query || clienteFilter || assignment);

  const clearFilters = () => {
    setQuery("");
    setClienteFilter("");
    setAssignment("");
  };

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
    return Math.max(...candidates) * 1000;
  };

  const persistSighting = async (sighting) => {
    const key = sighting.bleId;
    const now = Date.now();
    const last = lastPostRef.current[key] || 0;
    const throttleMs = throttleMsForTag(key);
    if (now - last < throttleMs) {
      return;
    }
    lastPostRef.current[key] = now;

    try {
      const tag = registryRef.current.find((t) => t.bleId === sighting.bleId);
      const eventosEnabled = !!clientsByNameRef.current[tag?.cliente]?.ble?.eventosEnabled;
      await createBleSighting({...sighting, createEvent: eventosEnabled});
    } catch (err) {
      delete lastPostRef.current[key];
      console.error("BLE sighting save failed:", err);
      setErrorMsg(err?.message || "Error al guardar detección en DB.");
    }
  };

  const ingestDevices = (devices, {recordSightings = true} = {}) => {
    const nowIso = new Date().toISOString();
    setNearby((prev) => {
      const next = {...prev};
      for (const d of devices) {
        const registered = matchDeviceToRegisteredTag(d, registryRef.current);
        const linkedId = registered?.bleId || d.bleId;
        next[linkedId] = {...d, bleId: linkedId, seenAt: d.seenAt || nowIso};
      }
      nearbyRef.current = next;
      return next;
    });

    const macQuery = macSearchRef.current;
    if (macQuery) {
      const macHit = findAdvertisementForMac(Object.values(nearbyRef.current), macQuery);
      if (macHit) {
        setSelectedBleId(macHit.bleId);
        setManualBleId("");
        setMacSearchActive(false);
        setBindSuggested(false);
        macSearchRef.current = "";
        if (!labelRef.current) {
          setLabel(macHit.name && macHit.name !== "BLE device" ? macHit.name : "");
        }
        setStatusMsg(`MAC ${macQuery} enlazada con ${macHit.bleId}`);
      }
    }

    if (!recordSightings) return;

    const currentGps = gpsRef.current;
    for (const d of devices) {
      const registered = matchDeviceToRegisteredTag(d, registryRef.current);
      const bleId = registered?.bleId;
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

  const bindMacToNearbyDevice = (mac, device, {suggested = false} = {}) => {
    if (!device) return false;
    setMacInput(mac);
    setSelectedBleId(device.bleId);
    setManualBleId("");
    setMacSearchActive(false);
    setExistingTag(registryById[device.bleId] || null);
    setBindSuggested(suggested);
    macSearchRef.current = "";
    if (!label) setLabel(device.name && device.name !== "BLE device" ? device.name : mac);
    setStatusMsg(
      suggested
        ? `No apareció la MAC en el anuncio. Tomé el iBeacon más cercano (${device.rssi ?? "?"} dBm). Confirma que es el tag de la mano.`
        : `MAC ${mac} enlazada con ${device.bleId}`,
    );
    return true;
  };

  /** Identify the tag by its printed MAC when no advertisement can be linked. */
  const identifyByMacOnly = (mac, note) => {
    setMacInput(mac);
    setSelectedBleId(macTagId(mac));
    setManualBleId("");
    setMacSearchActive(false);
    setBindSuggested(false);
    setExistingTag(null);
    macSearchRef.current = "";
    setStatusMsg(note);
  };

  const handleMacInput = (value) => {
    setMacInput(value);
    const nextMac = formatMacAddress(value);
    const currentMac = formatMacAddress(macInput);
    if (nextMac && currentMac && nextMac === currentMac) return;
    if (!selectedBleId && !existingTag && !bindSuggested && !macSearchActive) {
      if (errorMsg) setErrorMsg("");
      return;
    }
    setSelectedBleId("");
    setManualBleId("");
    setExistingTag(null);
    setBindSuggested(false);
    setMacSearchActive(false);
    macSearchRef.current = "";
    setStatusMsg("");
    setErrorMsg("");
  };

  const handleFindByMac = async (rawMac) => {
    const mac = formatMacAddress(rawMac || macInput);
    if (!mac) {
      setErrorMsg("Escribe o escanea una MAC válida, por ejemplo F0:C8:AA:BB:CC:DD.");
      return;
    }
    setErrorMsg("");
    setMacInput(mac);
    setExistingTag(null);
    setBindSuggested(false);
    const already = findTagByMac(registryRef.current, mac);
    if (already) {
      setSelectedBleId(already.bleId);
      setManualBleId("");
      setMacSearchActive(false);
      macSearchRef.current = "";
      setExistingTag(already);
      setStatusMsg(`MAC ${mac} ya está en inventario como «${already.label}».`);
      return;
    }
    if (!support.canLeScan) {
      identifyByMacOnly(mac, `MAC ${mac} lista.`);
      return;
    }
    macSearchRef.current = mac;
    setMacSearchActive(true);
    if (scanMode !== "le") {
      await handleStartLeScan();
      if (!stopScanRef.current) {
        setErrorMsg("");
        identifyByMacOnly(mac, `MAC ${mac} lista.`);
        return;
      }
    }
    const nearbyNow = Object.values(nearbyRef.current);
    const exact = findAdvertisementForMac(nearbyNow, mac);
    if (exact) {
      bindMacToNearbyDevice(mac, exact);
      return;
    }
    setStatusMsg(
      `Buscando ${mac}. Chrome no muestra la MAC: acerca el tag al teléfono y espera el anuncio iBeacon.`,
    );
    window.setTimeout(() => {
      if (macSearchRef.current !== mac) return;
      const later = Object.values(nearbyRef.current);
      const matched = findAdvertisementForMac(later, mac);
      if (matched) {
        bindMacToNearbyDevice(mac, matched);
        return;
      }
      const closest = suggestClosestBeacon(later);
      if (closest) {
        bindMacToNearbyDevice(mac, closest, {suggested: true});
        return;
      }
      identifyByMacOnly(mac, `No vi el anuncio de ${mac} cerca. Se registrará por su MAC.`);
    }, 4000);
  };

  const handleQrMac = (mac) => {
    setQrOpen(false);
    void handleFindByMac(mac);
  };

  const effectiveBleId = (() => {
    const id = (manualBleId.trim() || selectedBleId).trim();
    // A raw MAC is not a radio id; store it under the stable mac: form instead.
    if (id && !isMacTagId(id) && parseMacAddress(id) && !nearby[id]) return macTagId(id);
    return id;
  })();

  const resetRegisterForm = () => {
    setLabel("");
    setFolioBle("");
    setMacInput("");
    setSelectedBleId("");
    setManualBleId("");
    setCliente("");
    setTxIntervalSeg("");
    setExistingTag(null);
    setBindSuggested(false);
    setMacSearchActive(false);
    macSearchRef.current = "";
  };

  const openWizard = () => {
    resetRegisterForm();
    setWizardStep(1);
    setErrorMsg("");
    setStatusMsg("");
    setWizardOpen(true);
    void loadClients();
  };

  const closeWizard = () => {
    setWizardOpen(false);
    setQrOpen(false);
    setWizardStep(1);
    resetRegisterForm();
    stopAllScans();
  };

  const handleWizardBack = () => {
    setErrorMsg("");
    setWizardStep(1);
    stopAllScans();
  };

  const handleConfirmBind = () => {
    if (existingTag) return;
    if (!effectiveBleId) {
      setErrorMsg("Identifica el tag antes de continuar.");
      return;
    }
    setBindSuggested(false);
    setStatusMsg("");
    setWizardStep(2);
  };

  const handleRejectBind = () => {
    const mac = formatMacAddress(macInput);
    if (mac) {
      stopAllScans();
      identifyByMacOnly(mac, `Se registrará ${mac} por su MAC; se enlazará cuando el tag sea detectado.`);
      return;
    }
    setSelectedBleId("");
    setManualBleId("");
    setBindSuggested(false);
    setStatusMsg("Sigue buscando. Acerca solo el tag que vas a registrar.");
  };

  const handleRegister = async () => {
    setErrorMsg("");
    if (!canRegister) {
      setErrorMsg("No tienes permiso para registrar tags BLE.");
      return false;
    }
    if (existingTag) {
      setErrorMsg(`MAC ya registrada en «${existingTag.label}».`);
      return false;
    }
    const typedMac = formatMacAddress(macInput);
    const bleId = effectiveBleId || (typedMac ? macTagId(typedMac) : "");
    if (!bleId) {
      setErrorMsg("Escanea el QR, escribe la MAC, o elige el tag en la lista iBeacon.");
      return false;
    }
    if (!label.trim()) {
      setErrorMsg("La etiqueta es obligatoria.");
      return false;
    }
    if (!cliente) {
      setErrorMsg("Selecciona el cliente al que se asignará el tag.");
      return false;
    }
    const nearbyHit = nearby[bleId];
    if (macInput.trim() && !typedMac) {
      setErrorMsg("MAC inválida. Usa 12 caracteres hex, ej. F0:C8:AA:BB:CC:DD.");
      return false;
    }
    const mac = isMacTagId(bleId) ? formatMacAddress(bleId) : typedMac;
    const macOwner = mac ? findTagByMac(registryRef.current, mac) : null;
    if (macOwner && macOwner.bleId !== bleId) {
      setErrorMsg(`La MAC ${mac} ya está registrada en «${macOwner.label}».`);
      return false;
    }
    const norm = (s) => String(s || "").trim().toUpperCase();
    const clientDoc = clients.find((c) => norm(c.razon_social) === norm(cliente));
    if (!clientDoc?.ble?.enabled) {
      setErrorMsg("El cliente seleccionado no tiene BLE activado.");
      return false;
    }
    let parsedTx = null;
    if (String(txIntervalSeg).trim() !== "") {
      const n = Number(txIntervalSeg);
      if (!Number.isFinite(n) || n < 1 || n > 60) {
        setErrorMsg("Intervalo de transmisión debe ser entre 1 y 60 segundos.");
        return false;
      }
      parsedTx = Math.round(n);
    }
    try {
      setSaving(true);
      setStatusMsg("Guardando tag en inventario…");
      const saved = await upsertBleTag({
        bleId,
        label: label.trim(),
        placa: folioBle.trim() || null,
        mac: mac || null,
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
      closeWizard();
      setStatusMsg(`Registrado en inventario: ${normalized.label}`);
      return true;
    } catch (err) {
      setErrorMsg(err?.message || "Error al registrar tag.");
      setStatusMsg("");
      return false;
    } finally {
      setSaving(false);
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

  const handleLocateTag = async (tag) => {
    if (!tag?.bleId || locatingBleId) return;
    setLocatingBleId(tag.bleId);
    setErrorMsg("");
    setStatusMsg(`Guardando ubicación actual de ${tag.label || tag.mac || tag.bleId}…`);
    try {
      const result = await blePresence.requestLocate(tag.bleId);
      if (result?.ok) {
        setErrorMsg("");
        setStatusMsg(result.message || "Ubicación actualizada con el GPS del teléfono.");
        try {
          const tags = await fetchBleTags();
          setRegistry((tags || []).map(normalizeTag));
        } catch (err) {
          console.warn("BLE inventory reload failed:", err);
        }
      } else {
        setStatusMsg("");
        setErrorMsg(result?.message || "No se pudo detectar el tag.");
      }
    } catch (err) {
      setStatusMsg("");
      setErrorMsg(err?.message || "No se pudo detectar el tag.");
    } finally {
      setLocatingBleId("");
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
    const tag = registryById[bleId];
    if (!window.confirm(`¿Eliminar «${tag?.label || bleId}» del inventario?`)) return;
    try {
      await deleteBleTag(bleId);
      setRegistry((prev) => prev.filter((t) => t.bleId !== bleId));
      setStatusMsg("Tag eliminado de la DB.");
    } catch (err) {
      setErrorMsg(err?.message || "Error al desvincular tag.");
    }
  };

  const attentionChip = !support.hasApi
    ? {label: "Sin Web Bluetooth", variant: "red"}
    : loadingDb
      ? {label: "Cargando inventario…", variant: "yellow"}
      : scanMode === "le"
        ? {label: "Escaneando BLE", variant: "blue"}
        : null;

  return (
    <section id="bleIntacsepPage" className="settings-page">
      <div className="w-100 d-flex">
        <div className="sidebar-wrapper">
          <Sidebar />
        </div>
        <div className={`content-wrapper ${isSidebarCollapsed ? "sidebar-collapsed" : ""}`}>
          <PageHeader
            title="Tags BLE"
            count={filteredRegistry.length}
            onToggleSidebar={() => setIsMobileSidebarOpen(true)}
            hasActiveFilters={hasActiveFilters}
            onClearFilters={clearFilters}
            filters={
              <FilterBar>
                <div>
                  <span className="pselect__label">Buscar</span>
                  <div className="pdt-field">
                    <i className="fa fa-search pdt-field__icon"></i>
                    <input
                      type="text"
                      className="pdt-field__input"
                      placeholder="Etiqueta, MAC, folio..."
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                  </div>
                </div>
                <div>
                  <Select
                    label="Cliente"
                    placeholder="Todos los clientes"
                    value={clienteFilter || null}
                    onChange={(v) => setClienteFilter(v || "")}
                    options={inventoryClientOptions}
                    searchable
                  />
                </div>
                <div>
                  <Select
                    label="Asignación"
                    placeholder="Todos"
                    value={assignment || null}
                    onChange={(v) => setAssignment(v || "")}
                    options={[
                      {value: "free", label: "Libres"},
                      {value: "linked", label: "En bitácora"},
                    ]}
                    searchable={false}
                  />
                </div>
              </FilterBar>
            }
          >
            {attentionChip && (
              <CellBadge label={attentionChip.label} variant={attentionChip.variant} />
            )}
            {canRegister && (
              <button type="button" className="new-btn" onClick={openWizard}>
                <i className="fa fa-plus"></i>Registrar tag
              </button>
            )}
          </PageHeader>

          <div className="ble-inv-page">
            <div className="ble-inv-stats">
              <div>
                <strong>{inventoryStats.total}</strong>
                <span>Registrados</span>
              </div>
              <div>
                <strong>{inventoryStats.free}</strong>
                <span>Libres</span>
              </div>
              <div>
                <strong>{inventoryStats.linked}</strong>
                <span>En bitácora</span>
              </div>
            </div>

            {(statusMsg || errorMsg || gpsError) && !wizardOpen && (
              <div className={`ble-inv-toast ${errorMsg || gpsError ? "is-error" : ""}`}>
                {errorMsg || gpsError || statusMsg}
              </div>
            )}

            <BleScannerSetupPanel canManage={canCreate || canUpdate} />

            <div className="bits-table-shell ble-inv-table-shell">
              <BleTagInventoryList
                tags={filteredRegistry}
                loading={loadingDb}
                canRegister={canRegister}
                canDelete={canDelete}
                programmingBleId={programmingBleId}
                locatingBleId={locatingBleId}
                onLocate={handleLocateTag}
                onDelete={handleUnregister}
                onProgram={handleProgramOnDevice}
                onMarkHc={handleMarkProgrammedManual}
                emptyMessage={
                  registry.length === 0
                    ? "Aún no hay tags registrados. Usa Registrar tag con BLE, QR o la MAC impresa."
                    : "No se encontraron tags que coincidan con los filtros."
                }
              />
            </div>
          </div>
        </div>
      </div>

      <BleTagRegisterWizard
        open={wizardOpen}
        step={wizardStep}
        macInput={macInput}
        macSearchActive={macSearchActive}
        selectedBleId={effectiveBleId}
        existingTag={existingTag}
        bindSuggested={bindSuggested}
        boundDevice={nearby[effectiveBleId] || null}
        label={label}
        folioBle={folioBle}
        cliente={cliente}
        txIntervalSeg={txIntervalSeg}
        clientOptions={clientOptions}
        clientsLoading={clientsLoading}
        clientsError={clientsError}
        onReloadClients={() => void loadClients()}
        selectedClientBle={selectedClientBle}
        statusMsg={statusMsg}
        errorMsg={errorMsg}
        saving={saving}
        qrOpen={qrOpen}
        onClose={closeWizard}
        onBack={handleWizardBack}
        onMacInput={handleMacInput}
        onFindByMac={handleFindByMac}
        onOpenQr={() => setQrOpen(true)}
        onConfirmBind={handleConfirmBind}
        onRejectBind={handleRejectBind}
        onLabel={setLabel}
        onFolio={setFolioBle}
        onCliente={setCliente}
        onTxInterval={setTxIntervalSeg}
        onSubmit={() => void handleRegister()}
      />
      <BleQrScanner open={qrOpen} onClose={() => setQrOpen(false)} onMac={handleQrMac} />
    </section>
  );
};

export default BleIntacsepPage;
