import mongoose from "mongoose";

/**
 * Registry of BLE beacons (HoneyComm H8 / H1).
 * Linking to a Bitacora inherits cliente / transportes / GPS context from that bitácora.
 */
const BleTagSchema = new mongoose.Schema(
  {
    bleId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      index: true,
    },
    label: {
      type: String,
      required: true,
      trim: true,
    },
    name: {
      type: String,
      trim: true,
      default: null,
    },
    /** Folio BLE (UI label); stored historically as placa. */
    placa: {
      type: String,
      trim: true,
      uppercase: true,
      default: null,
    },
    /** Printed / QR MAC of HoneyComm tags. Chrome does not expose this over Web Bluetooth. */
    mac: {
      type: String,
      trim: true,
      uppercase: true,
    },
    /**
     * Radio identities learned from a nearby advertisement (iBeacon id and/or
     * Chrome device id). Lets later LE scans match a tag registered only by MAC.
     */
    radioIds: {
      type: [String],
      default: [],
    },
    /** Client that owns / may use this tag (matches Bitacora.cliente = razon_social). */
    cliente: {
      type: String,
      trim: true,
      default: null,
      index: true,
    },
    clienteId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Client",
      default: null,
      index: true,
    },
    /** Optional link to a transporte embedded in the bitácora (display id). */
    transporteId: {
      type: String,
      trim: true,
      default: null,
    },
    /** Stable transporte.internalId when linked to a bitácora transporte. */
    transporteInternalId: {
      type: String,
      trim: true,
      default: null,
      index: true,
    },
    /** Mongo ObjectId of the Bitacora this tag belongs to. */
    bitacora: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Bitacora",
      default: null,
      index: true,
    },
    /** Denormalized Bitacora.bitacora_id for display/search. */
    bitacoraId: {
      type: String,
      trim: true,
      default: null,
      index: true,
    },
    notes: {
      type: String,
      trim: true,
      default: null,
    },
    active: {
      type: Boolean,
      default: true,
    },
    registeredBy: {
      type: String,
      trim: true,
      default: null,
    },
    linkedAt: {
      type: Date,
      default: null,
    },
    linkedBy: {
      type: String,
      trim: true,
      default: null,
    },
    /** Expected hardware advertising / transmission interval (seconds). */
    txIntervalSeg: {
      type: Number,
      min: 1,
      max: 60,
      default: null,
    },
    /** How the tx interval was set: inventory only vs programmed on device. */
    txIntervalStatus: {
      type: String,
      enum: ["unknown", "configured", "programmed_gatt", "programmed_manual"],
      default: "unknown",
    },
    txIntervalProgrammedAt: {
      type: Date,
      default: null,
    },
    /** Last receiver coordinates assigned after a MAC match. */
    lastLat: {type: Number, default: null},
    lastLng: {type: Number, default: null},
    lastAccuracy: {type: Number, default: null},
    lastSeenAt: {type: Date, default: null},
    lastSource: {type: String, trim: true, default: null},
    txIntervalProgrammedBy: {
      type: String,
      trim: true,
      default: null,
    },
    txIntervalLastError: {
      type: String,
      trim: true,
      default: null,
    },
  },
  {timestamps: true}
);

BleTagSchema.index({placa: 1});
BleTagSchema.index({mac: 1}, {unique: true, sparse: true});
BleTagSchema.index({cliente: 1, active: 1});
BleTagSchema.index({active: 1, updatedAt: -1});
BleTagSchema.index({bitacora: 1, active: 1});

const BleTag = mongoose.model("BleTag", BleTagSchema);
export default BleTag;
