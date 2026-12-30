/**
 * BLE scanner ingest tests (native Android reader).
 * Run: node --test services/bleScanner.test.js
 *
 * These tests do NOT boot the Express app. They mirror the matching, throttle
 * and auth logic from POST /ble-scanner/:scannerKey directly so they can run
 * on any environment that can reach MongoDB (the same flow the real route
 * uses internally).
 */
import {describe, it, before, after} from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import bcrypt from "bcrypt";
import dotenv from "dotenv";
import mongoose from "mongoose";
import path from "path";
import {fileURLToPath} from "url";

import BleTag from "../models/BleTag.js";
import BleSighting from "../models/BleSighting.js";
import BleScanner from "../models/BleScanner.js";
import BleScannerDevice from "../models/BleScannerDevice.js";
import {ensureSharedBleScanner, SHARED_BLE_SCANNER_NAME} from "../lib/ensureSharedBleScanner.js";
import {
  BLE_SCANNER_DEVICE_ACTIVE_MS,
  isBleScannerDeviceActive,
  normalizeScannerDeviceId,
  recordBleScannerDevice,
} from "../lib/recordBleScannerDevice.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({path: path.join(__dirname, "../.env")});
dotenv.config({path: path.join(__dirname, "../.env.ble-scanner")});

// ───────── Local copies of the server helpers under test ─────────
// Keep these in sync with server/index.js. If the production route diverges,
// update both together.

const BLE_SCANNER_THROTTLE_MS = 60_000;

const normalizeBleMac = (value) => {
  if (value == null || String(value).trim() === "") return null;
  const raw = String(value).trim();
  const labeled = raw.match(
    /(?:MAC(?:\s*ADDRESS)?|ADDR(?:ESS)?)\s*[:=]?\s*([0-9A-Fa-f:.\-\s]{12,})/i,
  );
  const candidate = (labeled ? labeled[1] : raw).trim();
  if (/[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-/.test(candidate)) return null;
  if (candidate.replace(/[0-9A-Fa-f:.\-\s]/g, "")) return null;
  const hex = candidate.toUpperCase().replace(/[^0-9A-F]/g, "");
  if (hex.length !== 12) return null;
  return hex.match(/.{2}/g).join(":");
};

const bleToNum = (v) => {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const normalizeScannerAdvertisement = (raw) => {
  if (!raw || typeof raw !== "object") return null;
  const macInput =
    raw.mac || raw.address || raw.btAddress || raw.deviceAddress || raw.device_mac || null;
  const mac = normalizeBleMac(macInput);

  const name = raw.name ? String(raw.name).trim() : null;
  const uuid = raw.uuid || raw.proximityUuid || raw.ibeacon_uuid || raw.ib_uuid || null;
  const toInt = (v) => {
    if (v == null || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(n) : null;
  };
  const major = toInt(raw.major ?? raw.ibeacon_major ?? raw.ib_major);
  const minor = toInt(raw.minor ?? raw.ibeacon_minor ?? raw.ib_minor);

  const ibeaconId =
    uuid && major != null && minor != null
      ? `${String(uuid).toUpperCase()}:${major}:${minor}`
      : null;

  return {
    bleIdHint: raw.bleId ? String(raw.bleId).trim() : null,
    mac,
    name,
    ibeaconId,
    rssi: bleToNum(raw.rssi),
    seenAt: raw.seenAt || raw.timestamp || null,
  };
};

const macDerivedMajorMinor = (mac) => {
  const hex = String(mac || "").toUpperCase().replace(/[^0-9A-F]/g, "");
  if (hex.length !== 12) return null;
  return {
    major: parseInt(hex.slice(4, 8), 16),
    minor: parseInt(hex.slice(8, 12), 16),
  };
};

const findTagByHoneyName = async (name) => {
  const match = String(name || "").trim().toUpperCase().match(/(?:KTBB|K)([0-9A-F]{6})\b/);
  if (!match) return null;
  const suffix = match[1];
  const tags = await BleTag.find({active: true, mac: {$nin: [null, ""]}}).select("mac").limit(500).lean();
  const found = tags.find((tag) => String(tag.mac || "").toUpperCase().replace(/[^0-9A-F]/g, "").endsWith(suffix));
  return found ? BleTag.findById(found._id) : null;
};

const findTagByHoneyDerivedBeacon = async (ibeaconId) => {
  const parts = String(ibeaconId || "").split(":");
  if (parts.length < 3) return null;
  const minor = Number(parts.pop());
  const major = Number(parts.pop());
  const uuid = parts.join(":").toUpperCase();
  if (uuid !== TEST_BEACON_UUID || !Number.isFinite(major) || !Number.isFinite(minor)) return null;
  const tags = await BleTag.find({active: true, mac: {$nin: [null, ""]}}).select("mac").limit(500).lean();
  const match = tags.find((tag) => {
    const derived = macDerivedMajorMinor(tag.mac);
    return derived && derived.major === major && derived.minor === minor;
  });
  return match ? BleTag.findById(match._id) : null;
};

const findActiveBleTagForScan = async ({bleIdHint, mac, ibeaconId, name}) => {
  if (bleIdHint) {
    const byHint = await BleTag.findOne({bleId: bleIdHint, active: true});
    if (byHint) return byHint;
  }
  if (mac) {
    const hex = mac.replace(/:/g, "");
    const byMac = await BleTag.findOne({
      active: true,
      $or: [
        {mac},
        {bleId: `mac:${hex}`},
        {bleId: mac},
        {bleId: hex},
        {radioIds: mac},
        {radioIds: `mac:${hex}`},
      ],
    });
    if (byMac) return byMac;
  }
  if (name) {
    const byName = await findTagByHoneyName(name);
    if (byName) return byName;
  }
  if (ibeaconId) {
    const byIb = await BleTag.findOne({
      active: true,
      $or: [{bleId: ibeaconId}, {radioIds: ibeaconId}],
    });
    if (byIb) return byIb;
    const byDerived = await findTagByHoneyDerivedBeacon(ibeaconId);
    if (byDerived) return byDerived;
  }
  return null;
};

/** Simulates the POST /ble-scanner/:scannerKey handler in the tests. */
const simulateIngest = async ({scanner, token, body}) => {
  const current = await BleScanner.findOne({scannerKey: scanner.scannerKey});
  if (!current || !current.active) return {status: 401, reason: "inactive"};
  const ok = await bcrypt.compare(token, current.tokenHash);
  if (!ok) return {status: 401, reason: "bad_token"};

  const raw = Array.isArray(body.sightings) ? body.sightings : [body];
  const saved = [];
  const skipped = {unknown: 0, invalid: 0, throttled: 0};
  const nowTs = Date.now();

  for (const entry of raw) {
    const adv = normalizeScannerAdvertisement(entry);
    if (!adv || (!adv.bleIdHint && !adv.mac && !adv.ibeaconId && !adv.name)) {
      skipped.invalid += 1;
      continue;
    }
    const tag = await findActiveBleTagForScan(adv);
    if (!tag) {
      skipped.unknown += 1;
      continue;
    }
    const last = await BleSighting.findOne({bleId: tag.bleId}).sort({seenAt: -1});
    if (last && nowTs - new Date(last.seenAt).getTime() < BLE_SCANNER_THROTTLE_MS) {
      skipped.throttled += 1;
      continue;
    }
    const sighting = await BleSighting.create({
      bleId: tag.bleId,
      bleTag: tag._id,
      label: tag.label || null,
      rssi: bleToNum(adv.rssi),
      lat: bleToNum(entry.lat) ?? bleToNum(body.lat),
      lng: bleToNum(entry.lng) ?? bleToNum(body.lng),
      accuracy: bleToNum(entry.accuracy) ?? bleToNum(body.accuracy),
      seenAt: entry.seenAt ? new Date(entry.seenAt) : new Date(),
      source: "android",
      scanner: current._id,
      reportedBy: current.operator || current.name,
    });
    saved.push(sighting);
  }

  await BleScanner.updateOne(
    {_id: current._id},
    {
      lastSeenAt: new Date(),
      $inc: {totalReports: 1, totalSightings: saved.length},
    },
  );

  return {status: 200, saved, skipped};
};

// ───────── Fixtures ─────────

const TEST_PREFIX = `test-ble-scan-${Date.now()}`;
const TEST_MAC = "F0:C8:AA:BB:CC:DD";
const TEST_MAC_HEX = TEST_MAC.replace(/:/g, "");
const TEST_BLE_MAC_ID = `mac:${TEST_MAC_HEX}`;
const TEST_BEACON_UUID = "FDA50693-A4E2-4FB1-AFCF-C6EB07647825";
const TEST_BEACON_MAJOR = 42;
const TEST_BEACON_MINOR = 7;
const TEST_BEACON_ID = `${TEST_BEACON_UUID}:${TEST_BEACON_MAJOR}:${TEST_BEACON_MINOR}`;

let scannerDoc;
let scannerToken;
let macTag;
let beaconTag;

before(async () => {
  const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
  assert.ok(uri, "MONGO_URI required");
  await mongoose.connect(uri);

  scannerToken = crypto.randomBytes(24).toString("hex");
  const tokenHash = await bcrypt.hash(scannerToken, 10);
  scannerDoc = await BleScanner.create({
    name: `${TEST_PREFIX}-scanner`,
    operator: "ble-scanner-test",
    scannerKey: crypto.randomBytes(8).toString("hex"),
    tokenHash,
    active: true,
    createdBy: "ble-scanner-test",
  });

  macTag = await BleTag.create({
    bleId: TEST_BLE_MAC_ID,
    label: `${TEST_PREFIX}-mac`,
    mac: TEST_MAC,
    cliente: null,
    active: true,
    registeredBy: "ble-scanner-test",
  });

  beaconTag = await BleTag.create({
    bleId: `${TEST_PREFIX}-beacon`,
    label: `${TEST_PREFIX}-beacon`,
    radioIds: [TEST_BEACON_ID],
    active: true,
    registeredBy: "ble-scanner-test",
  });
});

after(async () => {
  await BleSighting.deleteMany({
    bleId: {$in: [macTag?.bleId, beaconTag?.bleId].filter(Boolean)},
  });
  if (macTag) await BleTag.deleteOne({_id: macTag._id});
  if (beaconTag) await BleTag.deleteOne({_id: beaconTag._id});
  if (scannerDoc) await BleScanner.deleteOne({_id: scannerDoc._id});
  await BleScannerDevice.deleteMany({deviceId: {$regex: `^${TEST_PREFIX}`}});
  await mongoose.disconnect();
});

// ───────── Tests ─────────

describe("Advertisement normalization", () => {
  it("normalizes MAC with common field names", () => {
    const adv = normalizeScannerAdvertisement({mac: TEST_MAC});
    assert.equal(adv.mac, TEST_MAC);
    const adv2 = normalizeScannerAdvertisement({address: "f0:c8:aa:bb:cc:dd"});
    assert.equal(adv2.mac, TEST_MAC);
    const adv3 = normalizeScannerAdvertisement({deviceAddress: "F0-C8-AA-BB-CC-DD"});
    assert.equal(adv3.mac, TEST_MAC);
  });

  it("builds canonical iBeacon id from uuid/major/minor", () => {
    const adv = normalizeScannerAdvertisement({
      uuid: TEST_BEACON_UUID.toLowerCase(),
      major: String(TEST_BEACON_MAJOR),
      minor: String(TEST_BEACON_MINOR),
    });
    assert.equal(adv.ibeaconId, TEST_BEACON_ID);
  });

  it("ignores advertisements without MAC and without full iBeacon tuple", () => {
    const adv = normalizeScannerAdvertisement({uuid: TEST_BEACON_UUID, major: 1});
    assert.equal(adv.mac, null);
    assert.equal(adv.ibeaconId, null);
  });
});

describe("Authentication", () => {
  it("rejects the correct scannerKey with a wrong token", async () => {
    const res = await simulateIngest({
      scanner: scannerDoc,
      token: "not-the-real-token",
      body: {mac: TEST_MAC},
    });
    assert.equal(res.status, 401);
  });

  it("rejects an inactive scanner even with the right token", async () => {
    await BleScanner.updateOne({_id: scannerDoc._id}, {$set: {active: false}});
    const res = await simulateIngest({
      scanner: scannerDoc,
      token: scannerToken,
      body: {mac: TEST_MAC},
    });
    assert.equal(res.status, 401);
    await BleScanner.updateOne({_id: scannerDoc._id}, {$set: {active: true}});
  });
});

describe("Tag matching + sighting write", () => {
  it("matches a tag by MAC and writes source=android", async () => {
    await BleSighting.deleteMany({bleId: macTag.bleId});
    const res = await simulateIngest({
      scanner: scannerDoc,
      token: scannerToken,
      body: {
        lat: 19.4,
        lng: -99.1,
        accuracy: 15,
        sightings: [{mac: TEST_MAC, rssi: -60}],
      },
    });
    assert.equal(res.status, 200);
    assert.equal(res.saved.length, 1);
    const written = await BleSighting.findOne({bleId: macTag.bleId}).sort({seenAt: -1});
    assert.ok(written);
    assert.equal(written.source, "android");
    assert.equal(String(written.scanner), String(scannerDoc._id));
    assert.equal(written.lat, 19.4);
    assert.equal(written.lng, -99.1);
    assert.equal(written.rssi, -60);
  });

  it("matches a HoneyComm tag by advertised name suffix", async () => {
    await BleSighting.deleteMany({bleId: macTag.bleId});
    const res = await simulateIngest({
      scanner: scannerDoc,
      token: scannerToken,
      body: {sightings: [{name: "KTBBBBCCDD", rssi: -55}]},
    });
    assert.equal(res.status, 200);
    assert.equal(res.saved.length, 1);
  });

  it("matches a HoneyComm tag by factory major/minor derived from its MAC", async () => {
    await BleSighting.deleteMany({bleId: macTag.bleId});
    const derived = macDerivedMajorMinor(TEST_MAC);
    const res = await simulateIngest({
      scanner: scannerDoc,
      token: scannerToken,
      body: {
        sightings: [{
          uuid: TEST_BEACON_UUID,
          major: derived.major,
          minor: derived.minor,
          rssi: -58,
        }],
      },
    });
    assert.equal(res.status, 200);
    assert.equal(res.saved.length, 1);
  });

  it("matches a tag by iBeacon UUID/major/minor through radioIds", async () => {
    await BleSighting.deleteMany({bleId: beaconTag.bleId});
    const res = await simulateIngest({
      scanner: scannerDoc,
      token: scannerToken,
      body: {
        lat: 19.5,
        lng: -99.2,
        sightings: [
          {
            uuid: TEST_BEACON_UUID,
            major: TEST_BEACON_MAJOR,
            minor: TEST_BEACON_MINOR,
            rssi: -70,
          },
        ],
      },
    });
    assert.equal(res.status, 200);
    assert.equal(res.saved.length, 1);
    const written = await BleSighting.findOne({bleId: beaconTag.bleId}).sort({seenAt: -1});
    assert.ok(written);
    assert.equal(written.source, "android");
    assert.equal(written.rssi, -70);
  });

  it("silently drops advertisements for unknown tags", async () => {
    const res = await simulateIngest({
      scanner: scannerDoc,
      token: scannerToken,
      body: {sightings: [{mac: "AA:BB:CC:DD:EE:FF"}]},
    });
    assert.equal(res.status, 200);
    assert.equal(res.saved.length, 0);
    assert.equal(res.skipped.unknown, 1);
  });

  it("treats entries without any identifier as invalid", async () => {
    const res = await simulateIngest({
      scanner: scannerDoc,
      token: scannerToken,
      body: {sightings: [{rssi: -50}, {}]},
    });
    assert.equal(res.status, 200);
    assert.equal(res.saved.length, 0);
    assert.equal(res.skipped.invalid, 2);
  });
});

describe("60s per-tag throttle", () => {
  it("drops a second sighting of the same tag within 60 seconds", async () => {
    await BleSighting.deleteMany({bleId: macTag.bleId});
    const first = await simulateIngest({
      scanner: scannerDoc,
      token: scannerToken,
      body: {sightings: [{mac: TEST_MAC, rssi: -55}]},
    });
    assert.equal(first.saved.length, 1);

    const second = await simulateIngest({
      scanner: scannerDoc,
      token: scannerToken,
      body: {sightings: [{mac: TEST_MAC, rssi: -50}]},
    });
    assert.equal(second.saved.length, 0);
    assert.equal(second.skipped.throttled, 1);
  });

  it("accepts a new sighting if the prior one is older than 60 seconds", async () => {
    await BleSighting.deleteMany({bleId: macTag.bleId});
    await BleSighting.create({
      bleId: macTag.bleId,
      bleTag: macTag._id,
      rssi: -55,
      source: "android",
      scanner: scannerDoc._id,
      seenAt: new Date(Date.now() - 2 * 60 * 1000),
      reportedBy: "ble-scanner-test",
    });

    const res = await simulateIngest({
      scanner: scannerDoc,
      token: scannerToken,
      body: {sightings: [{mac: TEST_MAC, rssi: -40}]},
    });
    assert.equal(res.saved.length, 1);
    assert.equal(res.skipped.throttled, 0);
  });
});

describe("Scanner stats bookkeeping", () => {
  it("increments totalReports / totalSightings and bumps lastSeenAt", async () => {
    const before = await BleScanner.findById(scannerDoc._id);
    await BleSighting.deleteMany({bleId: macTag.bleId});
    const res = await simulateIngest({
      scanner: scannerDoc,
      token: scannerToken,
      body: {sightings: [{mac: TEST_MAC, rssi: -60}]},
    });
    assert.equal(res.status, 200);
    const after = await BleScanner.findById(scannerDoc._id);
    assert.equal(after.totalReports, (before.totalReports || 0) + 1);
    assert.equal(after.totalSightings, (before.totalSightings || 0) + 1);
    assert.ok(after.lastSeenAt);
  });
});

describe("Shared Android scanner boot upsert", () => {
  const sharedKey = `shared-${crypto.randomBytes(6).toString("hex")}`;
  const sharedToken = crypto.randomBytes(16).toString("hex");

  after(async () => {
    await BleScanner.deleteMany({scannerKey: sharedKey});
  });

  it("creates the shared scanner once and refreshes the token hash", async () => {
    const created = await ensureSharedBleScanner({
      scannerKey: sharedKey,
      token: sharedToken,
    });
    assert.equal(created.name, SHARED_BLE_SCANNER_NAME);
    assert.equal(created.scannerKey, sharedKey);
    assert.equal(created.active, true);
    assert.equal(await bcrypt.compare(sharedToken, created.tokenHash), true);

    const rotated = crypto.randomBytes(16).toString("hex");
    const updated = await ensureSharedBleScanner({
      scannerKey: sharedKey,
      token: rotated,
    });
    assert.equal(String(updated._id), String(created._id));
    assert.equal(await bcrypt.compare(rotated, updated.tokenHash), true);
    assert.equal(await bcrypt.compare(sharedToken, updated.tokenHash), false);
  });

  it("does not reactivate a scanner an admin turned off", async () => {
    await BleScanner.updateOne({scannerKey: sharedKey}, {$set: {active: false}});
    const again = await ensureSharedBleScanner({
      scannerKey: sharedKey,
      token: sharedToken,
    });
    assert.equal(again.active, false);
  });
});

describe("Android reader device sessions", () => {
  const deviceA = `${TEST_PREFIX}-phone-a`;
  const deviceB = `${TEST_PREFIX}-phone-b`;

  after(async () => {
    await BleScannerDevice.deleteMany({deviceId: {$in: [deviceA, deviceB]}});
  });

  it("normalizes a missing deviceId", () => {
    assert.equal(normalizeScannerDeviceId(""), "sin-device-id");
    assert.equal(normalizeScannerDeviceId("  phone-1  "), "phone-1");
  });

  it("keeps one session per phone and stores the latest log", async () => {
    const first = await recordBleScannerDevice({
      scanner: scannerDoc,
      deviceId: deviceA,
      lastReport: {deviceId: deviceA, heard: 2, saved: 1, raw: {cycle: 1}},
      lat: 19.43,
      lng: -99.13,
      accuracy: 12,
      savedCount: 1,
    });
    assert.equal(first.deviceId, deviceA);
    assert.equal(first.totalReports, 1);
    assert.equal(first.totalSightings, 1);
    assert.equal(first.lastReport.raw.cycle, 1);

    const second = await recordBleScannerDevice({
      scanner: scannerDoc,
      deviceId: deviceA,
      lastReport: {deviceId: deviceA, heard: 3, saved: 0, raw: {cycle: 2}},
      lat: 19.44,
      lng: -99.14,
      savedCount: 0,
    });
    assert.equal(String(second._id), String(first._id));
    assert.equal(second.totalReports, 2);
    assert.equal(second.totalSightings, 1);
    assert.equal(second.lastReport.raw.cycle, 2);
    assert.equal(second.lastLat, 19.44);

    const other = await recordBleScannerDevice({
      scanner: scannerDoc,
      deviceId: deviceB,
      lastReport: {deviceId: deviceB, heard: 1, saved: 1},
      savedCount: 1,
    });
    assert.equal(other.deviceId, deviceB);
    assert.equal(await BleScannerDevice.countDocuments({deviceId: {$in: [deviceA, deviceB]}}), 2);
  });

  it("marks a session active only inside the 3 minute window", () => {
    const now = Date.now();
    assert.equal(isBleScannerDeviceActive(new Date(now - 60_000), now), true);
    assert.equal(isBleScannerDeviceActive(new Date(now - BLE_SCANNER_DEVICE_ACTIVE_MS - 1), now), false);
    assert.equal(isBleScannerDeviceActive(null, now), false);
  });
});
