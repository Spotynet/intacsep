// models/Client.js
import mongoose, { mongo } from "mongoose";

const clientSchema = new mongoose.Schema(
    {
        alcaldia: String,
        calle: String,
        ciudad: String,
        clave_pais: String,
        codigo_postal: String,
        colonia: String,
        ID_Cliente: { type: String, required: true },
        numericId: { type: Number, required: true },
        num_ext: String,
        num_int: String,
        razon_social: String,
        RFC: String,

        contacto: {
            nombres: { type: String, required: true },
            apellidos: { type: String, required: true },
            telefono: String,
            email: { type: String, required: true },
            pais: String,
        },

        /** BLE Intacsep — per-client feature flags and polling. */
        ble: {
            /** Allow BLE tags / tab for this client. */
            enabled: { type: Boolean, default: false },
            /** Allow creating bitácora events from BLE detections. */
            eventosEnabled: { type: Boolean, default: false },
            /** Seconds between position/presence polls for this client's tags. */
            posicionIntervaloSeg: { type: Number, default: 30, min: 5 },
        },
    },
    { timestamps: true }
);

const Client = mongoose.model("Client", clientSchema);
export default Client;
