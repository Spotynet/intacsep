import {Fragment, useEffect, useRef, useState} from "react";
import PropTypes from "prop-types";
import ModalTemplate from "../ModalTemplate";
import {Select} from "../Select";
import {TextInput} from "../TextInput";
import CellBadge from "../CellBadge";
import {isMacTagId} from "./bleMac";

const STEPS = [
  {id: 1, label: "Identificar"},
  {id: 2, label: "Datos"},
];

const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

const getDialog = () => document.querySelector(".ble-wizard-modal");

const listFocusable = (root) => {
  if (!root) return [];
  return [...root.querySelectorAll(FOCUSABLE)].filter((el) => {
    if (el.closest("[hidden], [aria-hidden='true']")) return false;
    const style = window.getComputedStyle(el);
    return style.visibility !== "hidden" && style.display !== "none" && el.getClientRects().length > 0;
  });
};

const BleTagRegisterWizard = ({
  open,
  step,
  macInput,
  macSearchActive,
  selectedBleId,
  existingTag,
  bindSuggested,
  boundDevice,
  label,
  folioBle,
  cliente,
  txIntervalSeg,
  clientOptions,
  clientsLoading,
  clientsError,
  onReloadClients,
  selectedClientBle,
  statusMsg,
  errorMsg,
  saving,
  qrOpen,
  onClose,
  onBack,
  onMacInput,
  onFindByMac,
  onOpenQr,
  onConfirmBind,
  onRejectBind,
  onLabel,
  onFolio,
  onCliente,
  onTxInterval,
  onSubmit,
}) => {
  const previousFocusRef = useRef(null);
  const statusRef = useRef(null);
  const macRef = useRef(null);
  const labelRef = useRef(null);
  const confirmBindRef = useRef(null);
  const [slideDirection, setSlideDirection] = useState("forward");
  const prevStepRef = useRef(step);
  const [localError, setLocalError] = useState("");

  const canContinueIdentify = !!selectedBleId && !existingTag && !bindSuggested;
  const macOnly = isMacTagId(selectedBleId);
  const displayError = errorMsg || localError;
  const currentStep = STEPS.find((item) => item.id === step) || STEPS[0];

  useEffect(() => {
    if (step === prevStepRef.current) return;
    setSlideDirection(step > prevStepRef.current ? "forward" : "backward");
    prevStepRef.current = step;
  }, [step]);

  useEffect(() => {
    if (!open) {
      setLocalError("");
      prevStepRef.current = 1;
      setSlideDirection("forward");
    }
  }, [open]);

  useEffect(() => {
    if (open) setLocalError("");
  }, [open, step, selectedBleId, existingTag, bindSuggested]);

  useEffect(() => {
    if (!open) return undefined;
    previousFocusRef.current = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    return () => {
      document.body.style.overflow = previousOverflow;
      const previous = previousFocusRef.current;
      if (previous && document.contains(previous) && typeof previous.focus === "function") {
        previous.focus();
      }
    };
  }, [open]);

  useEffect(() => {
    if (!open || qrOpen) return undefined;

    const getStepTarget = () => {
      if (step === 1 && bindSuggested) return confirmBindRef.current;
      if (step === 1) return macRef.current;
      if (step === 2) {
        return getDialog()?.querySelector(".ble-wizard__form .pselect__control") || null;
      }
      return null;
    };

    const ensureFocus = () => {
      const target = getStepTarget();
      if (!target || document.activeElement === target) return;
      target.focus();
    };

    const frame = window.requestAnimationFrame(ensureFocus);
    const retry = window.setTimeout(ensureFocus, 80);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(retry);
    };
  }, [open, qrOpen, step, bindSuggested]);

  useEffect(() => {
    if (!open || qrOpen || !displayError) return undefined;
    const timer = window.setTimeout(() => statusRef.current?.focus(), 90);
    return () => window.clearTimeout(timer);
  }, [open, qrOpen, displayError]);

  useEffect(() => {
    if (!open || qrOpen || step !== 2 || !cliente) return undefined;
    const timer = window.setTimeout(() => labelRef.current?.focus(), 40);
    return () => window.clearTimeout(timer);
  }, [open, qrOpen, step, cliente]);

  useEffect(() => {
    if (!open) return undefined;

    const onKeyDown = (event) => {
      if (qrOpen) return;
      if (event.key === "Escape") {
        if (document.querySelector(".pselect__menu")) return;
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== "Tab") return;
      const dialog = getDialog();
      const nodes = listFocusable(dialog);
      if (!nodes.length) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !dialog.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !dialog.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, qrOpen, onClose]);

  if (!open) return null;

  const handleSubmit = (e) => {
    e.preventDefault();
    if (step === 1) {
      if (canContinueIdentify) onConfirmBind();
      return;
    }
    if (step !== 2) return;
    if (!cliente) {
      setLocalError("Selecciona el cliente al que se asignará el tag.");
      getDialog()?.querySelector(".ble-wizard__form .pselect__control")?.focus();
      return;
    }
    if (!String(label || "").trim()) {
      setLocalError("La etiqueta es obligatoria.");
      labelRef.current?.focus();
      return;
    }
    onSubmit();
  };

  const continueHint = (() => {
    if (step !== 1) return "";
    if (existingTag) return "Esta MAC ya está en inventario. Escribe otra para registrar un tag distinto.";
    if (bindSuggested) return "Confirma que el iBeacon cercano es el tag que tienes en la mano.";
    if (canContinueIdentify && macOnly) return "MAC lista. Continúa para asignar cliente y etiqueta.";
    if (canContinueIdentify) return "Tag identificado. Continúa para asignar cliente y etiqueta.";
    return "Escanea el QR o escribe la MAC impresa.";
  })();

  return (
    <ModalTemplate
      show={open}
      title={
        <div className="ble-wizard-title">
          <span className="ble-wizard-title__icon" aria-hidden="true">
            <i className="fa-solid fa-broadcast-tower" />
          </span>
          <div>
            <h2>Registrar tag BLE</h2>
            <p>
              Paso {step} de {STEPS.length} · {currentStep.label}
            </p>
          </div>
        </div>
      }
      onClose={onClose}
      onSubmit={handleSubmit}
      hideFooter
      extraWide
      elevated
      className="ble-wizard-modal"
      formId="ble-register-wizard-form"
    >
      <div className="wizard-steps" aria-hidden="true">
        {STEPS.map((item, index) => (
          <Fragment key={item.id}>
            <div
              className={`wizard-step ${step === item.id ? "active" : ""} ${
                step > item.id ? "completed" : ""
              }`}
            >
              <div className="wizard-step-circle">
                {step > item.id ? <i className="fa-solid fa-check" /> : <span>{item.id}</span>}
              </div>
              <span className="wizard-step-label">{item.label}</span>
            </div>
            {index < STEPS.length - 1 && (
              <div className={`wizard-step-connector ${step > item.id ? "completed" : ""}`} />
            )}
          </Fragment>
        ))}
      </div>

      <div className="wizard-numeric-indicator">
        Paso {step} de {STEPS.length} — {currentStep.label}
      </div>

      {(displayError || statusMsg) && (
        <div
          ref={statusRef}
          className={`ble-wizard__status ${displayError ? "is-error" : ""}`}
          role={displayError ? "alert" : "status"}
          aria-live={displayError ? "assertive" : "polite"}
          tabIndex={-1}
        >
          <i
            className={`fa-solid ${displayError ? "fa-circle-exclamation" : "fa-circle-info"}`}
            aria-hidden="true"
          />
          <span>{displayError || statusMsg}</span>
        </div>
      )}

      <div
        key={`ble-step-${step}`}
        className={`wizard-step-content slide-${slideDirection}`}
      >
        {step === 1 && (
          <div className="ble-wizard__panel">
            <div className="ble-wizard__lead">
              <h3>Identifica el tag</h3>
            </div>
            <div className="ble-wizard__mac-card">
              <TextInput
                id="ble-wizard-mac"
                inputRef={macRef}
                label="MAC del tag"
                placeholder="F0:C8:AA:BB:CC:DD"
                value={macInput}
                onChange={(e) => onMacInput(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                autoCapitalize="characters"
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    onFindByMac();
                  }
                }}
              />
              <div className="ble-wizard__toolbar">
                <button type="button" className="btn btn-outline-secondary" onClick={onOpenQr}>
                  <i className="fa-solid fa-camera" aria-hidden="true" />
                  Abrir cámara
                </button>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => onFindByMac()}
                >
                  Buscar por MAC
                </button>
              </div>
            </div>
            {macSearchActive && (
              <div className="ble-wizard__pulse" role="status">
                <i className="fa-solid fa-spinner fa-spin" aria-hidden="true" />
                Buscando el tag {macInput}…
              </div>
            )}
            {existingTag && (
              <div className="ble-wizard__found is-existing">
                <CellBadge label="Ya registrado" variant="green" />
                <strong>{existingTag.label}</strong>
                <span>
                  {existingTag.mac || "sin MAC"} · {existingTag.cliente || "sin cliente"}
                </span>
              </div>
            )}
            {selectedBleId && !existingTag && (
              <div className={`ble-wizard__found ${bindSuggested ? "is-confirm" : "is-bound"}`}>
                <CellBadge
                  label={bindSuggested ? "Confirmar tag" : macOnly ? "Por MAC" : "Enlazado"}
                  variant={bindSuggested ? "yellow" : "blue"}
                />
                <strong>
                  {macOnly ? `MAC ${macInput}` : boundDevice?.name || "iBeacon cercano"}
                </strong>
                <code>{selectedBleId}</code>
                {bindSuggested && (
                  <div className="ble-wizard__toolbar">
                    <button
                      ref={confirmBindRef}
                      type="button"
                      className="btn btn-primary"
                      onClick={onConfirmBind}
                    >
                      Sí, es este tag
                    </button>
                    <button type="button" className="btn btn-outline-secondary" onClick={onRejectBind}>
                      No es este · usar solo MAC
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {step === 2 && (
          <div className="ble-wizard__panel">
            <div className="ble-wizard__lead">
              <h3>Asigna el tag al inventario</h3>
            </div>
            <div className="ble-wizard__identity">
              <div>
                <span>ID Bluetooth</span>
                <code>{selectedBleId || "—"}</code>
                {macOnly && <small>Identificado por MAC; se enlaza al detectarlo por Bluetooth.</small>}
              </div>
              <TextInput
                readOnly={macOnly}
                label={macOnly ? "MAC" : "MAC (opcional)"}
                placeholder="F0:C8:AA:BB:CC:DD"
                value={macInput}
                onChange={(e) => onMacInput(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                autoCapitalize="characters"
              />
            </div>
            <div className="ble-wizard__form">
              <Select
                label="Cliente *"
                placeholder={
                  clientsLoading && !clientOptions.length
                    ? "Cargando clientes…"
                    : clientOptions.length
                      ? "Selecciona el cliente que usará el tag"
                      : "Ningún cliente con BLE activado"
                }
                value={cliente || null}
                onChange={(v) => onCliente(v || "")}
                options={clientOptions}
                searchable
                loading={clientsLoading}
                emptyText={
                  clientsError || "Ningún cliente con BLE activado. Actívalo en Configuración › Clientes."
                }
              />
              {clientsError && (
                <p className="ble-wizard__hint">
                  {clientsError}{" "}
                  {onReloadClients && (
                    <button type="button" className="btn btn-link p-0 align-baseline" onClick={onReloadClients}>
                      Reintentar
                    </button>
                  )}
                </p>
              )}
              {cliente && (
                <p className="ble-wizard__hint">
                  Reporte en app: {selectedClientBle.posicionIntervaloSeg} s · Eventos BLE:{" "}
                  {selectedClientBle.eventosEnabled ? "sí" : "no"}
                </p>
              )}
              <TextInput
                id="ble-wizard-label"
                inputRef={labelRef}
                label="Etiqueta *"
                placeholder="Tarima 12 / Remolque XYZ"
                value={label}
                onChange={(e) => onLabel(e.target.value)}
              />
              <div className="ble-wizard__optional">
                <span>Opcional</span>
                <div className="wizard-grid-2">
                  <TextInput
                    label="Folio BLE"
                    placeholder="Folio del tag"
                    value={folioBle}
                    onChange={(e) => onFolio(e.target.value)}
                  />
                  <TextInput
                    label="Intervalo de transmisión (s)"
                    type="number"
                    placeholder="1–60"
                    value={txIntervalSeg}
                    onChange={(e) => onTxInterval(e.target.value)}
                  />
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="wizard-footer ble-wizard__footer">
        <button
          type="button"
          className="btn btn-outline-secondary"
          onClick={step === 1 ? onClose : onBack}
          disabled={saving}
        >
          {step === 1 ? (
            <>
              <i className="fa-solid fa-xmark" />
              Cancelar
            </>
          ) : (
            <>
              <i className="fa-solid fa-arrow-left" />
              Anterior
            </>
          )}
        </button>
        {step === 1 && (
          <div className="ble-wizard__footer-next">
            <span>{continueHint}</span>
            <button
              type="button"
              className="btn btn-primary"
              onClick={onConfirmBind}
              disabled={!canContinueIdentify}
            >
              Continuar
              <i className="fa-solid fa-arrow-right" />
            </button>
          </div>
        )}
        {step === 2 && (
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? (
              <>
                <i className="fa-solid fa-spinner fa-spin" />
                Guardando…
              </>
            ) : (
              <>
                <i className="fa-solid fa-check" />
                Registrar tag
              </>
            )}
          </button>
        )}
      </div>
    </ModalTemplate>
  );
};

BleTagRegisterWizard.propTypes = {
  open: PropTypes.bool,
  step: PropTypes.number,
  macInput: PropTypes.string,
  macSearchActive: PropTypes.bool,
  selectedBleId: PropTypes.string,
  existingTag: PropTypes.object,
  bindSuggested: PropTypes.bool,
  boundDevice: PropTypes.object,
  label: PropTypes.string,
  folioBle: PropTypes.string,
  cliente: PropTypes.string,
  txIntervalSeg: PropTypes.string,
  clientOptions: PropTypes.array,
  clientsLoading: PropTypes.bool,
  clientsError: PropTypes.string,
  onReloadClients: PropTypes.func,
  selectedClientBle: PropTypes.object,
  statusMsg: PropTypes.string,
  errorMsg: PropTypes.string,
  saving: PropTypes.bool,
  qrOpen: PropTypes.bool,
  onClose: PropTypes.func,
  onBack: PropTypes.func,
  onMacInput: PropTypes.func,
  onFindByMac: PropTypes.func,
  onOpenQr: PropTypes.func,
  onConfirmBind: PropTypes.func,
  onRejectBind: PropTypes.func,
  onLabel: PropTypes.func,
  onFolio: PropTypes.func,
  onCliente: PropTypes.func,
  onTxInterval: PropTypes.func,
  onSubmit: PropTypes.func,
};

export default BleTagRegisterWizard;
