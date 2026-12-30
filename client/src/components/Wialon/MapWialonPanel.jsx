import {useState} from "react";
import WialonMap from "../wialon/WialonMap";

const MapWialonPanel = ({
  searchTerm,
  onSearchTermChange,
  unitIds = null,
  bleMarkers = null,
  className = "",
  isActive = true,
  onComplianceChange,
  onBleRegisterEvent = null,
  onBleLocate = null,
  embedded = false,
  clientFilter = "",
  clientOptions = null,
  onClientFilterChange = null,
  unitClientes = null,
}) => {
  const [internalSearch, setInternalSearch] = useState("");
  const controlled = typeof onSearchTermChange === "function";
  const currentSearch = controlled ? searchTerm || "" : internalSearch;
  const showSearch = !controlled;

  return (
    <div className={`map-wialon-panel${embedded ? " map-wialon-panel--embedded" : ""}`}>
      {showSearch && (
        <input
          type="text"
          className="wialon-map-search"
          placeholder="Buscar unidad o tag..."
          value={currentSearch}
          onChange={(e) => setInternalSearch(e.target.value)}
        />
      )}
      <WialonMap
        searchTerm={currentSearch}
        unitIds={unitIds}
        bleMarkers={bleMarkers}
        className={`${embedded ? "wialon-map-wrapper--embedded" : ""}${className ? ` ${className}` : ""}`.trim()}
        isActive={isActive}
        onComplianceChange={onComplianceChange}
        onBleRegisterEvent={onBleRegisterEvent}
        onBleLocate={onBleLocate}
        clientFilter={clientFilter}
        clientOptions={clientOptions}
        onClientFilterChange={onClientFilterChange}
        unitClientes={unitClientes}
      />
    </div>
  );
};

export default MapWialonPanel;
