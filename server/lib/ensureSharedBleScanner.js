import bcrypt from "bcrypt";
import BleScanner from "../models/BleScanner.js";

export const SHARED_BLE_SCANNER_NAME = "Android Intacsep";

/**
 * Upsert the single shared scanner used by every Intacsep BLE reader APK.
 * Token plaintext lives only in env / the APK BuildConfig; Mongo keeps the hash.
 * An admin deactivation is preserved across restarts.
 */
export const ensureSharedBleScanner = async ({
  scannerKey = process.env.BLE_SCANNER_SHARED_KEY,
  token = process.env.BLE_SCANNER_SHARED_TOKEN,
} = {}) => {
  const key = String(scannerKey || "").trim();
  const secret = String(token || "").trim();
  if (!key || !secret) {
    console.warn(
      "BLE shared scanner is not configured. Set BLE_SCANNER_SHARED_KEY and BLE_SCANNER_SHARED_TOKEN.",
    );
    return null;
  }

  const tokenHash = await bcrypt.hash(secret, 10);
  const existing = await BleScanner.findOne({ scannerKey: key });
  if (existing) {
    existing.name = SHARED_BLE_SCANNER_NAME;
    existing.operator = existing.operator || "shared-android";
    existing.tokenHash = tokenHash;
    existing.createdBy = existing.createdBy || "shared-android";
    await existing.save();
    return existing;
  }

  return BleScanner.create({
    name: SHARED_BLE_SCANNER_NAME,
    operator: "shared-android",
    scannerKey: key,
    tokenHash,
    active: true,
    createdBy: "shared-android",
  });
};
