import {useMemo} from "react";
import PropTypes from "prop-types";
import DataTable from "../DataTable";
import CellBadge from "../CellBadge";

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

const BleTagInventoryList = ({
  tags,
  loading,
  canRegister,
  canDelete,
  programmingBleId,
  onDelete,
  onProgram,
  onMarkHc,
  onLocate,
  locatingBleId,
  emptyMessage,
}) => {
  const columns = useMemo(
    () => [
      {
        key: "label",
        header: "Etiqueta",
        width: "14%",
        render: (row) => <strong title={row.label}>{row.label || "—"}</strong>,
      },
      {
        key: "mac",
        header: "MAC",
        width: "13%",
        render: (row) => row.mac || "—",
      },
      {
        key: "placa",
        header: "Folio",
        width: "10%",
        render: (row) => row.placa || "—",
      },
      {
        key: "cliente",
        header: "Cliente",
        width: "9%",
        render: (row) => row.cliente || "—",
      },
      {
        key: "estado",
        header: "Estado",
        width: "13%",
        render: (row) => {
          const linked = !!(row.bitacora || row.bitacoraId);
          return (
            <CellBadge
              label={linked ? `Bitácora ${row.bitacoraId || ""}`.trim() : "Libre"}
              variant={linked ? "blue" : "gray"}
            />
          );
        },
      },
      {
        key: "visto",
        header: "Última vista",
        width: "14%",
        render: (row) => {
          const seen = formatTime(row.lastSighting?.seenAt || row.lastSeenAt);
          const lat = row.lastSighting?.lat ?? row.lastLat;
          const lng = row.lastSighting?.lng ?? row.lastLng;
          if (lat == null || lng == null) return seen;
          return `${seen} · ${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}`;
        },
      },
      {
        key: "tx",
        header: "Tx",
        width: "13%",
        render: (row) => {
          const interval = row.txIntervalSeg != null ? `${row.txIntervalSeg} s` : "—";
          const status = TX_STATUS_LABEL[row.txIntervalStatus] || TX_STATUS_LABEL.unknown;
          return `${interval} · ${status}`;
        },
      },
      {
        key: "bleId",
        header: "ID BLE",
        width: "14%",
        render: (row) => (
          <code className="ble-inv-id" title={row.bleId}>
            {row.bleId}
          </code>
        ),
      },
    ],
    [],
  );

  const actions = useMemo(
    () => [
      {
        icon: "fas fa-location-crosshairs",
        className: "action-btn btn-primary",
        title: "Detectar ubicación ahora",
        show: typeof onLocate === "function",
        disabled: (row) => locatingBleId === row.bleId,
        onClick: (row) => onLocate(row),
      },
      {
        icon: "fas fa-broadcast-tower",
        className: "action-btn btn-primary",
        title: "Programar GATT",
        show: (row) => canRegister && row.txIntervalSeg != null,
        disabled: (row) => programmingBleId === row.bleId,
        onClick: (row) => onProgram(row),
      },
      {
        icon: "fas fa-check",
        className: "action-btn btn-primary",
        title: "Marcar HC Connect",
        show: (row) => canRegister && row.txIntervalSeg != null,
        onClick: (row) => onMarkHc(row),
      },
      {
        icon: "fas fa-trash",
        className: "action-btn btn-danger",
        title: "Eliminar",
        show: canDelete,
        onClick: (row) => onDelete(row.bleId),
      },
    ],
    [canRegister, canDelete, programmingBleId, locatingBleId, onProgram, onMarkHc, onDelete, onLocate],
  );

  return (
    <DataTable
      loading={loading}
      maxHeight="100%"
      data={tags}
      columns={columns}
      actions={canRegister || canDelete || typeof onLocate === "function" ? actions : []}
      rowKey="bleId"
      emptyMessage={
        emptyMessage ||
        (loading
          ? "Cargando inventario…"
          : "No se encontraron tags que coincidan con los filtros.")
      }
    />
  );
};

BleTagInventoryList.propTypes = {
  tags: PropTypes.array,
  loading: PropTypes.bool,
  canRegister: PropTypes.bool,
  canDelete: PropTypes.bool,
  programmingBleId: PropTypes.string,
  onDelete: PropTypes.func,
  onProgram: PropTypes.func,
  onMarkHc: PropTypes.func,
  onLocate: PropTypes.func,
  locatingBleId: PropTypes.string,
  emptyMessage: PropTypes.string,
};

export default BleTagInventoryList;
