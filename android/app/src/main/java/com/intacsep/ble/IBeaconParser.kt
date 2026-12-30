package com.intacsep.ble

import android.bluetooth.le.ScanRecord
import java.util.UUID

data class ParsedBeacon(
    val uuid: String?,
    val major: Int?,
    val minor: Int?,
)

object IBeaconParser {
    const val HONEYCOMM_UUID = "FDA50693-A4E2-4FB1-AFCF-C6EB07647825"
    private const val APPLE_COMPANY_ID = 0x004C

    fun parse(record: ScanRecord?): ParsedBeacon {
        val data = record?.getManufacturerSpecificData(APPLE_COMPANY_ID) ?: return ParsedBeacon(null, null, null)
        if (data.size < 23) return ParsedBeacon(null, null, null)
        if (data[0] != 0x02.toByte() || data[1] != 0x15.toByte()) {
            return ParsedBeacon(null, null, null)
        }
        val uuidBytes = data.copyOfRange(2, 18)
        val uuid = uuidFromBytes(uuidBytes)
        val major = ((data[18].toInt() and 0xFF) shl 8) or (data[19].toInt() and 0xFF)
        val minor = ((data[20].toInt() and 0xFF) shl 8) or (data[21].toInt() and 0xFF)
        return ParsedBeacon(uuid, major, minor)
    }

    private fun uuidFromBytes(bytes: ByteArray): String {
        var msb = 0L
        var lsb = 0L
        for (i in 0..7) msb = (msb shl 8) or (bytes[i].toLong() and 0xFF)
        for (i in 8..15) lsb = (lsb shl 8) or (bytes[i].toLong() and 0xFF)
        return UUID(msb, lsb).toString().uppercase()
    }
}
