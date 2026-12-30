package com.intacsep.ble

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.intacsep.ble.databinding.ActivityMainBinding

class MainActivity : AppCompatActivity() {
    private lateinit var binding: ActivityMainBinding
    private val handler = Handler(Looper.getMainLooper())
    private val refresh = object : Runnable {
        override fun run() {
            render()
            handler.postDelayed(this, 1000)
        }
    }

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) { granted ->
        val essentialOk = granted.filterKeys { it != Manifest.permission.ACCESS_BACKGROUND_LOCATION }
            .values
            .all { it }
        if (!essentialOk) {
            ReaderState.lastError = "Hay que conceder Bluetooth, ubicación y notificaciones."
            render()
            return@registerForActivityResult
        }
        if (Build.VERSION.SDK_INT >= 29 &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_BACKGROUND_LOCATION)
            != PackageManager.PERMISSION_GRANTED
        ) {
            backgroundLauncher.launch(Manifest.permission.ACCESS_BACKGROUND_LOCATION)
            return@registerForActivityResult
        }
        startReader()
    }

    private val backgroundLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) {
        startReader()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)
        binding.toggleButton.setOnClickListener {
            if (ReaderState.running) stopReader() else requestAndStart()
        }
    }

    override fun onResume() {
        super.onResume()
        handler.post(refresh)
    }

    override fun onPause() {
        handler.removeCallbacks(refresh)
        super.onPause()
    }

    private fun requestAndStart() {
        val needed = mutableListOf(
            Manifest.permission.ACCESS_FINE_LOCATION,
            Manifest.permission.ACCESS_COARSE_LOCATION,
        )
        if (Build.VERSION.SDK_INT >= 31) {
            needed += Manifest.permission.BLUETOOTH_SCAN
            needed += Manifest.permission.BLUETOOTH_CONNECT
        }
        if (Build.VERSION.SDK_INT >= 33) {
            needed += Manifest.permission.POST_NOTIFICATIONS
        }
        val missing = needed.filter {
            ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED
        }
        if (missing.isEmpty()) {
            if (Build.VERSION.SDK_INT >= 29 &&
                ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_BACKGROUND_LOCATION)
                != PackageManager.PERMISSION_GRANTED
            ) {
                backgroundLauncher.launch(Manifest.permission.ACCESS_BACKGROUND_LOCATION)
            } else {
                startReader()
            }
        } else {
            permissionLauncher.launch(missing.toTypedArray())
        }
    }

    private fun startReader() {
        val intent = Intent(this, BleScanService::class.java)
        ContextCompat.startForegroundService(this, intent)
        ReaderState.running = true
        if (ReaderState.startedAtMs <= 0L) ReaderState.startedAtMs = System.currentTimeMillis()
        render()
    }

    private fun stopReader() {
        stopService(Intent(this, BleScanService::class.java))
        ReaderState.running = false
        ReaderState.startedAtMs = 0L
        render()
    }

    private fun render() {
        val running = ReaderState.running
        binding.toggleButton.running = running
        binding.toggleButton.contentDescription = getString(if (running) R.string.stop else R.string.start)
        binding.metricLabel.setText(if (running) R.string.metric_scanning else R.string.metric_idle)
        binding.metricValue.text = if (running) ReaderState.heardCount.toString() else ReaderState.lastTag
        binding.gpsText.text = if (ReaderState.lastGps == "—") {
            getString(R.string.gps_waiting)
        } else {
            ReaderState.lastGps
        }
        binding.statusText.setText(if (running) R.string.status_scanning else R.string.status_idle)
        binding.statusText.setTextColor(
            ContextCompat.getColor(this, if (running) R.color.brand_primary else R.color.text_on_dark_sub),
        )
        binding.timerText.text = ReaderState.elapsedLabel()
        binding.detailText.text = when {
            ReaderState.lastError.isNotBlank() -> ReaderState.lastError
            running -> "Último tag: ${ReaderState.lastTag} · Envío: ${ReaderState.lastUpload}"
            else -> "Toca el botón para iniciar. Puedes bloquear la pantalla."
        }
    }
}
