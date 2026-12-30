import mongoose from "mongoose";

/**
 * A locate request created from any Intacsep session, including desktop.
 * An open Chrome Android session near the tag fulfills it by posting a sighting.
 */
const BleLocateRequestSchema = new mongoose.Schema(
  {
    bleId: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    label: {
      type: String,
      trim: true,
      default: null,
    },
    requestedBy: {
      type: String,
      trim: true,
      default: null,
    },
    status: {
      type: String,
      enum: ["pending", "fulfilled", "expired"],
      default: "pending",
      index: true,
    },
    expiresAt: {
      type: Date,
      required: true,
      index: true,
    },
    fulfilledAt: {
      type: Date,
      default: null,
    },
    fulfilledBy: {
      type: String,
      trim: true,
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
    seenAt: {
      type: Date,
      default: null,
    },
  },
  {timestamps: true},
);

BleLocateRequestSchema.index({status: 1, expiresAt: 1});

const BleLocateRequest = mongoose.model("BleLocateRequest", BleLocateRequestSchema);
export default BleLocateRequest;
