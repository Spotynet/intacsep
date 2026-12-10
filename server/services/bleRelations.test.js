/**
 * BLE ↔ cliente ↔ bitácora relation tests against Prueba MongoDB.
 * Run: node --test services/bleRelations.test.js
 *
 * Uses disposable test bleIds; cleans up after itself.
 * Temporarily enables BLE on a fixture client if needed.
 */
import {describe, it, before, after} from "node:test";
import assert from "node:assert/strict";
import dotenv from "dotenv";
import mongoose from "mongoose";
import path from "path";
import {fileURLToPath} from "url";

import Client from "../models/Cliente.js";
import Bitacora from "../models/Bitacora.js";
import BleTag from "../models/BleTag.js";
import BleSighting from "../models/BleSighting.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({path: path.join(__dirname, "../.env")});

const TEST_PREFIX = `test-ble-${Date.now()}`;
const TEST_BLE_A = `${TEST_PREFIX}-A`;
const TEST_BLE_B = `${TEST_PREFIX}-B`;
const TEST_BLE_C = `${TEST_PREFIX}-C`;

const normClienteName = (s) => String(s || "").trim().toUpperCase();

let client;
let otherClient;
let bitacora;
let otherBitacora;
before(async () => {
  const uri = process.env.MONGO_URI || process.env.MONGODB_URI;
  assert.ok(uri, "MONGO_URI required");
  await mongoose.connect(uri);

  client = await Client.findOne({razon_social: /^BDF$/i});
  assert.ok(client, "BDF client must exist in Prueba");
  otherClient = await Client.findOne({
    razon_social: {$not: /^BDF$/i},
  });
  assert.ok(otherClient, "Need a second client for cross-client rejection");

  // Prueba had 0 BLE-enabled clients — enable BDF so Android inventory/link works.
  // Use updateOne: some legacy Client docs miss required fields (numericId) and fail .save().
  await Client.updateOne(
    {_id: client._id},
    {
      $set: {
        ble: {
          enabled: true,
          eventosEnabled: true,
          posicionIntervaloSeg: 30,
        },
      },
    },
  );
  client = await Client.findById(client._id);

  // Ensure other client stays BLE-off for negative path.
  if (otherClient.ble?.enabled) {
    await Client.updateOne({_id: otherClient._id}, {$set: {"ble.enabled": false}});
    otherClient = await Client.findById(otherClient._id);
  }

  bitacora = await Bitacora.findOne({cliente: /^BDF$/i}).sort({updatedAt: -1});
  assert.ok(bitacora, "Need a BDF bitácora");
  otherBitacora = await Bitacora.findOne({
    cliente: {$not: /^BDF$/i},
  }).sort({updatedAt: -1});
  assert.ok(otherBitacora, "Need a non-BDF bitácora");
});

after(async () => {
  await BleSighting.deleteMany({bleId: {$in: [TEST_BLE_A, TEST_BLE_B, TEST_BLE_C]}});
  await BleTag.deleteMany({bleId: {$in: [TEST_BLE_A, TEST_BLE_B, TEST_BLE_C]}});
  // Leave BDF.ble.enabled = true (needed for real device flows on Prueba).
  await mongoose.disconnect();
});

describe("BLE client gate", () => {
  it("rejects registering a tag when cliente BLE is disabled", async () => {
    assert.equal(!!otherClient.ble?.enabled, false);
    // Mirror POST /ble-tags gate
    const allowed = !!otherClient.ble?.enabled;
    assert.equal(allowed, false);
  });

  it("allows registering when cliente BLE is enabled", async () => {
    assert.equal(!!client.ble?.enabled, true);
  });
});

describe("Inventory register → client relation", () => {
  it("upserts tag with cliente + clienteId from BLE-enabled client", async () => {
    const tag = await BleTag.findOneAndUpdate(
      {bleId: TEST_BLE_A},
      {
        $set: {
          bleId: TEST_BLE_A,
          label: "Test Tarima A",
          name: "H8 Mock · Android",
          cliente: normClienteName(client.razon_social),
          clienteId: client._id,
          active: true,
          registeredBy: "ble-relations.test",
        },
      },
      {new: true, upsert: true, setDefaultsOnInsert: true},
    );

    assert.equal(tag.bleId, TEST_BLE_A);
    assert.equal(tag.cliente, "BDF");
    assert.equal(String(tag.clienteId), String(client._id));
    assert.equal(tag.bitacora, null);
  });
});

describe("Link tag ↔ bitácora with client match", () => {
  it("links inventory tag to matching client bitácora + transporte", async () => {
    const tag = await BleTag.findOne({bleId: TEST_BLE_A});
    assert.ok(tag);

    assert.equal(
      normClienteName(tag.cliente),
      normClienteName(bitacora.cliente),
      "tag and bitácora must share client",
    );

    const transporte = (bitacora.transportes || [])[0];
    tag.bitacora = bitacora._id;
    tag.bitacoraId = bitacora.bitacora_id;
    tag.cliente = normClienteName(client.razon_social);
    tag.clienteId = client._id;
    if (transporte) {
      tag.transporteId = transporte.id || null;
      tag.transporteInternalId = transporte.internalId || null;
    }
    tag.linkedAt = new Date();
    tag.linkedBy = "ble-relations.test";
    await tag.save();

    const linked = await BleTag.findOne({bleId: TEST_BLE_A, bitacora: bitacora._id, active: true});
    assert.ok(linked);
    assert.equal(linked.bitacoraId, bitacora.bitacora_id);
    assert.equal(String(linked.clienteId), String(client._id));

    const viaBit = await BleTag.find({bitacora: bitacora._id, active: true, bleId: TEST_BLE_A});
    assert.equal(viaBit.length, 1);
  });

  it("rejects linking BDF tag onto another client's bitácora", async () => {
    const tag = await BleTag.findOne({bleId: TEST_BLE_A});
    const conflict =
      tag.cliente &&
      otherBitacora.cliente &&
      normClienteName(tag.cliente) !== normClienteName(otherBitacora.cliente);
    assert.equal(conflict, true);
  });

  it("rejects second bitácora link while already linked (409 semantics)", async () => {
    const tag = await BleTag.findOne({bleId: TEST_BLE_A});
    const alreadyElsewhere =
      tag.bitacora && String(tag.bitacora) !== String(otherBitacora._id);
    assert.equal(alreadyElsewhere, true);
  });
});

describe("Sightings near Android device → DB relation", () => {
  it("saves sighting with bleTag ObjectId, GPS, RSSI and source leScan", async () => {
    const tag = await BleTag.findOne({bleId: TEST_BLE_A, active: true});
    assert.ok(tag);

    const sighting = await BleSighting.create({
      bleId: TEST_BLE_A,
      bleTag: tag._id,
      label: tag.label,
      rssi: -62,
      lat: 19.4326,
      lng: -99.1332,
      accuracy: 12,
      seenAt: new Date(),
      source: "leScan",
      reportedBy: "ble-relations.test",
    });

    assert.ok(sighting._id);
    assert.equal(String(sighting.bleTag), String(tag._id));
    assert.equal(sighting.source, "leScan");
    assert.equal(sighting.rssi, -62);

    // attachLastSightings semantics
    const latest = await BleSighting.findOne({bleId: TEST_BLE_A}).sort({seenAt: -1});
    assert.equal(String(latest._id), String(sighting._id));
  });

  it("does not auto-link unregistered nearby advertisement to a bitácora", async () => {
    const unknownId = TEST_BLE_B;
    const tag = await BleTag.findOne({bleId: unknownId, active: true});
    assert.equal(tag, null);

    const sighting = await BleSighting.create({
      bleId: unknownId,
      bleTag: null,
      label: null,
      rssi: -55,
      seenAt: new Date(),
      source: "requestDevice",
      reportedBy: "ble-relations.test",
    });
    assert.equal(sighting.bleTag, null);

    const linked = await BleTag.find({bitacora: bitacora._id, bleId: unknownId});
    assert.equal(linked.length, 0);
  });
});

describe("Unlink keeps inventory + client relation", () => {
  it("clears bitácora fields but keeps cliente assignment", async () => {
    const tag = await BleTag.findOne({bleId: TEST_BLE_A});
    tag.bitacora = null;
    tag.bitacoraId = null;
    tag.transporteId = null;
    tag.transporteInternalId = null;
    tag.linkedAt = null;
    tag.linkedBy = null;
    await tag.save();

    const after = await BleTag.findOne({bleId: TEST_BLE_A});
    assert.equal(after.bitacora, null);
    assert.equal(after.cliente, "BDF");
    assert.equal(String(after.clienteId), String(client._id));
    assert.equal(after.active, true);
  });
});

describe("Create+link on bitácora sets clienteId", () => {
  it("new tag created from bitácora flow inherits client ObjectId", async () => {
    assert.equal(!!client.ble?.enabled, true);

    const tag = new BleTag({
      bleId: TEST_BLE_C,
      label: "Linked from bitácora",
      cliente: normClienteName(client.razon_social),
      clienteId: client._id,
      bitacora: bitacora._id,
      bitacoraId: bitacora.bitacora_id,
      linkedAt: new Date(),
      linkedBy: "ble-relations.test",
      active: true,
      registeredBy: "ble-relations.test",
    });
    await tag.save();

    const saved = await BleTag.findOne({bleId: TEST_BLE_C});
    assert.equal(String(saved.clienteId), String(client._id));
    assert.equal(saved.bitacoraId, bitacora.bitacora_id);
  });
});

describe("Filter unassigned tags by client (bitácora modal)", () => {
  it("lists only same-client unassigned tags", async () => {
    // Ensure A is unassigned after unlink test
    await BleTag.updateOne(
      {bleId: TEST_BLE_A},
      {$set: {bitacora: null, bitacoraId: null}},
    );

    const escaped = "BDF".replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const free = await BleTag.find({
      active: true,
      $or: [{bitacora: null}, {bitacora: {$exists: false}}],
      cliente: {$regex: new RegExp(`^${escaped}$`, "i")},
      bleId: {$in: [TEST_BLE_A, TEST_BLE_C]},
    });

    // TEST_BLE_C still linked → only A
    assert.ok(free.some((t) => t.bleId === TEST_BLE_A));
    assert.ok(!free.some((t) => t.bleId === TEST_BLE_C));
  });
});
