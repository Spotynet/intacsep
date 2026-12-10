/**
 * Unit tests for BLE scan helpers (Android / Web Bluetooth ID formats).
 * Run from client/: node --test src/components/BleIntacsep/bleScan.test.js
 */
import {describe, it} from "node:test";
import assert from "node:assert/strict";
import {
  buildBleCandidateIds,
  formatBleId,
  getBluetoothSupport,
  parseIBeacon,
  resolveLinkedBleId,
} from "./bleScan.js";

describe("parseIBeacon", () => {
  it("parses Apple iBeacon manufacturer data (Chrome Android ads)", () => {
    // 0x02 0x15 + UUID(16) + major(2) + minor(2) + txPower(1)
    const uuid = "E2C56DB5DFFB48D2B060D0F5A71096E0";
    const bytes = new Uint8Array(23);
    bytes[0] = 0x02;
    bytes[1] = 0x15;
    for (let i = 0; i < 16; i++) {
      bytes[2 + i] = parseInt(uuid.slice(i * 2, i * 2 + 2), 16);
    }
    bytes[18] = 0x00;
    bytes[19] = 0x01; // major 1
    bytes[20] = 0x00;
    bytes[21] = 0x65; // minor 101
    bytes[22] = 0xc5; // txPower -59

    const map = new Map([[0x004c, bytes]]);
    const ibeacon = parseIBeacon(map);
    assert.equal(ibeacon.uuid, "E2C56DB5-DFFB-48D2-B060-D0F5A71096E0");
    assert.equal(ibeacon.major, 1);
    assert.equal(ibeacon.minor, 101);
    assert.equal(ibeacon.txPower, -59);
  });

  it("returns null for non-Apple or short payloads", () => {
    assert.equal(parseIBeacon(null), null);
    assert.equal(parseIBeacon(new Map()), null);
    assert.equal(parseIBeacon(new Map([[0x004c, new Uint8Array(5)]])), null);
  });
});

describe("formatBleId", () => {
  it("prefers stable iBeacon uuid:major:minor for H8-style tags", () => {
    const id = formatBleId({
      deviceId: "opaque-android-id",
      ibeacon: {
        uuid: "E2C56DB5-DFFB-48D2-B060-D0F5A71096E0",
        major: 1,
        minor: 101,
      },
      name: "H8",
    });
    assert.equal(id, "E2C56DB5-DFFB-48D2-B060-D0F5A71096E0:1:101");
  });

  it("falls back to Chrome Android opaque device.id from requestDevice", () => {
    // Real shape seen in Prueba DB from Galaxy / Android Chrome
    const id = formatBleId({
      deviceId: "fMrExAKpLqqY0L1qDEmL6w==",
      ibeacon: null,
      name: "Galaxy Watch8 (G9AL)",
    });
    assert.equal(id, "fMrExAKpLqqY0L1qDEmL6w==");
  });

  it("falls back to name: prefix when only name is known", () => {
    assert.equal(formatBleId({name: "H8-Temp"}), "name:H8-Temp");
  });

  it("returns null when nothing identifiable", () => {
    assert.equal(formatBleId({}), null);
  });
});

describe("getBluetoothSupport", () => {
  it("reports no API in Node (Android Chrome would set navigator.bluetooth)", () => {
    const support = getBluetoothSupport();
    assert.equal(support.hasApi, false);
    assert.equal(support.canRequestDevice, false);
    assert.equal(support.canLeScan, false);
  });
});

describe("resolveLinkedBleId", () => {
  it("matches a tag linked by opaque requestDevice id when LE scan prefers iBeacon", () => {
    const opaque = "fMrExAKpLqqY0L1qDEmL6w==";
    const linked = new Set([opaque]);
    const resolved = resolveLinkedBleId(
      {
        bleId: "E2C56DB5-DFFB-48D2-B060-D0F5A71096E0:1:101",
        deviceId: opaque,
        ibeacon: {
          uuid: "E2C56DB5-DFFB-48D2-B060-D0F5A71096E0",
          major: 1,
          minor: 101,
        },
      },
      linked,
    );
    assert.equal(resolved, opaque);
  });

  it("matches a tag linked by iBeacon id when LE scan emits the same beacon", () => {
    const beaconId = "E2C56DB5-DFFB-48D2-B060-D0F5A71096E0:1:101";
    const linked = new Set([beaconId]);
    const resolved = resolveLinkedBleId(
      {
        bleId: beaconId,
        deviceId: "other-opaque",
        ibeacon: {
          uuid: "E2C56DB5-DFFB-48D2-B060-D0F5A71096E0",
          major: 1,
          minor: 101,
        },
      },
      linked,
    );
    assert.equal(resolved, beaconId);
  });

  it("returns null when no candidate overlaps the linked set", () => {
    assert.equal(
      resolveLinkedBleId(
        {bleId: "a", deviceId: "b", candidateIds: ["a", "b"]},
        new Set(["c"]),
      ),
      null,
    );
  });
});

describe("buildBleCandidateIds", () => {
  it("includes preferred, opaque and iBeacon forms", () => {
    const ids = buildBleCandidateIds({
      deviceId: "opaque",
      ibeacon: {uuid: "U", major: 1, minor: 2},
      name: "H8",
    });
    assert.deepEqual(ids, ["U:1:2", "opaque", "name:H8"]);
  });
});
