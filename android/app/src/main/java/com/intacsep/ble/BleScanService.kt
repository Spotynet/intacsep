package com.intacsep.ble

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import kotlin.concurrent.thread

class BleScanService : Service(), LocationListener {
    private val handler = Handler(Looper.getMainLooper())
    private val heard = ConcurrentHashMap<String, JSONObject>()
    private var scanning = false
    private var lastLocation: Location? = null
    private lateinit var deviceId: String

    private val scanCallback = object : ScanCallback() {
        override fun onScanResult(callbackType: Int, result: ScanResult) {
            remember(result)
        }

        override fun onBatchScanResults(results: MutableList<ScanResult>) {
            results.forEach { remember(it) }
        }

        override fun onScanFailed(errorCode: Int) {
            scanning = false
            ReaderState.scanning = false
            ReaderState.lastError = "Scan BLE falló ($errorCode)"
        }
    }

    private val restartScan = object : Runnable {
        override fun run() {
            stopScan()
            startScan()
            handler.postDelayed(this, SCAN_RESTART_MS)
        }
    }

    private val uploadTick = object : Runnable {
        override fun run() {
            uploadNow()
            handler.postDelayed(this, UPLOAD_MS)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        deviceId = loadDeviceId()
        createChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }
        startInForeground()
        startLocation()
        startScan()
        handler.removeCallbacks(restartScan)
        handler.removeCallbacks(uploadTick)
        handler.postDelayed(restartScan, SCAN_RESTART_MS)
        handler.postDelayed(uploadTick, 8_000)
        ReaderState.running = true
        if (ReaderState.startedAtMs <= 0L) ReaderState.startedAtMs = System.currentTimeMillis()
        ReaderState.lastError = ""
        return START_STICKY
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        stopScan()
        stopLocation()
        ReaderState.running = false
        ReaderState.startedAtMs = 0L
        super.onDestroy()
    }

    override fun onLocationChanged(location: Location) {
        lastLocation = location
        ReaderState.lastGps = String.format(Locale.US, "%.5f, %.5f", location.latitude, location.longitude)
    }

    private fun startInForeground() {
        val notification = buildNotification()
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION or
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE,
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun buildNotification(): Notification {
        val open = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(getString(R.string.notification_title))
            .setContentText(getString(R.string.notification_text))
            .setSmallIcon(R.drawable.ic_stat_intacsep)
            .setColor(ContextCompat.getColor(this, R.color.brand_dark))
            .setContentIntent(open)
            .setOngoing(true)
            .build()
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT < 26) return
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, "Intacsep", NotificationManager.IMPORTANCE_LOW),
        )
    }

    private fun adapter(): BluetoothAdapter? {
        val manager = getSystemService(BluetoothManager::class.java)
        return manager?.adapter
    }

    private fun startScan() {
        if (scanning) return
        if (!hasScanPermission()) {
            ReaderState.lastError = "Falta permiso de Bluetooth"
            return
        }
        val scanner = adapter()?.bluetoothLeScanner
        if (scanner == null || adapter()?.isEnabled != true) {
            ReaderState.lastError = "Bluetooth apagado"
            return
        }
        val settings = ScanSettings.Builder()
            .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY)
            .build()
        // HoneyComm tags are identified by the printed MAC (F0:12:04:...).
        // Some phones return zero results when a hardware iBeacon filter is set,
        // so scan openly and keep only HoneyComm advertisements in software.
        try {
            scanner.startScan(null, settings, scanCallback)
            scanning = true
            ReaderState.scanning = true
        } catch (err: SecurityException) {
            ReaderState.lastError = err.message ?: "Sin permiso de escaneo"
        }
    }

    private fun stopScan() {
        if (!scanning) return
        try {
            adapter()?.bluetoothLeScanner?.stopScan(scanCallback)
        } catch (_: Exception) {
        }
        scanning = false
        ReaderState.scanning = false
    }

    private fun startLocation() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION)
            != PackageManager.PERMISSION_GRANTED
        ) {
            ReaderState.lastError = "Falta permiso de ubicación"
            return
        }
        val manager = getSystemService(LocationManager::class.java)
        try {
            manager.requestLocationUpdates(LocationManager.GPS_PROVIDER, 5_000L, 0f, this)
            manager.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 5_000L, 0f, this)
            lastLocation = manager.getLastKnownLocation(LocationManager.GPS_PROVIDER)
                ?: manager.getLastKnownLocation(LocationManager.NETWORK_PROVIDER)
            lastLocation?.let { onLocationChanged(it) }
        } catch (err: Exception) {
            ReaderState.lastError = err.message ?: "No se pudo leer GPS"
        }
    }

    private fun stopLocation() {
        try {
            getSystemService(LocationManager::class.java).removeUpdates(this)
        } catch (_: Exception) {
        }
    }

    private fun remember(result: ScanResult) {
        val mac = result.device?.address?.uppercase(Locale.US) ?: return
        val beacon = IBeaconParser.parse(result.scanRecord)
        val name = result.scanRecord?.deviceName ?: result.device?.name
        if (!isHoneyCommTag(mac, name, beacon)) return
        val row = JSONObject()
            .put("mac", mac)
            .put("address", mac)
            .put("rssi", result.rssi)
        if (!name.isNullOrBlank()) row.put("name", name)
        if (!beacon.uuid.isNullOrBlank()) row.put("uuid", beacon.uuid)
        if (beacon.major != null) row.put("major", beacon.major)
        if (beacon.minor != null) row.put("minor", beacon.minor)
        heard[mac] = row
        ReaderState.heardCount = heard.size
        ReaderState.lastTag = listOfNotNull(name, mac).joinToString(" · ")
    }

    private fun isHoneyCommTag(mac: String, name: String?, beacon: ParsedBeacon): Boolean {
        if (mac.startsWith("F0:12:04")) return true
        if (beacon.uuid.equals(IBeaconParser.HONEYCOMM_UUID, ignoreCase = true)) return true
        val text = name?.trim()?.uppercase(Locale.US).orEmpty()
        if (text.isEmpty()) return false
        val last6 = mac.replace(":", "").takeLast(6)
        return text.contains("HONEYCOMM") ||
            text.contains("HONEY COMM") ||
            text.startsWith("KTBB") ||
            text.matches(Regex("^K[0-9A-F]{6}$")) ||
            text.matches(Regex("^H1([-_ ].*)?$")) ||
            (last6.isNotEmpty() && text.contains(last6))
    }

    private fun uploadNow() {
        val snapshot = heard.values.toList()
        heard.clear()
        ReaderState.heardCount = 0
        val location = lastLocation
        val body = JSONObject()
            .put("deviceId", deviceId)
            .put("heard", snapshot.size)
            .put("sightings", JSONArray(snapshot))
            .put(
                "raw",
                JSONObject()
                    .put("bluetoothOn", adapter()?.isEnabled == true)
                    .put("scanning", scanning)
                    .put("scanError", ReaderState.lastError)
                    .put("deviceId", deviceId)
                    .put("heard", snapshot.size)
                    .put("sightings", JSONArray(snapshot)),
            )
        if (location != null) {
            body.put("lat", location.latitude)
            body.put("lng", location.longitude)
            body.put("accuracy", location.accuracy.toDouble())
        }
        thread {
            try {
                val url = URL(
                    BuildConfig.API_BASE_URL.trimEnd('/') + "/ble-scanner/" + BuildConfig.SCANNER_KEY,
                )
                val conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 15_000
                    readTimeout = 15_000
                    doOutput = true
                    setRequestProperty("Authorization", "Bearer ${BuildConfig.SCANNER_TOKEN}")
                    setRequestProperty("Content-Type", "application/json")
                }
                OutputStreamWriter(conn.outputStream).use { it.write(body.toString()) }
                val code = conn.responseCode
                val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                val text = stream?.let { BufferedReader(InputStreamReader(it)).readText() }.orEmpty()
                val stamp = SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(Date())
                if (code in 200..299) {
                    ReaderState.lastUpload = "$stamp · HTTP $code · ${snapshot.size} tags"
                    ReaderState.lastError = ""
                } else {
                    ReaderState.lastUpload = "$stamp · HTTP $code"
                    ReaderState.lastError = text.take(180)
                }
                conn.disconnect()
            } catch (err: Exception) {
                ReaderState.lastError = err.message ?: "Error de red"
            }
        }
    }

    private fun hasScanPermission(): Boolean {
        return if (Build.VERSION.SDK_INT >= 31) {
            ContextCompat.checkSelfPermission(this, Manifest.permission.BLUETOOTH_SCAN) ==
                PackageManager.PERMISSION_GRANTED
        } else {
            ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION) ==
                PackageManager.PERMISSION_GRANTED
        }
    }

    private fun loadDeviceId(): String {
        val prefs = getSharedPreferences("intacsep-ble", MODE_PRIVATE)
        val existing = prefs.getString("deviceId", null)
        if (!existing.isNullOrBlank()) return existing
        val created = UUID.randomUUID().toString()
        prefs.edit().putString("deviceId", created).apply()
        return created
    }

    companion object {
        const val ACTION_STOP = "com.intacsep.ble.STOP"
        private const val CHANNEL_ID = "intacsep-ble"
        private const val NOTIFICATION_ID = 41
        private const val UPLOAD_MS = 60_000L
        private const val SCAN_RESTART_MS = 4 * 60_000L
    }
}
