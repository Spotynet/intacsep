import {describe, it} from "node:test";
import assert from "node:assert/strict";
import {
  advertisementMatchesMac,
  findAdvertisementForMac,
  findTagByMac,
  formatMacAddress,
  isLikelyIntacsepBeacon,
  isMacTagId,
  macDerivedMajorMinor,
  macTagId,
  parseMacAddress,
  suggestClosestBeacon,
} from "./bleMac.js";

describe("parseMacAddress", () => {
  it("accepts colon, dash, plain hex and QR-like payloads", () => {
    assert.equal(formatMacAddress("f0:c8:aa:bb:cc:dd"), "F0:C8:AA:BB:CC:DD");
    assert.equal(formatMacAddress("F0-C8-AA-BB-CC-DD"), "F0:C8:AA:BB:CC:DD");
    assert.equal(formatMacAddress("F0C8AABBCCDD"), "F0:C8:AA:BB:CC:DD");
    assert.equal(formatMacAddress("MAC: F0C8AABBCCDD"), "F0:C8:AA:BB:CC:DD");
    assert.equal(parseMacAddress("not-a-mac"), null);
    assert.equal(
      parseMacAddress("FDA50693-A4E2-4FB1-AFCF-C6EB07647825:1:2"),
      null,
    );
  });

  it("finds an inventory tag by printed MAC", () => {
    const hit = findTagByMac(
      [
        {bleId: "other", mac: "AA:BB:CC:DD:EE:FF"},
        {bleId: "h1", mac: "F0:C8:AA:BB:CC:DD", label: "Tarima 1"},
      ],
      "f0c8aabbccdd",
    );
    assert.equal(hit?.bleId, "h1");
  });
});

describe("advertisementMatchesMac", () => {
  const mac = "F0:C8:AA:BB:CC:DD";

  it("matches HoneyComm KTBB names that carry the MAC suffix", () => {
    assert.equal(
      advertisementMatchesMac({name: "KTBBBBCCDD", ibeacon: null}, mac),
      true,
    );
  });

  it("matches MAC-derived major/minor", () => {
    const derived = macDerivedMajorMinor(mac);
    assert.deepEqual(derived, {major: 0xaabb, minor: 0xccdd});
    assert.equal(
      advertisementMatchesMac(
        {name: "H1", ibeacon: {uuid: "X", major: derived.major, minor: derived.minor}},
        mac,
      ),
      true,
    );
  });

  it("does not treat an unrelated phone advertisement as the tag", () => {
    assert.equal(
      advertisementMatchesMac({name: "Galaxy Watch8 (G9AL)", ibeacon: null}, mac),
      false,
    );
  });
});

describe("beacon list helpers", () => {
  it("keeps iBeacon ads and hides generic nearby devices", () => {
    assert.equal(isLikelyIntacsepBeacon({ibeacon: {uuid: "U"}, name: "BLE device"}), true);
    assert.equal(isLikelyIntacsepBeacon({name: "Galaxy Watch8 (G9AL)"}), false);
  });

  it("picks the advertisement that matches the scanned MAC", () => {
    const hit = findAdvertisementForMac(
      [
        {bleId: "phone", name: "Pixel", rssi: -40},
        {bleId: "tag", name: "KTBBBBCCDD", rssi: -52, ibeacon: {uuid: "U", major: 1, minor: 2}},
      ],
      "F0C8AABBCCDD",
    );
    assert.equal(hit?.bleId, "tag");
  });

  it("suggests a clearly closest iBeacon when the MAC is not in the advertisement", () => {
    const hit = suggestClosestBeacon([
      {bleId: "far", ibeacon: {uuid: "U"}, rssi: -82},
      {bleId: "held", ibeacon: {uuid: "U"}, rssi: -48},
    ]);
    assert.equal(hit?.bleId, "held");
  });
});

describe("MAC tag ids (QR / typed MAC without Web Bluetooth)", () => {
  it("builds a stable id from any MAC spelling", () => {
    assert.equal(macTagId("f0:12:04:b0:b1:54"), "mac:F01204B0B154");
    assert.equal(macTagId("F01204B0B154"), "mac:F01204B0B154");
    assert.equal(macTagId("nope"), null);
  });

  it("recognises only the mac: form", () => {
    assert.equal(isMacTagId("mac:F01204B0B154"), true);
    assert.equal(isMacTagId("F0:12:04:B0:B1:54"), false);
    assert.equal(isMacTagId("Xk9+radioId=="), false);
  });

  it("keeps the MAC recoverable from the id", () => {
    assert.equal(formatMacAddress("mac:F01204B0B154"), "F0:12:04:B0:B1:54");
  });
});
