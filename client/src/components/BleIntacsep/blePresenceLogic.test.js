/**
 * Unit tests for session-wide BLE presence rules (logged-in Intacsep).
 * Run: npm test  (from client/)
 */
import {describe, it} from "node:test";
import assert from "node:assert/strict";
import {
  buildLinkedIdSet,
  buildSightingPayload,
  computePresenceIntent,
  isGestureRequiredError,
  isSessionPresenceOptedOut,
  matchDeviceToTrackableTag,
  radioIdsFromDevice,
  selectTrackableTags,
  SESSION_OPT_OUT_KEY,
  setSessionPresenceOptOut,
  shouldPostSighting,
  throttleMsForTag,
} from "./blePresenceLogic.js";

const memoryStorage = () => {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
};

describe("selectTrackableTags", () => {
  it("keeps only active tags linked to a bitácora", () => {
    const tags = [
      {bleId: "a", active: true, bitacora: "1"},
      {bleId: "b", active: true, bitacoraId: "BIT-1"},
      {bleId: "c", active: true},
      {bleId: "d", active: false, bitacora: "1"},
      {bleId: "e", active: true, bitacora: null},
    ];
    assert.deepEqual(
      selectTrackableTags(tags).map((t) => t.bleId),
      ["a", "b"],
    );
  });

  it("tolerates non-arrays", () => {
    assert.deepEqual(selectTrackableTags(null), []);
    assert.deepEqual(selectTrackableTags(undefined), []);
  });
});

describe("buildLinkedIdSet / matchDeviceToTrackableTag", () => {
  it("matches LE ads to registry ids including opaque↔iBeacon candidates", () => {
    const opaque = "fMrExAKpLqqY0L1qDEmL6w==";
    const tags = [{bleId: opaque, active: true, bitacora: "x", label: "Tarima"}];
    assert.equal(buildLinkedIdSet(tags).has(opaque), true);

    const matched = matchDeviceToTrackableTag(
      {
        bleId: "E2C56DB5-DFFB-48D2-B060-D0F5A71096E0:1:101",
        deviceId: opaque,
        ibeacon: {
          uuid: "E2C56DB5-DFFB-48D2-B060-D0F5A71096E0",
          major: 1,
          minor: 101,
        },
        rssi: -55,
        source: "leScan",
      },
      tags,
    );
    assert.equal(matched?.bleId, opaque);
    assert.equal(matched?.label, "Tarima");
  });

  it("ignores unassigned inventory tags", () => {
    const tags = [{bleId: "only-inventory", active: true}];
    assert.equal(
      matchDeviceToTrackableTag({bleId: "only-inventory", source: "leScan"}, tags),
      null,
    );
  });

  it("matches a MAC-registered tag after its radio id has been learned", () => {
    const tags = [
      {
        bleId: "mac:F01204B0B154",
        mac: "F0:12:04:B0:B1:54",
        radioIds: ["FDA50693-A4E2-4FB1-AFCF-C6EB07647825:1200:45396"],
        active: true,
        bitacora: "x",
        label: "TEST CDT",
      },
    ];
    const device = {
      bleId: "FDA50693-A4E2-4FB1-AFCF-C6EB07647825:1200:45396",
      deviceId: "chrome-device",
      ibeacon: {
        uuid: "FDA50693-A4E2-4FB1-AFCF-C6EB07647825",
        major: 1200,
        minor: 45396,
      },
    };
    assert.deepEqual(radioIdsFromDevice(device), [
      "FDA50693-A4E2-4FB1-AFCF-C6EB07647825:1200:45396",
      "chrome-device",
    ]);
    assert.equal(matchDeviceToTrackableTag(device, tags)?.label, "TEST CDT");
  });

  it("matches a MAC-only tag by the same major/minor first registration derives from the printed MAC", () => {
    const tags = [
      {
        bleId: "mac:F01204B0B154",
        mac: "F0:12:04:B0:B1:54",
        radioIds: [],
        active: true,
        bitacora: "x",
        label: "TEST CDT",
      },
    ];
    const matched = matchDeviceToTrackableTag(
      {
        bleId: "FDA50693-A4E2-4FB1-AFCF-C6EB07647825:1200:45396",
        deviceId: "chrome-device",
        ibeacon: {
          uuid: "FDA50693-A4E2-4FB1-AFCF-C6EB07647825",
          major: 0x04b0,
          minor: 0xb154,
        },
      },
      tags,
    );
    assert.equal(matched?.bleId, "mac:F01204B0B154");
    assert.equal(matched?.label, "TEST CDT");
  });

  it("matches a linked H1 by printed MAC when the advertisement name carries the suffix", () => {
    const tags = [
      {
        bleId: "FDA50693-A4E2-4FB1-AFCF-C6EB07647825:1:2",
        mac: "F0:C8:AA:BB:CC:DD",
        active: true,
        bitacora: "x",
        label: "H1 tarima",
      },
    ];
    const matched = matchDeviceToTrackableTag(
      {
        bleId: "FDA50693-A4E2-4FB1-AFCF-C6EB07647825:1:2",
        name: "KTBBBBCCDD",
        ibeacon: {
          uuid: "FDA50693-A4E2-4FB1-AFCF-C6EB07647825",
          major: 1,
          minor: 2,
        },
      },
      tags,
    );
    assert.equal(matched?.label, "H1 tarima");
  });
});

describe("throttle / shouldPostSighting", () => {
  it("uses max(app interval, tx interval) in ms", () => {
    assert.equal(throttleMsForTag({txIntervalSeg: 10}, 30), 30000);
    assert.equal(throttleMsForTag({txIntervalSeg: 45}, 30), 45000);
    assert.equal(throttleMsForTag({}, 5), 5000);
  });

  it("throttles repeated posts per bleId", () => {
    const lastPostById = {a: 1_000};
    assert.equal(
      shouldPostSighting({bleId: "a", now: 1_000 + 4_999, lastPostById, throttleMs: 5000}),
      false,
    );
    assert.equal(
      shouldPostSighting({bleId: "a", now: 1_000 + 5_000, lastPostById, throttleMs: 5000}),
      true,
    );
    assert.equal(
      shouldPostSighting({bleId: "b", now: 5_000, lastPostById, throttleMs: 5000}),
      true,
    );
  });
});

describe("buildSightingPayload", () => {
  it("attaches phone GPS when present", () => {
    const payload = buildSightingPayload({
      device: {rssi: -60, seenAt: "2026-01-01T00:00:00.000Z", source: "leScan"},
      tag: {bleId: "t1", label: "L1"},
      gps: {lat: 19.4, lng: -99.1, accuracy: 12},
      createEvent: false,
    });
    assert.equal(payload.bleId, "t1");
    assert.equal(payload.lat, 19.4);
    assert.equal(payload.lng, -99.1);
    assert.equal(payload.createEvent, false);
    assert.equal(payload.source, "leScan");
  });

  it("allows detection without GPS (map may hide marker)", () => {
    const payload = buildSightingPayload({
      device: {rssi: -70, source: "leScan"},
      tag: {bleId: "t1"},
      gps: null,
    });
    assert.equal(payload.lat, null);
    assert.equal(payload.lng, null);
  });
});

describe("computePresenceIntent", () => {
  it("runs only when logged in, not opted out, with LE scan and trackable tags", () => {
    assert.equal(
      computePresenceIntent({
        loggedIn: true,
        optedOut: false,
        trackableCount: 2,
        canLeScan: true,
      }).shouldRun,
      true,
    );
    assert.equal(
      computePresenceIntent({
        loggedIn: false,
        optedOut: false,
        trackableCount: 2,
        canLeScan: true,
      }).reason,
      "not_logged_in",
    );
    assert.equal(
      computePresenceIntent({
        loggedIn: true,
        optedOut: true,
        trackableCount: 2,
        canLeScan: true,
      }).reason,
      "opted_out",
    );
    assert.equal(
      computePresenceIntent({
        loggedIn: true,
        optedOut: false,
        trackableCount: 0,
        canLeScan: true,
      }).reason,
      "no_trackable_tags",
    );
    assert.equal(
      computePresenceIntent({
        loggedIn: true,
        optedOut: false,
        trackableCount: 1,
        canLeScan: false,
      }).reason,
      "no_le_scan",
    );
    assert.equal(
      computePresenceIntent({
        loggedIn: true,
        optedOut: false,
        trackableCount: 1,
        canLeScan: true,
        paused: true,
      }).reason,
      "paused",
    );
  });
});

describe("session opt-out storage", () => {
  it("persists and clears the session opt-out flag", () => {
    const storage = memoryStorage();
    assert.equal(isSessionPresenceOptedOut(storage), false);
    setSessionPresenceOptOut(true, storage);
    assert.equal(storage.getItem(SESSION_OPT_OUT_KEY), "1");
    assert.equal(isSessionPresenceOptedOut(storage), true);
    setSessionPresenceOptOut(false, storage);
    assert.equal(isSessionPresenceOptedOut(storage), false);
  });
});

describe("isGestureRequiredError", () => {
  it("detects Chrome user-gesture / security failures", () => {
    assert.equal(
      isGestureRequiredError({name: "SecurityError", message: "Must be handling a user gesture"}),
      true,
    );
    assert.equal(isGestureRequiredError({message: "network failed"}), false);
  });
});
