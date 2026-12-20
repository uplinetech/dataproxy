package com.dataproxy.util

import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.content.FileProvider
import com.dataproxy.network.PanelClient
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL

/**
 * Checks the VPS dashboard for a newer APK, downloads it in the background,
 * and either installs silently (if rooted) or opens the system installer via
 * [FileProvider].
 */
object AutoUpdater {
    private const val TAG = "AutoUpdater"

    data class UpdateInfo(
        val versionCode: Int,
        val versionName: String,
        val apkUrl: String,
        val notes: String,
    )

    suspend fun checkForUpdate(
        context: Context,
        panelUrl: String = PanelClient.DEFAULT_PANEL_URL,
    ): UpdateInfo? = withContext(Dispatchers.IO) {
        try {
            val conn = (URL("${panelUrl.trimEnd('/')}/api/app/version").openConnection() as HttpURLConnection).apply {
                connectTimeout = 8_000
                readTimeout = 8_000
            }
            if (conn.responseCode !in 200..299) return@withContext null
            val json = JSONObject(conn.inputStream.bufferedReader().use { it.readText() })
            val remoteCode = json.optInt("versionCode", 0)
            val currentCode = getCurrentVersionCode(context)
            if (remoteCode > currentCode) {
                UpdateInfo(
                    versionCode = remoteCode,
                    versionName = json.optString("versionName", "latest"),
                    apkUrl = json.optString("apkUrl", ""),
                    notes = json.optString("notes", ""),
                )
            } else {
                null
            }
        } catch (e: Exception) {
            Log.w(TAG, "update check failed: ${e.message}")
            null
        }
    }

    suspend fun downloadAndInstall(
        context: Context,
        info: UpdateInfo,
    ): Boolean = withContext(Dispatchers.IO) {
        if (info.apkUrl.isBlank()) return@withContext false
        try {
            val outFile = File(context.cacheDir, "update.apk")
            val conn = (URL(info.apkUrl).openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = true
                connectTimeout = 15_000
                readTimeout = 60_000
            }
            conn.inputStream.use { input ->
                FileOutputStream(outFile).use { output -> input.copyTo(output) }
            }

            // Try silent install if device is rooted
            val silentOk = try {
                val p = Runtime.getRuntime().exec(arrayOf("su", "-c", "pm install -r ${outFile.absolutePath}"))
                p.waitFor() == 0
            } catch (_: Exception) {
                false
            }
            if (silentOk) {
                Log.i(TAG, "Silent update installed successfully")
                return@withContext true
            }

            // Fallback: launch Android package installer via FileProvider
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", outFile)
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            context.startActivity(intent)
            true
        } catch (e: Exception) {
            Log.e(TAG, "downloadAndInstall failed", e)
            false
        }
    }

    @Suppress("DEPRECATION")
    private fun getCurrentVersionCode(context: Context): Int {
        return try {
            val pkg = context.packageManager.getPackageInfo(context.packageName, 0)
            if (android.os.Build.VERSION.SDK_INT >= 28) pkg.longVersionCode.toInt() else pkg.versionCode
        } catch (_: Exception) {
            0
        }
    }
}
