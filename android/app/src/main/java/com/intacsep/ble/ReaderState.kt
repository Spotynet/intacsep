package com.intacsep.ble

object ReaderState {
    @Volatile var running: Boolean = false
    @Volatile var scanning: Boolean = false
    @Volatile var startedAtMs: Long = 0L
    @Volatile var lastTag: String = "—"
    @Volatile var lastUpload: String = "—"
    @Volatile var lastGps: String = "—"
    @Volatile var heardCount: Int = 0
    @Volatile var lastError: String = ""

    fun elapsedLabel(now: Long = System.currentTimeMillis()): String {
        if (!running || startedAtMs <= 0L) return "00:00:00"
        val total = ((now - startedAtMs) / 1000L).coerceAtLeast(0L)
        val hours = total / 3600
        val minutes = (total % 3600) / 60
        val seconds = total % 60
        return "%02d:%02d:%02d".format(hours, minutes, seconds)
    }
}
