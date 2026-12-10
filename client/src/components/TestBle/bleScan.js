/** Re-export shared BLE helpers so TestBle stays in sync with BleIntacsep. */
export {
  parseIBeacon,
  formatBleId,
  buildBleCandidateIds,
  resolveLinkedBleId,
  getBluetoothSupport,
  getPhoneGps,
  pickBluetoothDevice,
  startLeScan,
} from "../BleIntacsep/bleScan";
