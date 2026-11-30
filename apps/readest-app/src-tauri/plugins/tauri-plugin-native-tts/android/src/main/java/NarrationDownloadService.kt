package com.readest.native_tts

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat

// Keeps the app running while narration downloads with the app in the
// background or the screen off. The downloads themselves run in the WebView;
// this only holds the process (a foreground service) and the CPU (a wake lock)
// for them.
class NarrationDownloadService : Service() {
    companion object {
        private const val TAG = "NarrationDownload"
        private const val CHANNEL_ID = "narration_download_channel"
        private const val NOTIFICATION_ID = 1003
        private const val EXTRA_TITLE = "title"

        @Volatile
        private var wanted = false

        // Set once the service is in the foreground. Stopping it before that
        // crashes the app (startForegroundService without startForeground), so
        // an early stop is left to onStartCommand.
        @Volatile
        private var instance: NarrationDownloadService? = null

        fun start(context: Context, title: String) {
            wanted = true
            val intent = Intent(context, NarrationDownloadService::class.java)
                .putExtra(EXTRA_TITLE, title)
            ContextCompat.startForegroundService(context, intent)
        }

        fun stop() {
            wanted = false
            Handler(Looper.getMainLooper()).post { instance?.stopSelf() }
        }
    }

    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Narration Downloads",
                NotificationManager.IMPORTANCE_LOW,
            )
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
        val builder = NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(intent?.getStringExtra(EXTRA_TITLE))
            .setSmallIcon(R.drawable.notification_icon)
            .setOngoing(true)
        packageManager.getLaunchIntentForPackage(packageName)?.let { launchIntent ->
            builder.setContentIntent(
                PendingIntent.getActivity(
                    this,
                    0,
                    launchIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                ),
            )
        }
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                startForeground(
                    NOTIFICATION_ID,
                    builder.build(),
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE,
                )
            } else {
                startForeground(NOTIFICATION_ID, builder.build())
            }
        } catch (e: Exception) {
            Log.e(TAG, "startForeground failed", e)
            stopSelf()
            return START_NOT_STICKY
        }
        if (wakeLock == null) {
            val powerManager = getSystemService(Context.POWER_SERVICE) as PowerManager
            wakeLock = powerManager
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "readest:narration-download")
                .apply { acquire() }
        }
        instance = this
        if (!wanted) stopSelf()
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        instance = null
        wakeLock?.release()
        wakeLock = null
        super.onDestroy()
    }
}
