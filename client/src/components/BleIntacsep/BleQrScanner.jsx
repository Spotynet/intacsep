import {useEffect, useRef, useState} from "react";
import {createPortal} from "react-dom";
import PropTypes from "prop-types";
import {parseMacAddress} from "./bleMac";

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const cameraErrorMessage = (err) => {
  switch (err?.name) {
    case "NotAllowedError":
    case "SecurityError":
      return "Permiso de cámara denegado. Actívalo en los ajustes del sitio o escribe la MAC.";
    case "NotFoundError":
    case "OverconstrainedError":
      return "No se encontró una cámara disponible. Escribe la MAC impresa.";
    case "NotReadableError":
      return "La cámara está en uso por otra app. Ciérrala e inténtalo de nuevo.";
    default:
      return err?.message || "No se pudo abrir la cámara.";
  }
};

/**
 * Native BarcodeDetector where available (Chrome Android); otherwise decode
 * frames with jsQR so Samsung Internet, Firefox and iOS Safari also work.
 */
const createQrDecoder = async () => {
  if (typeof window.BarcodeDetector === "function") {
    try {
      const formats = await window.BarcodeDetector.getSupportedFormats?.();
      if (!formats || formats.includes("qr_code")) {
        const detector = new window.BarcodeDetector({formats: ["qr_code"]});
        return async (video) => (await detector.detect(video))?.[0]?.rawValue || null;
      }
    } catch {
      /* fall back to jsQR */
    }
  }
  const {default: jsQR} = await import("jsqr");
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", {willReadFrequently: true});
  return async (video) => {
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (!w || !h) return null;
    const scale = Math.min(1, 720 / Math.max(w, h));
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return jsQR(img.data, img.width, img.height, {inversionAttempts: "attemptBoth"})?.data || null;
  };
};

const BleQrScanner = ({open, onClose, onMac}) => {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const timerRef = useRef(null);
  const onMacRef = useRef(onMac);
  const onCloseRef = useRef(onClose);
  const closeRef = useRef(null);
  const cardRef = useRef(null);
  const previousFocusRef = useRef(null);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("Apunta la cámara al QR del tag.");

  useEffect(() => {
    onMacRef.current = onMac;
  }, [onMac]);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;

    const stop = () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      const stream = streamRef.current;
      streamRef.current = null;
      if (stream) {
        for (const track of stream.getTracks()) track.stop();
      }
      if (videoRef.current) videoRef.current.srcObject = null;
    };

    const start = async () => {
      setError("");
      setStatus("Apunta la cámara al QR del tag.");
      if (!window.isSecureContext) {
        setError("La cámara requiere HTTPS. Abre Intacsep con https:// o escribe la MAC.");
        return;
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        setError("Este navegador no permite usar la cámara. Escribe la MAC.");
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {facingMode: {ideal: "environment"}},
        });
        if (cancelled) {
          for (const track of stream.getTracks()) track.stop();
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
        }

        const decode = await createQrDecoder();
        if (cancelled) return;
        const tick = async () => {
          if (cancelled || !videoRef.current) return;
          try {
            const raw = await decode(videoRef.current);
            const mac = parseMacAddress(raw);
            if (mac) {
              onMacRef.current?.(mac.colon, raw);
              return;
            }
            if (raw) setStatus(`QR leído, pero no es una MAC: ${raw}`);
          } catch {
            /* keep scanning */
          }
          timerRef.current = setTimeout(tick, 250);
        };
        timerRef.current = setTimeout(tick, 300);
      } catch (err) {
        setError(cameraErrorMessage(err));
      }
    };

    void start();
    return () => {
      cancelled = true;
      stop();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    previousFocusRef.current = document.activeElement;
    const frame = window.requestAnimationFrame(() => closeRef.current?.focus());

    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current?.();
        return;
      }
      if (event.key !== "Tab") return;
      const root = cardRef.current;
      if (!root) return;
      const nodes = [...root.querySelectorAll(FOCUSABLE)].filter(
        (el) => el.getClientRects().length > 0,
      );
      if (!nodes.length) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener("keydown", onKeyDown, true);
      const previous = previousFocusRef.current;
      if (previous && document.contains(previous) && typeof previous.focus === "function") {
        previous.focus();
      }
    };
  }, [open]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div className="ble-qr" role="presentation">
      <div className="ble-qr__backdrop" onClick={onClose} />
      <div
        ref={cardRef}
        className="ble-qr__card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ble-qr-title"
      >
        <div className="ble-qr__head">
          <div>
            <strong id="ble-qr-title">Escanear QR / MAC</strong>
            <span>Apunta al código impreso del tag</span>
          </div>
          <button
            ref={closeRef}
            type="button"
            className="pm-close"
            onClick={onClose}
            aria-label="Cerrar escáner"
          >
            ×
          </button>
        </div>
        <div className={`ble-qr__stage ${error ? "is-error" : ""}`}>
          <video ref={videoRef} className="ble-qr__video" playsInline muted />
          <div className="ble-qr__frame" aria-hidden="true" />
          {error && (
            <div className="ble-qr__fallback">
              <i className="fa-solid fa-camera" aria-hidden="true" />
              <strong>Cámara no disponible</strong>
              <span>Cierra esta ventana y escribe la MAC impresa.</span>
            </div>
          )}
        </div>
        <p className={`ble-qr__status ${error ? "is-error" : ""}`} role={error ? "alert" : "status"}>
          {error || status}
        </p>
        <p className="ble-qr__hint">
          El QR de los H1 es la MAC impresa. Chrome no muestra esa MAC en la lista Bluetooth;
          después de leerla, acerca el tag para enlazarlo con su anuncio iBeacon.
        </p>
      </div>
    </div>,
    document.body,
  );
};

BleQrScanner.propTypes = {
  open: PropTypes.bool,
  onClose: PropTypes.func,
  onMac: PropTypes.func,
};

export default BleQrScanner;
