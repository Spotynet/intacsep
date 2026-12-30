// src/services/api.js

const baseUrl = import.meta.env.VITE_BASE_URL;

// Shared fetch wrapper: retries once after refreshing the access token on 401
const authFetch = async (url, options = {}) => {
  const opts = { credentials: "include", ...options };
  let res = await fetch(url, opts);
  if (res.status === 401) {
    await fetch(`${baseUrl}/refresh_token`, { method: "POST", credentials: "include" });
    res = await fetch(url, opts);
  }
  return res;
};

export const fetchOrigenes = async (cliente = null) => {
  try {
    let url = `${baseUrl}/origenes`;
    if (cliente && cliente !== "all") {
      url += `?cliente=${encodeURIComponent(cliente)}`;
    }

    const response = await authFetch(url, { method: "GET" });
    if (!response.ok) throw new Error("Failed to fetch origenes");
    return await response.json();
  } catch (e) {
    console.error("Error fetching origenes:", e.message);
    return [];
  }
};

export const fetchDestinos = async (cliente = null) => {
  try {
    let url = `${baseUrl}/destinos`;
    if (cliente && cliente !== "all") {
      url += `?cliente=${encodeURIComponent(cliente)}`;
    }

    const response = await authFetch(url, { method: "GET" });
    if (!response.ok) throw new Error("Failed to fetch destinos");
    return await response.json();
  } catch (e) {
    console.error("Error fetching destinos:", e);
    return [];
  }
};

export const fetchOperadores = async (lineaTransporte = null) => {
  try {
    let url = `${baseUrl}/operadores`;
    if (lineaTransporte && lineaTransporte !== "all") {
      url += `?lineaTransporte=${encodeURIComponent(lineaTransporte)}`;
    }

    const response = await authFetch(url, { method: "GET" });
    if (!response.ok) throw new Error("Failed to fetch operadores");
    return await response.json();
  } catch (e) {
    console.error("Error fetching operadores:", e);
    return [];
  }
};

export const fetchLineasTransporte = async (cliente = null) => {
  try {
    let url = `${baseUrl}/lineas-transporte`;
    if (cliente && cliente !== "all") {
      url += `?cliente=${encodeURIComponent(cliente)}`;
    }

    const response = await authFetch(url, { method: "GET" });
    if (!response.ok) throw new Error("Failed to fetch lineas transporte");
    return await response.json();
  } catch (e) {
    console.error("Error fetching lineas transporte:", e);
    return [];
  }
};

export const fetchUsers = async () => {
  try {
    const response = await authFetch(`${baseUrl}/users/`, {
      method: "GET",
      credentials: "include",
    });
    if (!response.ok) throw new Error("Failed to fetch users");
    const data = await response.json();
    return data.filter((user) => user.role === "Monitorista");
  } catch (e) {
    console.error("Error fetching users:", e);
    return [];
  }
};

export const fetchBitacoras = async (
  page = 1,
  limit = 25,
  operador = "",
  filters = {},
  userRoleData = null
) => {
  const params = new URLSearchParams({ page, limit });
  if (operador) params.append("operador", operador);

  // Add client permissions filter if user has specific client access
  if (userRoleData && userRoleData.client_access === 'specific' && userRoleData.allowed_clients) {
    const allowedClientNames = userRoleData.allowed_clients.map(ac => ac.client_name);
    params.append("allowed_clients", allowedClientNames.join(','));
  }

  // Hide cerradas if role doesn't allow viewing them
  if (userRoleData && userRoleData.ver_bitacoras_cerradas === false) {
    params.append("hideCerradas", "true");
  }

  // Add all filter parameters
  if (filters.statusFilter) params.append("statusFilter", filters.statusFilter);
  if (filters.creationDateFilter) params.append("creationDateFilter", filters.creationDateFilter);
  if (filters.fechaDesde) params.append("fechaDesde", filters.fechaDesde);
  if (filters.fechaHasta) params.append("fechaHasta", filters.fechaHasta);
  if (filters.clienteFilter) params.append("clienteFilter", filters.clienteFilter);
  if (filters.monitoreoFilter) params.append("monitoreoFilter", filters.monitoreoFilter);
  if (filters.operadorFilter) params.append("operadorFilter", filters.operadorFilter);
  if (filters.idFilter) params.append("idFilter", filters.idFilter);
  if (filters.sortField) params.append("sortField", filters.sortField);
  if (filters.sortOrder) params.append("sortOrder", filters.sortOrder);

  const response = await authFetch(`${baseUrl}/bitacoras?${params.toString()}`, {
    credentials: "include",
  });

  const data = await response.json();
  return data;
};

export const fetchWialonUnitClientes = async () => {
  try {
    const response = await authFetch(`${baseUrl}/wialon/unit-clientes`, {
      method: "GET",
      credentials: "include",
    });
    if (!response.ok) return { byUnitId: {} };
    const data = await response.json();
    return data && typeof data.byUnitId === "object" && data.byUnitId !== null ? data : { byUnitId: {} };
  } catch (e) {
    console.error("Error fetching Wialon unit clients:", e);
    return { byUnitId: {} };
  }
};

// Returns { byId: { <bitacoraMongoId>: [enabledAlertName, ...] } } for OPEN
// bitácoras whose transporte GPS units are covered by any ENABLED Wialon
// notification rule. Soft-fails to { byId: {} } on error.
export const fetchOpenBitacorasWithWialonAlerts = async () => {
  try {
    const response = await authFetch(`${baseUrl}/wialon/open-bitacoras-with-alerts`, {
      method: "GET",
      credentials: "include",
    });
    if (!response.ok) return { byId: {} };
    const data = await response.json();
    return data && typeof data.byId === "object" && data.byId !== null ? data : { byId: {} };
  } catch (e) {
    console.error("Error fetching open bitácoras with Wialon alerts:", e);
    return { byId: {} };
  }
};


export const fetchClients = async (userRoleData = null, {throwOnError = false} = {}) => {
  try {
    const response = await authFetch(`${baseUrl}/clients`, {
      method: "GET",
      credentials: "include",
    });
    if (!response.ok) throw new Error("Failed to fetch clients");
    const allClients = await response.json();

    // Apply client permissions filtering
    if (userRoleData && userRoleData.client_access === 'specific' && userRoleData.allowed_clients) {
      const allowedClientIds = userRoleData.allowed_clients.map(ac => ac.client_id);
      return allClients.filter(client => allowedClientIds.includes(client._id));
    }

    return allClients;
  } catch (e) {
    console.error("Error fetching clients:", e);
    if (throwOnError) throw e;
    return [];
  }
};

export const fetchMonitoreos = async () => {
  try {
    const response = await authFetch(`${baseUrl}/monitoreos`, {
      method: "GET",
      credentials: "include",
    });
    if (!response.ok) throw new Error("Failed to fetch monitoreos");
    return await response.json();
  } catch (e) {
    console.error("Error fetching monitoreos:", e);
    return [];
  }
};

export const getLocationText = (field, list) => {
  if (!field) return "No especificado";

  // If field is already a plain text (resolved name), return it
  if (typeof field === "string" && !field.match(/^[0-9a-f]{24}$/i)) {
    return field; // plain text (legacy or already resolved)
  }

  // If field is an ObjectId string, try to find it in the list
  if (typeof field === "string" && field.match(/^[0-9a-f]{24}$/i)) {
    const found = list.find((l) => {
      // Handle both string and ObjectId _id fields
      const idToCompare = typeof l._id === 'string' ? l._id : l._id.toString();
      return idToCompare === field;
    });
    return found
      ? `${found.nombre}, ${found.estado}`
      : "Ubicación no encontrada";
  }

  // If field is an ObjectId object, convert to string and find
  if (typeof field === "object" && field._id) {
    const found = list.find((l) => {
      const fieldId = typeof field._id === 'string' ? field._id : field._id.toString();
      const listId = typeof l._id === 'string' ? l._id : l._id.toString();
      return listId === fieldId;
    });
    return found
      ? `${found.nombre}, ${found.estado}`
      : "Ubicación no encontrada";
  }

  // Fallback
  return "Ubicación no encontrada";
};

export const fetchIntegrations = async () => {
  try {
    const response = await authFetch(`${baseUrl}/integrations`, {
      method: "GET",
      credentials: "include",
    });
    if (!response.ok) throw new Error("Failed to fetch integrations");
    return await response.json();
  } catch (e) {
    console.error("Error fetching integrations:", e);
    return [];
  }
};

export const createIntegration = async (data) => {
  try {
    const response = await authFetch(`${baseUrl}/integrations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
      credentials: "include",
    });
    if (!response.ok) throw new Error("Failed to create integration");
    return await response.json();
  } catch (e) {
    console.error("Error creating integration:", e);
    throw e;
  }
};

export const updateIntegration = async (id, data) => {
  try {
    const response = await authFetch(`${baseUrl}/integrations/${id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
      credentials: "include",
    });
    if (!response.ok) throw new Error("Failed to update integration");
    return await response.json();
  } catch (e) {
    console.error("Error updating integration:", e);
    throw e;
  }
};

export const deleteIntegration = async (id) => {
  try {
    const response = await authFetch(`${baseUrl}/integrations/${id}`, {
      method: "DELETE",
      credentials: "include",
    });
    if (!response.ok) throw new Error("Failed to delete integration");
    return await response.json();
  } catch (e) {
    console.error("Error deleting integration:", e);
    throw e;
  }
};

export const fetchVehicleMappings = async (integrationId) => {
  try {
    const response = await authFetch(`${baseUrl}/integrations/${integrationId}/vehicles`, {
      method: "GET",
      credentials: "include",
    });
    if (!response.ok) throw new Error("Failed to fetch vehicle mappings");
    return await response.json();
  } catch (e) {
    console.error("Error fetching vehicle mappings:", e);
    return [];
  }
};

export const upsertVehicleMappings = async (integrationId, vehicles) => {
  try {
    const response = await authFetch(`${baseUrl}/integrations/${integrationId}/vehicles`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ vehicles }),
      credentials: "include",
    });
    if (!response.ok) throw new Error("Failed to upsert vehicle mappings");
    return await response.json();
  } catch (e) {
    console.error("Error upserting vehicle mappings:", e);
    throw e;
  }
};

export const importToWialon = async (integrationId, mappingIds = []) => {
  try {
    const response = await authFetch(`${baseUrl}/integrations/${integrationId}/import-to-wialon`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mappingIds }),
      credentials: "include",
    });
    if (!response.ok) throw new Error("Failed to trigger Wialon import");
    return await response.json();
  } catch (e) {
    console.error("Error triggering Wialon import:", e);
    throw e;
  }
};

export const testInbound = async (integrationId, body = {}) => {
  const response = await authFetch(`${baseUrl}/integrations/${integrationId}/test-inbound`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    credentials: "include",
  });
  return await response.json();
};

export const flushWialon = async (integrationId) => {
  const response = await authFetch(`${baseUrl}/integrations/${integrationId}/flush-wialon`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
  });
  return await response.json();
};

// ── BLE tags + sightings (BLE Intacsep) ──────────────────────────────────────

export const fetchBleTags = async ({ active, unassigned, bitacora, cliente, mac } = {}) => {
  const params = new URLSearchParams();
  if (active === true) params.set("active", "true");
  if (active === false) params.set("active", "false");
  if (unassigned === true) params.set("unassigned", "true");
  if (bitacora) params.set("bitacora", bitacora);
  if (cliente) params.set("cliente", cliente);
  if (mac) params.set("mac", mac);
  const qs = params.toString();
  const response = await authFetch(`${baseUrl}/ble-tags${qs ? `?${qs}` : ""}`, {
    method: "GET",
  });
  if (!response.ok) throw new Error("Failed to fetch BLE tags");
  return await response.json();
};

export const fetchBitacoraBleTags = async (bitacoraMongoId) => {
  const response = await authFetch(`${baseUrl}/bitacoras/${bitacoraMongoId}/ble-tags`, {
    method: "GET",
  });
  if (!response.ok) throw new Error("Failed to fetch bitácora BLE tags");
  return await response.json();
};

export const linkBleTagToBitacora = async (bitacoraMongoId, payload) => {
  const response = await authFetch(`${baseUrl}/bitacoras/${bitacoraMongoId}/ble-tags`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error || "Failed to link BLE tag");
  }
  return await response.json();
};

export const unlinkBleTagFromBitacora = async (bitacoraMongoId, bleId) => {
  const response = await authFetch(
    `${baseUrl}/bitacoras/${bitacoraMongoId}/ble-tags/${encodeURIComponent(bleId)}`,
    { method: "DELETE" },
  );
  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error || "Failed to unlink BLE tag");
  }
  return await response.json();
};

export const upsertBleTag = async (payload) => {
  const response = await authFetch(`${baseUrl}/ble-tags`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error || "Failed to save BLE tag");
  }
  return await response.json();
};

export const bindBleTagRadio = async (bleId, radioIds, name = null) => {
  const response = await authFetch(`${baseUrl}/ble-tags/${encodeURIComponent(bleId)}/radio`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ radioIds, name }),
  });
  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error || "Failed to save BLE radio id");
  }
  return await response.json();
};

export const deleteBleTag = async (bleId) => {
  const response = await authFetch(`${baseUrl}/ble-tags/${encodeURIComponent(bleId)}`, {
    method: "DELETE",
  });
  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error || "Failed to delete BLE tag");
  }
  return await response.json();
};

export const fetchBleSightings = async ({ bleId, limit = 100, since } = {}) => {
  const params = new URLSearchParams();
  if (bleId) params.set("bleId", bleId);
  if (limit) params.set("limit", String(limit));
  if (since) params.set("since", since);
  const response = await authFetch(`${baseUrl}/ble-sightings?${params.toString()}`, {
    method: "GET",
  });
  if (!response.ok) throw new Error("Failed to fetch BLE sightings");
  return await response.json();
};

const readBleApiError = async (response, fallback) => {
  const text = await response.text().catch(() => "");
  try {
    const err = JSON.parse(text);
    if (err?.error) return err.error;
    if (err?.message) return err.message;
  } catch {
    /* HTML or empty body */
  }
  return fallback;
};

export const createBleLocateRequest = async (bleId, mac = null) => {
  const response = await authFetch(`${baseUrl}/ble-locate-requests`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ bleId, mac }),
  });
  if (!response.ok) {
    throw new Error(await readBleApiError(response, "Failed to request BLE location"));
  }
  return await response.json();
};

export const fetchBleLocateRequest = async (id) => {
  const response = await authFetch(`${baseUrl}/ble-locate-requests/${encodeURIComponent(id)}`, {
    method: "GET",
  });
  if (!response.ok) {
    throw new Error(await readBleApiError(response, "Failed to fetch BLE locate request"));
  }
  return await response.json();
};

export const fetchPendingBleLocateRequests = async () => {
  const response = await authFetch(`${baseUrl}/ble-locate-requests?pending=1`, {
    method: "GET",
  });
  if (!response.ok) {
    throw new Error(await readBleApiError(response, "Failed to fetch pending BLE locate requests"));
  }
  return await response.json();
};

export const createBleSighting = async (payload) => {
  const response = await authFetch(`${baseUrl}/ble-sightings`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error || "Failed to save BLE sighting");
  }
  return await response.json();
};

export const clearBleSightings = async ({ bleId, all = false } = {}) => {
  const params = new URLSearchParams();
  if (bleId) params.set("bleId", bleId);
  if (all && !bleId) params.set("all", "1");
  const qs = params.toString();
  const response = await authFetch(`${baseUrl}/ble-sightings${qs ? `?${qs}` : ""}`, {
    method: "DELETE",
  });
  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error || "Failed to clear BLE sightings");
  }
  return await response.json();
};

// ── BLE scanners (native Android reader) ─────────────────────────────────────

const bleScannerError = async (response, fallback) => {
  const err = await response.json().catch(() => ({}));
  const detail = err.error || err.message || fallback;
  if (response.status === 404) {
    return new Error("El servidor aún no tiene la ruta de escáneres BLE. Hay que publicar el API nuevo.");
  }
  if (response.status === 401) {
    return new Error(detail === "Unauthorized: Token missing" || detail === "Unauthorized: Invalid token"
      ? "Sesión no válida para leer escáneres. Cierra sesión, vuelve a entrar e inténtalo de nuevo."
      : detail);
  }
  return new Error(`${detail} (HTTP ${response.status})`);
};

export const fetchBleScanners = async () => {
  const response = await authFetch(`${baseUrl}/ble-scanners`, { method: "GET" });
  if (!response.ok) {
    throw await bleScannerError(response, "No se pudieron cargar los escáneres BLE");
  }
  return await response.json();
};

export const fetchBleScannerDevices = async () => {
  const response = await authFetch(`${baseUrl}/ble-scanner-devices`, { method: "GET" });
  if (!response.ok) {
    throw await bleScannerError(response, "No se pudieron cargar las sesiones del lector Android");
  }
  return await response.json();
};

export const updateBleScanner = async (id, payload) => {
  const response = await authFetch(`${baseUrl}/ble-scanners/${id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error || "Failed to update BLE scanner");
  }
  return await response.json();
};

export const deleteBleScanner = async (id) => {
  const response = await authFetch(`${baseUrl}/ble-scanners/${id}`, {
    method: "DELETE",
  });
  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error || "Failed to delete BLE scanner");
  }
  return await response.json();
};