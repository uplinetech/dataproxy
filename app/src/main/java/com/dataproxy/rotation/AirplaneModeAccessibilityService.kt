package com.dataproxy.rotation

import android.accessibilityservice.AccessibilityService
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo

/**
 * AccessibilityService that toggles Airplane Mode without root.
 *
 * Flow when [requestRotate] is called:
 * 1. Opens Quick Settings (or Airplane Mode settings fallback).
 * 2. Searches for the Airplane Mode switch/tile in multiple languages (EN/PT/ES).
 * 3. Clicks it to enable, waits [delayMs], clicks again to disable, and returns home.
 */
class AirplaneModeAccessibilityService : AccessibilityService() {

    private val handler = Handler(Looper.getMainLooper())
    private var stage: Stage = Stage.IDLE
    private var delayMs: Long = DEFAULT_DELAY_MS
    private var onComplete: ((Boolean, String) -> Unit)? = null

    private enum class Stage { IDLE, TURN_ON, TURN_OFF }

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        Log.i(TAG, "AccessibilityService connected")
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (stage == Stage.IDLE) return
        val root = rootInActiveWindow ?: return
        if (tryClickAirplaneToggle(root)) {
            when (stage) {
                Stage.TURN_ON -> {
                    stage = Stage.IDLE
                    Log.i(TAG, "Airplane mode turned ON, waiting ${delayMs}ms")
                    handler.postDelayed({
                        stage = Stage.TURN_OFF
                        performGlobalAction(GLOBAL_ACTION_QUICK_SETTINGS)
                        handler.postDelayed({ fallbackOpenSettingsIfStillPending() }, 1200L)
                    }, delayMs)
                }
                Stage.TURN_OFF -> {
                    stage = Stage.IDLE
                    Log.i(TAG, "Airplane mode turned OFF")
                    handler.postDelayed({
                        performGlobalAction(GLOBAL_ACTION_HOME)
                        onComplete?.invoke(true, "IP rotation completed via Accessibility")
                        onComplete = null
                    }, 500L)
                }
                Stage.IDLE -> Unit
            }
        }
    }

    override fun onInterrupt() {
        Log.w(TAG, "AccessibilityService interrupted")
    }

    override fun onDestroy() {
        super.onDestroy()
        if (instance === this) instance = null
    }

    fun startRotation(waitMs: Long = DEFAULT_DELAY_MS, callback: (Boolean, String) -> Unit) {
        delayMs = waitMs.coerceIn(2_000L, 20_000L)
        onComplete = callback
        stage = Stage.TURN_ON
        val opened = performGlobalAction(GLOBAL_ACTION_QUICK_SETTINGS)
        if (!opened) {
            openAirplaneSettings()
        } else {
            handler.postDelayed({ fallbackOpenSettingsIfStillPending() }, 1200L)
        }
        handler.postDelayed({
            if (stage != Stage.IDLE) {
                stage = Stage.IDLE
                onComplete?.invoke(false, "Timed out locating Airplane Mode toggle")
                onComplete = null
            }
        }, waitMs + 15_000L)
    }

    private fun fallbackOpenSettingsIfStillPending() {
        if (stage == Stage.IDLE) return
        val root = rootInActiveWindow
        if (root == null || !tryClickAirplaneToggle(root)) {
            openAirplaneSettings()
        }
    }

    private fun openAirplaneSettings() {
        runCatching {
            val intent = Intent(Settings.ACTION_AIRPLANE_MODE_SETTINGS)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            startActivity(intent)
        }
    }

    private fun tryClickAirplaneToggle(root: AccessibilityNodeInfo): Boolean {
        val keywords = listOf("airplane", "modo avião", "avião", "modo avión", "avión", "flight mode")
        val queue = ArrayDeque<AccessibilityNodeInfo>()
        queue.add(root)
        while (queue.isNotEmpty()) {
            val node = queue.removeFirst()
            val text = "${node.text ?: ""} ${node.contentDescription ?: ""}".lowercase()
            if (keywords.any { text.contains(it) }) {
                var target: AccessibilityNodeInfo? = node
                while (target != null && !target.isClickable) {
                    target = target.parent
                }
                if (target != null && target.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
                    return true
                }
            }
            for (i in 0 until node.childCount) {
                node.getChild(i)?.let { queue.add(it) }
            }
        }
        return false
    }

    companion object {
        private const val TAG = "AirplaneA11yService"
        private const val DEFAULT_DELAY_MS = 4_000L

        @Volatile
        var instance: AirplaneModeAccessibilityService? = null
            private set

        val isConnected: Boolean get() = instance != null
    }
}
