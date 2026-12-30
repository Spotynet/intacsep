import mongoose from "mongoose";

/**
 * Registered Android reader (or gateway) that periodically scans HoneyComm BLE
 * tags and posts phone GPS to Intacsep via POST /ble-scanner/:scannerKey with a
 * Bearer token. The pilot APK uses one shared scanner for every install.
 *
 * The plaintext token is only returned when the scanner is created. We keep a
 * bcrypt hash on the document so the token is never retrievable afterwards.
 */
const BleScannerSchema = new mongoose.Schema(
  {
    /** Human label shown in the BLE Intacsep admin ("Android operador Juan"). */
    name: {
      type: String,
      required: true,
      trim: true,
    },
    /** Optional operator identifier (email / username of the phone's owner). */
    operator: {
      type: String,
      trim: true,
      default: null,
    },
    /** URL slug used in /ble-scanner/:scannerKey. 16 hex chars (8 bytes). */
    scannerKey: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      index: true,
    },
    /** bcrypt hash of the Bearer token. Plain token only returned on create. */
    tokenHash: {
      type: String,
      required: true,
    },
    /** Deactivated scanners stop ingesting (401) without losing their history. */
    active: {
      type: Boolean,
      default: true,
    },
    createdBy: {
      type: String,
      trim: true,
      default: null,
    },
    lastSeenAt: {
      type: Date,
      default: null,
      index: true,
    },
    /** Last known GPS / IP for ops debugging. */
    lastLat: {type: Number, default: null},
    lastLng: {type: Number, default: null},
    lastAccuracy: {type: Number, default: null},
    lastIp: {type: String, trim: true, default: null},
    /** Counters so ops can see the scanner is actually reporting. */
    totalReports: {type: Number, default: 0},
    totalSightings: {type: Number, default: 0},
    /** Last accepted POST, so the admin panel can show what the phone sent. */
    lastReport: {type: mongoose.Schema.Types.Mixed, default: null},
  },
  {timestamps: true},
);

BleScannerSchema.index({active: 1, updatedAt: -1});

const BleScanner = mongoose.model("BleScanner", BleScannerSchema);
export default BleScanner;
