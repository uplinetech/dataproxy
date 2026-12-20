package com.dataproxy.rotation

import android.content.Context
import android.util.Log
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlin.coroutines.resume

/**
 * Coordinates IP rotation across three strategies:
 * 1. Root shell (`su -c cmd connectivity airplane-mode enable/disable`).
 * 2. [AirplaneModeAccessibilityService] (no root required).
 */
object IpRotator {
    private const val TAG = "IpRotator"

    data class Result(val ok: Boolean, val method: String, val message: String)

    suspend fun rotate(context: Context, delayMs: Long = 4_000L): Result {
        // Strategy 1: Root (fastest and silent)
        if (tryRootAirplaneToggle(delayMs)) {
            return Result(true, "root", "IP rotated via root shell")
        }

        // Strategy 2: Accessibility Service (no root)
        val a11y = AirplaneModeAccessibilityService.instance
        if (a11y != null) {
            val (ok, msg) = suspendCancellableCoroutine<Pair<Boolean, String>> { cont ->
                a11y.startRotation(delayMs) { success, message ->
                    if (cont.isActive) cont.resume(success to message)
                }
            }
            return Result(ok, "accessibility", msg)
        }

        return Result(
            ok = false,
            method = "none",
            message = "Enable Accessibility Service (or root) to toggle Airplane Mode automatically",
        )
    }

    private suspend fun tryRootAirplaneToggle(delayMs: Long): Boolean = withContext(Dispatchers.IO) {
        try {
            val p1 = Runtime.getRuntime().exec(arrayOf("su", "-c", "cmd connectivity airplane-mode enable"))
            if (p1.waitFor() != 0) return@withContext false
            delay(delayMs.coerceIn(2_000L, 15_000L))
            val p2 = Runtime.getRuntime().exec(arrayOf("su", "-c", "cmd connectivity airplane-mode disable"))
            val ok = p2.waitFor() == 0
            if (ok) Log.i(TAG, "Airplane mode toggled via root")
            ok
        } catch (_: Exception) {
            false
        }
    }
}
