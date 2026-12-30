import mongoose from "mongoose";

/**
 * One detection of a registered (or unknown) BLE tag by a phone/gateway.
 * Used by BLE Intacsep; can drive patio/bitácora presence events.
 */
const BleSightingSchema = new mongoose.Schema(
  {
    bleId: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    bleTag: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "BleTag",
      default: null,
      index: true,
    },
    label: {
      type: String,
      trim: true,
      default: null,
    },
    rssi: {
      type: Number,
      default: null,
    },
    lat: {
      type: Number,
      default: null,
    },
    lng: {
      type: Number,
      default: null,
    },
    accuracy: {
      type: Number,
      default: null,
    },
    seenAt: {
      type: Date,
      required: true,
      default: Date.now,
      index: true,
    },
    source: {
      type: String,
      trim: true,
      enum: ["phone", "requestDevice", "leScan", "automate", "android", "mock", "gateway", "unknown"],
      default: "phone",
    },
    /** When source is android (or legacy automate), the BleScanner id that posted the detection. */
    scanner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "BleScanner",
      default: null,
      index: true,
    },
    reportedBy: {
      type: String,
      trim: true,
      default: null,
    },
  },
  {timestamps: true}
);

BleSightingSchema.index({bleId: 1, seenAt: -1});
BleSightingSchema.index({seenAt: -1});

const BleSighting = mongoose.model("BleSighting", BleSightingSchema);
export default BleSighting;
