package com.dataproxy.network

import android.content.Context
import android.os.Build
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL

/**
 * Connects the Android app to the DataProxy VPS Dashboard (`http://20.195.200.174:3001`).
 * Supports email + password login, automatic device registration, and fetching
 * the session's SOCKS5 / HTTP / Rotate URL credentials.
 */
object PanelClient {
    const val DEFAULT_PANEL_URL = "http://20.195.200.174:3001"
    private const val PREFS = "dataproxy_panel"

    data class Session(
        val deviceId: String,
        val email: String,
        val username: String,
        val password: String,
        val socks5Url: String,
        val httpUrl: String,
        val rotateUrl: String,
    )

    suspend fun loginAndRegister(
        context: Context,
        email: String,
        password: String,
        panelUrl: String = DEFAULT_PANEL_URL,
    ): Result<Session> = withContext(Dispatchers.IO) {
        try {
            val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val savedDeviceId = prefs.getString("device_id", null)
                ?: "and-${Build.MODEL.replace(Regex("[^a-zA-Z0-9]"), "").take(8)}-${System.currentTimeMillis() % 10000}"

            val body = JSONObject().apply {
                put("email", email.trim())
                put("password", password)
                put("deviceId", savedDeviceId)
                put("deviceName", "${Build.MANUFACTURER} ${Build.MODEL}")
                put("socks5Port", 1080)
                put("httpPort", 8080)
            }

            val conn = (URL("${panelUrl.trimEnd('/')}/api/app/login").openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 10_000
                readTimeout = 10_000
                doOutput = true
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
            }

            OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use {
                it.write(body.toString())
                it.flush()
            }

            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val text = BufferedReader(InputStreamReader(stream, Charsets.UTF_8)).use { it.readText() }
            val json = JSONObject(text)

            if (code !in 200..299 || !json.optBoolean("ok", false)) {
                return@withContext Result.failure(Exception(json.optString("error", "Falha no login ($code)")))
            }

            val dev = json.getJSONObject("device")
            val links = dev.getJSONObject("links")
            val session = Session(
                deviceId = dev.getString("id"),
                email = email.trim(),
                username = dev.getString("username"),
                password = dev.getString("password"),
                socks5Url = links.getString("socks5"),
                httpUrl = links.getString("http"),
                rotateUrl = links.getString("rotateUrl"),
            )

            prefs.edit()
                .putString("device_id", session.deviceId)
                .putString("email", session.email)
                .putString("socks5_url", session.socks5Url)
                .putString("http_url", session.httpUrl)
                .putString("rotate_url", session.rotateUrl)
                .putString("proxy_user", session.username)
                .putString("proxy_pass", session.password)
                .apply()

            Result.success(session)
        } catch (e: Exception) {
            Result.failure(e)
        }
    }

    fun getSavedSession(context: Context): Session? {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val deviceId = prefs.getString("device_id", null) ?: return null
        val email = prefs.getString("email", null) ?: return null
        return Session(
            deviceId = deviceId,
            email = email,
            username = prefs.getString("proxy_user", "") ?: "",
            password = prefs.getString("proxy_pass", "") ?: "",
            socks5Url = prefs.getString("socks5_url", "") ?: "",
            httpUrl = prefs.getString("http_url", "") ?: "",
            rotateUrl = prefs.getString("rotate_url", "") ?: "",
        )
    }

    fun clearSession(context: Context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().apply()
    }
}
