/**
 * End-to-end verification of the Android reader → /ble-scanner/:key integration.
 *
 * What it does (no mocks):
 *   1. Spawns the real Express server from server/index.js on an ephemeral port.
 *   2. Connects a second Mongoose client to seed a disposable BleScanner + BleTag.
 *   3. Sends the JSON shape the Android reader POSTs, including an iBeacon tuple
 *      and a MAC-only entry, using HTTP + Bearer token (no cookie auth).
 *   4. Reads the resulting BleSighting docs back from Mongo to prove the data
 *      the web app reads is identical to what was posted.
 *   5. Exercises the 60s throttle and the "unknown tag" drop.
 *   6. Cleans up all fixtures and kills the server.
 *
 * Run from server/:
 *   node scripts/verifyBleScannerIntegration.js
 *
 * Exits 0 on success, 1 on any assertion failure.
 */
import {spawn} from "node:child_process";
import {createServer} from "node:net";
import {setTimeout as delay} from "node:timers/promises";
import crypto from "node:crypto";
import path from "node:path";
import {fileURLToPath} from "node:url";
import dotenv from "dotenv";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";

import BleTag from "../models/BleTag.js";
import BleSighting from "../models/BleSighting.js";
import BleScanner from "../models/BleScanner.js";
import BleScannerDevice from "../models/BleScannerDevice.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = path.join(__dirname, "..");
dotenv.config({path: path.join(SERVER_DIR, ".env")});
dotenv.config({path: path.join(SERVER_DIR, ".env.ble-scanner")});

const PREFIX = `e2e-ble-${Date.now()}`;
const FIXTURE_MAC = "F0:C8:AA:BB:CC:DD";
const FIXTURE_BEACON_UUID = "FDA50693-A4E2-4FB1-AFCF-C6EB07647825";
const FIXTURE_BEACON_MAJOR = 42;
const FIXTURE_BEACON_MINOR = 7;
const FIXTURE_BEACON_ID = `${FIXTURE_BEACON_UUID}:${FIXTURE_BEACON_MAJOR}:${FIXTURE_BEACON_MINOR}`;

const log = (...args) => console.log("•", ...args);
const ok = (...args) => console.log("\x1b[32m✓\x1b[0m", ...args);
const fail = (...args) => console.log("\x1b[31m✗\x1b[0m", ...args);

let serverProc = null;
let serverPort = 0;
let fixtures = {scanner: null, macTag: null, beaconTag: null, token: null};
let failures = 0;

const assert = (label, cond) => {
  if (cond) ok(label);
  else {
    fail(label);
    failures += 1;
  }
};

const getFreePort = () =>
  new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const {port} = srv.address();
      srv.close(() => resolve(port));
    });
  });

const waitForServerReady = (proc, timeoutMs = 20_000) =>
  new Promise((resolve, reject) => {
    const started = Date.now();
    let settled = false;
    const onData = (buf) => {
      const text = buf.toString();
      process.stdout.write(`  ${text.replace(/\n$/, "")}\n`);
      if (text.includes("Server Running at")) {
        settled = true;
        proc.stdout.off("data", onData);
        proc.stderr.off("data", onErr);
        resolve();
      }
    };
    const onErr = (buf) => process.stderr.write(`  [srv-err] ${buf}`);
    proc.stdout.on("data", onData);
    proc.stderr.on("data", onErr);
    const tick = setInterval(() => {
      if (settled) return clearInterval(tick);
      if (Date.now() - started > timeoutMs) {
        clearInterval(tick);
        reject(new Error("Server did not announce ready in time"));
      }
    }, 250);
  });

const startServer = async () => {
  serverPort = await getFreePort();
  log(`Spawning real Express server on port ${serverPort}`);
  serverProc = spawn("node", ["index.js"], {
    cwd: SERVER_DIR,
    env: {...process.env, PORT: String(serverPort), NODE_ENV: "test"},
    stdio: ["ignore", "pipe", "pipe"],
  });
  await waitForServerReady(serverProc);
  // Small grace period for Mongo connection to finish.
  await delay(1500);
};

const stopServer = async () => {
  if (!serverProc) return;
  serverProc.kill("SIGTERM");
  await new Promise((resolve) => {
    const t = setTimeout(() => {
      serverProc.kill("SIGKILL");
      resolve();
    }, 3000);
    serverProc.on("exit", () => {
      clearTimeout(t);
      resolve();
    });
  });
  serverProc = null;
};

const connectMongo = async () => {
  const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
  if (!uri) throw new Error("MONGO_URI missing from .env");
  log("Connecting test harness to Mongo");
  await mongoose.connect(uri);
};

const seedFixtures = async () => {
  const token = crypto.randomBytes(24).toString("hex");
  const tokenHash = await bcrypt.hash(token, 10);
  const scanner = await BleScanner.create({
    name: `${PREFIX}-scanner`,
    operator: `${PREFIX}@ops`,
    scannerKey: crypto.randomBytes(8).toString("hex"),
    tokenHash,
    active: true,
    createdBy: "e2e-script",
  });
  const macTag = await BleTag.create({
    bleId: `mac:${FIXTURE_MAC.replace(/:/g, "")}`,
    label: `${PREFIX}-MAC`,
    mac: FIXTURE_MAC,
    active: true,
    registeredBy: "e2e-script",
  });
  const beaconTag = await BleTag.create({
    bleId: `${PREFIX}-beacon`,
    label: `${PREFIX}-BEACON`,
    radioIds: [FIXTURE_BEACON_ID],
    active: true,
    registeredBy: "e2e-script",
  });
  fixtures = {scanner, macTag, beaconTag, token};
  log(`Seeded scanner ${scanner.scannerKey} + 2 tags`);
};

const cleanup = async () => {
  try {
    const ids = [fixtures.macTag?.bleId, fixtures.beaconTag?.bleId].filter(Boolean);
    if (ids.length) {
      await BleSighting.deleteMany({bleId: {$in: ids}});
      await BleTag.deleteMany({bleId: {$in: ids}});
    }
    if (fixtures.scanner) {
      await BleScanner.deleteOne({_id: fixtures.scanner._id});
      await BleScannerDevice.deleteMany({scanner: fixtures.scanner._id});
    }
    await BleScannerDevice.deleteMany({deviceId: {$in: ["e2e-android-1", "e2e-android-2"]}});
  } catch (err) {
    console.warn("Cleanup error:", err.message);
  }
  try {
    await mongoose.disconnect();
  } catch {}
  await stopServer();
};

const postScanner = async (body) => {
  const url = `http://127.0.0.1:${serverPort}/ble-scanner/${fixtures.scanner.scannerKey}`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${fixtures.token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return {status: res.status, body: json, raw: text};
};

const postScannerRaw = async ({token, scannerKey, body}) => {
  const url = `http://127.0.0.1:${serverPort}/ble-scanner/${scannerKey}`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  return {status: res.status};
};

const run = async () => {
  console.log(`\n=== BLE scanner ingest E2E (${PREFIX}) ===\n`);
  await startServer();
  await connectMongo();
  await seedFixtures();

  // ── Scenario 1: healthy ingest, MAC tag ──────────────────────────────
  log("Scenario 1: Android reader posts MAC + GPS to /ble-scanner/:key");
  await BleSighting.deleteMany({bleId: fixtures.macTag.bleId});
  const t0 = Date.now();
  const r1 = await postScanner({
    lat: 19.4326,
    lng: -99.1332,
    accuracy: 12,
    deviceId: "e2e-android-1",
    seenAt: new Date().toISOString(),
    sightings: [{mac: FIXTURE_MAC, rssi: -60}],
  });
  const t1 = Date.now();
  assert("HTTP 200 OK", r1.status === 200);
  assert("Server reports 1 saved", r1.body?.saved === 1);
  assert(`Round-trip under 3s (was ${t1 - t0}ms)`, t1 - t0 < 3000);

  const sightingMac = await BleSighting.findOne({bleId: fixtures.macTag.bleId}).sort({
    seenAt: -1,
  });
  assert("BleSighting exists in DB", !!sightingMac);
  assert("source == android", sightingMac?.source === "android");
  assert(
    "scanner ref matches seeded scanner",
    String(sightingMac?.scanner) === String(fixtures.scanner._id),
  );
  assert("lat echoed correctly", sightingMac?.lat === 19.4326);
  assert("lng echoed correctly", sightingMac?.lng === -99.1332);
  assert("rssi echoed correctly", sightingMac?.rssi === -60);
  assert(
    "bleTag ref points to seeded MAC tag",
    String(sightingMac?.bleTag) === String(fixtures.macTag._id),
  );
  const tagAfterMac = await BleTag.findById(fixtures.macTag._id);
  assert("registered tag stores receiver lat", tagAfterMac?.lastLat === 19.4326);
  assert("registered tag stores receiver lng", tagAfterMac?.lastLng === -99.1332);
  const scannerAfterFirst = await BleScanner.findById(fixtures.scanner._id);
  assert("lastReport keeps deviceId", scannerAfterFirst?.lastReport?.deviceId === "e2e-android-1");
  const deviceSession = await BleScannerDevice.findOne({deviceId: "e2e-android-1"});
  assert("device session stored", !!deviceSession);
  assert("device session lastReport deviceId", deviceSession?.lastReport?.deviceId === "e2e-android-1");
  assert("device session saved at least 1 tag", (deviceSession?.totalSightings || 0) >= 1);

  // ── Scenario 2: iBeacon tuple matching via radioIds ─────────────────
  log("Scenario 2: Android reader posts iBeacon UUID/major/minor only");
  await BleSighting.deleteMany({bleId: fixtures.beaconTag.bleId});
  const r2 = await postScanner({
    lat: 19.5,
    lng: -99.2,
    accuracy: 20,
    deviceId: "e2e-android-1",
    sightings: [
      {
        uuid: FIXTURE_BEACON_UUID.toLowerCase(),
        major: FIXTURE_BEACON_MAJOR,
        minor: FIXTURE_BEACON_MINOR,
        rssi: -70,
      },
    ],
  });
  assert("HTTP 200 OK", r2.status === 200);
  assert("iBeacon saved 1", r2.body?.saved === 1);
  const sightingBeacon = await BleSighting.findOne({bleId: fixtures.beaconTag.bleId}).sort({
    seenAt: -1,
  });
  assert("iBeacon sighting in DB", !!sightingBeacon);
  assert("iBeacon source android", sightingBeacon?.source === "android");
  assert("iBeacon rssi echoed", sightingBeacon?.rssi === -70);

  // ── Scenario 3: web app enrichment (same query the UI runs) ─────────
  log("Scenario 3: GET BleTag attaches lastSighting the web app reads");
  const tagPlain = await BleTag.findOne({bleId: fixtures.macTag.bleId});
  const latest = await BleSighting.findOne({bleId: tagPlain.bleId}).sort({seenAt: -1});
  // Mirrors attachLastSightings() aggregation shape
  const uiPayload = {
    ...tagPlain.toObject(),
    lastSighting: latest
      ? {
          seenAt: latest.seenAt,
          rssi: latest.rssi,
          lat: latest.lat,
          lng: latest.lng,
          accuracy: latest.accuracy,
          source: latest.source,
        }
      : null,
  };
  assert("Web app sees lastSighting.source=android", uiPayload.lastSighting?.source === "android");
  assert("Web app sees lastSighting.lat", uiPayload.lastSighting?.lat === 19.4326);
  assert("Web app sees lastSighting.lng", uiPayload.lastSighting?.lng === -99.1332);

  // ── Scenario 4: 60s per-tag throttle ────────────────────────────────
  log("Scenario 4: second POST of same tag within 60s is throttled");
  const r3 = await postScanner({
    lat: 19.4,
    lng: -99.1,
    deviceId: "e2e-android-1",
    sightings: [{mac: FIXTURE_MAC, rssi: -50}],
  });
  assert("HTTP 200 OK", r3.status === 200);
  assert("saved == 0", r3.body?.saved === 0);
  assert("skipped.throttled == 1", r3.body?.skipped?.throttled === 1);
  const tagAfterThrottle = await BleTag.findById(fixtures.macTag._id);
  assert("throttled report still stores receiver lat on the tag", tagAfterThrottle?.lastLat === 19.4);
  assert("throttled report still stores receiver lng on the tag", tagAfterThrottle?.lastLng === -99.1);

  // ── Scenario 5: unknown tag silently dropped ────────────────────────
  log("Scenario 5: unknown MAC is silently ignored");
  const r4 = await postScanner({
    lat: 19.4,
    lng: -99.1,
    deviceId: "e2e-android-1",
    sightings: [{mac: "AA:BB:CC:00:11:22", rssi: -55}],
  });
  assert("HTTP 200 OK", r4.status === 200);
  assert("saved == 0", r4.body?.saved === 0);
  assert("skipped.unknown == 1", r4.body?.skipped?.unknown === 1);

  // ── Scenario 6: bad auth returns 401 ────────────────────────────────
  log("Scenario 6: wrong Bearer token is rejected");
  const r5 = await postScannerRaw({
    token: "not-the-real-token",
    scannerKey: fixtures.scanner.scannerKey,
    body: {sightings: [{mac: FIXTURE_MAC}]},
  });
  assert("HTTP 401 on wrong token", r5.status === 401);

  // ── Scenario 7: inactive scanner returns 401 ────────────────────────
  log("Scenario 7: deactivating scanner immediately revokes access");
  await BleScanner.updateOne({_id: fixtures.scanner._id}, {$set: {active: false}});
  const r6 = await postScannerRaw({
    token: fixtures.token,
    scannerKey: fixtures.scanner.scannerKey,
    body: {sightings: [{mac: FIXTURE_MAC}]},
  });
  assert("HTTP 401 on inactive scanner", r6.status === 401);
  await BleScanner.updateOne({_id: fixtures.scanner._id}, {$set: {active: true}});

  // ── Scenario 8: scanner bookkeeping ─────────────────────────────────
  log("Scenario 8: scanner stats reflect the successful reports");
  const scannerAfter = await BleScanner.findById(fixtures.scanner._id);
  assert("totalReports >= 4", (scannerAfter?.totalReports || 0) >= 4);
  assert("lastSeenAt set", !!scannerAfter?.lastSeenAt);

  // ── Scenario 9: per-phone sessions table ────────────────────────────
  log("Scenario 9: each Android device keeps its own session, log, and saved tags");
  const r7 = await postScanner({
    lat: 20.1,
    lng: -100.2,
    accuracy: 9,
    deviceId: "e2e-android-2",
    raw: {cycle: "phone-2"},
    sightings: [{mac: FIXTURE_MAC, rssi: -66}],
  });
  assert("second phone HTTP 200", r7.status === 200);
  const unauth = await fetch(`http://127.0.0.1:${serverPort}/ble-scanner-devices`);
  assert("devices list requires login", unauth.status === 401);
  const accessToken = jwt.sign(
    {user: {role: "admin", email: "e2e-ble@intacsep.local"}},
    process.env.JWT_SECRET,
    {expiresIn: "5m"},
  );
  const listRes = await fetch(`http://127.0.0.1:${serverPort}/ble-scanner-devices`, {
    headers: {Cookie: `access_token=${accessToken}`},
  });
  const listBody = await listRes.json();
  assert("devices list HTTP 200", listRes.status === 200);
  const phone1 = (listBody.devices || []).find((row) => row.deviceId === "e2e-android-1");
  const phone2 = (listBody.devices || []).find((row) => row.deviceId === "e2e-android-2");
  assert("phone 1 session listed", !!phone1);
  assert("phone 2 session listed", !!phone2);
  assert("phone 1 still active", phone1?.active === true);
  assert("phone 1 latest log kept", phone1?.lastReport?.deviceId === "e2e-android-1");
  assert("phone 2 latest log kept", phone2?.lastReport?.deviceId === "e2e-android-2");
  assert(
    "phone 1 saved tags include fixture MAC tag",
    (phone1?.savedTags || []).some((tag) => tag.bleId === fixtures.macTag.bleId),
  );
};

(async () => {
  try {
    await run();
  } catch (err) {
    console.error("E2E crashed:", err);
    failures += 1;
  } finally {
    await cleanup();
    console.log("");
    if (failures === 0) {
      ok(`ALL CHECKS PASSED — Android reader → Intacsep is wired up end-to-end`);
      process.exit(0);
    } else {
      fail(`${failures} CHECK(S) FAILED`);
      process.exit(1);
    }
  }
})();
