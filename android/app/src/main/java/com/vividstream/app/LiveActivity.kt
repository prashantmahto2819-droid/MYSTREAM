package com.vividstream.app

import android.Manifest
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.SystemClock
import android.view.SurfaceHolder
import android.view.WindowManager
import android.widget.Button
import android.widget.TextView
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import com.pedro.common.ConnectChecker
import com.pedro.encoder.input.video.CameraHelper
import com.pedro.library.rtmp.RtmpCamera2
import com.pedro.library.view.OpenGlView

/**
 * Native camera live: the phone's own H.264 / AAC hardware encoder sends RTMP to the user's ingest address
 * on the server, which forwards it to every enabled destination (same path as OBS).
 */
class LiveActivity : AppCompatActivity(), ConnectChecker, SurfaceHolder.Callback {
    private lateinit var cam: RtmpCamera2
    private lateinit var badge: TextView
    private lateinit var status: TextView
    private lateinit var go: Button
    private lateinit var mic: Button
    private var url = ""
    private var height = 720
    private var startedAt = 0L
    private var surfaceReady = false
    private val tick = object : Runnable {
        override fun run() {
            if (cam.isStreaming && startedAt > 0) {
                val s = (SystemClock.elapsedRealtime() - startedAt) / 1000
                badge.text = String.format("LIVE %d:%02d", s / 60, s % 60)
            }
            badge.postDelayed(this, 1000)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        requestedOrientation = if (intent.getBooleanExtra("landscape", false)) ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE else ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        url = intent.getStringExtra("url") ?: ""
        height = intent.getIntExtra("height", 720)
        setContentView(R.layout.activity_live)
        badge = findViewById(R.id.badge)
        status = findViewById(R.id.status)
        go = findViewById(R.id.go)
        mic = findViewById(R.id.mic)
        val surface = findViewById<OpenGlView>(R.id.surface)
        cam = RtmpCamera2(surface, this)
        surface.holder.addCallback(this)

        badge.text = t("OFF AIR", "बंद")
        go.text = t("Go live", "लाइव जाएँ")
        mic.text = t("Mute", "म्यूट")
        findViewById<Button>(R.id.flip).apply {
            text = t("Flip", "कैमरा पलटें")
            setOnClickListener { try { cam.switchCamera() } catch (e: Exception) { toast(e.message) } }
        }
        findViewById<Button>(R.id.close).apply { text = t("Close", "बंद करें"); setOnClickListener { confirmClose() } }
        mic.setOnClickListener {
            if (cam.isAudioMuted) { cam.enableAudio(); mic.text = t("Mute", "म्यूट") } else { cam.disableAudio(); mic.text = t("Unmute", "अनम्यूट") }
        }
        go.setOnClickListener { if (cam.isStreaming) stopLive(t("Live stopped.", "लाइव रुक गया.")) else startLive() }
        if (!hasPermissions()) ActivityCompat.requestPermissions(this, PERMS, 7)
        badge.post(tick)
    }

    private fun hasPermissions() = PERMS.all { ContextCompat.checkSelfPermission(this, it) == PackageManager.PERMISSION_GRANTED }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (hasPermissions()) startPreviewIfReady()
        else { toast(t("Camera and microphone permission are needed to go live.", "लाइव के लिए कैमरा और माइक की अनुमति चाहिए.")); finish() }
    }

    private fun startPreviewIfReady() {
        if (surfaceReady && hasPermissions() && !cam.isOnPreview) {
            try { cam.startPreview() } catch (e: Exception) { toast(e.message) }
        }
    }

    private fun startLive() {
        if (url.isEmpty()) { toast(t("No stream address from the server.", "सर्वर से स्ट्रीम का पता नहीं मिला.")); return }
        if (!hasPermissions()) { ActivityCompat.requestPermissions(this, PERMS, 7); return }
        val (w, h, bitrate) = when (height) {
            1080 -> Triple(1920, 1080, 4500 * 1000)
            480 -> Triple(854, 480, 1200 * 1000)
            else -> Triple(1280, 720, 2500 * 1000)
        }
        val rotation = CameraHelper.getCameraOrientation(this)
        try {
            if (cam.prepareAudio(128 * 1000, 44100, true) && cam.prepareVideo(w, h, 30, bitrate, rotation)) {
                cam.streamClient.setReTries(6)
                cam.startStream(url)
                status.text = t("Connecting…", "जुड़ रहे हैं…")
                go.text = t("Stop", "रोकें")
            } else toast(t("This phone cannot encode at this quality. Try 480p.", "यह फ़ोन इस क्वालिटी पर नहीं चला. 480p आज़माएँ."))
        } catch (e: Exception) { toast(e.message) }
    }

    private fun stopLive(message: String) {
        try { if (cam.isStreaming) cam.stopStream() } catch (e: Exception) { /* already stopped */ }
        startedAt = 0
        badge.text = t("OFF AIR", "बंद")
        badge.setBackgroundColor(0xFF555555.toInt())
        go.text = t("Go live", "लाइव जाएँ")
        status.text = message
    }

    private fun confirmClose() {
        if (!cam.isStreaming) { finish(); return }
        AlertDialog.Builder(this)
            .setMessage(t("Stop the live and close?", "लाइव रोककर बंद करें?"))
            .setPositiveButton(t("Stop", "रोकें")) { _, _ -> stopLive(""); finish() }
            .setNegativeButton(t("Keep live", "लाइव रहने दें"), null)
            .show()
    }

    @Deprecated("Deprecated in Java")
    override fun onBackPressed() { confirmClose() }

    // ---- camera surface ----
    override fun surfaceCreated(holder: SurfaceHolder) {}
    override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) { surfaceReady = true; startPreviewIfReady() }
    override fun surfaceDestroyed(holder: SurfaceHolder) {
        surfaceReady = false
        if (cam.isStreaming) stopLive(t("Live stopped because the app went to the background.", "ऐप पीछे जाने से लाइव रुक गया."))
        if (cam.isOnPreview) cam.stopPreview()
    }

    // ---- connection events (called from the encoder threads) ----
    override fun onConnectionStarted(url: String) {}
    override fun onConnectionSuccess() = runOnUiThread {
        startedAt = SystemClock.elapsedRealtime()
        badge.setBackgroundColor(C_LIVE)
        status.text = t("You are live on all enabled destinations.", "आप सभी चालू डेस्टिनेशन पर लाइव हैं.")
    }
    override fun onConnectionFailed(reason: String) = runOnUiThread {
        if (cam.streamClient.reTry(4000, reason, null)) status.text = t("Connection lost, trying again…", "कनेक्शन टूटा, दोबारा कोशिश…")
        else stopLive(t("Could not connect: ", "नहीं जुड़ पाए: ") + reason)
    }
    override fun onNewBitrate(bitrate: Long) {}
    override fun onDisconnect() = runOnUiThread { if (startedAt > 0) stopLive(t("Disconnected.", "कनेक्शन कट गया.")) }
    override fun onAuthError() = runOnUiThread { stopLive(t("The server refused the stream key.", "सर्वर ने स्ट्रीम की नहीं मानी.")) }
    override fun onAuthSuccess() {}

    override fun onDestroy() {
        badge.removeCallbacks(tick)
        super.onDestroy()
    }

    companion object {
        private val PERMS = arrayOf(Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO)
    }
}
