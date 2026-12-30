import mongoose from "mongoose";

/**
 * One Android reader install. All APKs share the same BleScanner credential,
 * so each phone is identified by the deviceId it sends on every report.
 */
const BleScannerDeviceSchema = new mongoose.Schema(
  {
    deviceId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      index: true,
    },
    scanner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "BleScanner",
      default: null,
      index: true,
    },
    lastSeenAt: {
      type: Date,
      default: null,
      index: true,
    },
    lastLat: {type: Number, default: null},
    lastLng: {type: Number, default: null},
    lastAccuracy: {type: Number, default: null},
    lastIp: {type: String, trim: true, default: null},
    totalReports: {type: Number, default: 0},
    totalSightings: {type: Number, default: 0},
    lastReport: {type: mongoose.Schema.Types.Mixed, default: null},
  },
  {timestamps: true},
);

BleScannerDeviceSchema.index({lastSeenAt: -1});

const BleScannerDevice = mongoose.model("BleScannerDevice", BleScannerDeviceSchema);
export default BleScannerDevice;
