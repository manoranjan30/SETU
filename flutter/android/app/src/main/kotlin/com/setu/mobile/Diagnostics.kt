package com.setu.mobile

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import android.os.StatFs

/**
 * Native facts for the crash report. Android 11+ (API 30) records WHY each
 * previous app process ended — crash, native crash, ANR, out-of-memory kill —
 * even when the app died before any Dart code could log anything (e.g. the
 * startup out-of-memory crash). Older Android returns an empty list and the
 * Dart side falls back to its "launch never became stable" marker.
 */
object Diagnostics {

    private fun reasonName(r: Int): String = when (r) {
        ApplicationExitInfo.REASON_ANR -> "ANR (app not responding)"
        ApplicationExitInfo.REASON_CRASH -> "CRASH (Java/Kotlin exception)"
        ApplicationExitInfo.REASON_CRASH_NATIVE -> "CRASH_NATIVE"
        ApplicationExitInfo.REASON_LOW_MEMORY -> "LOW_MEMORY (killed by system)"
        ApplicationExitInfo.REASON_INITIALIZATION_FAILURE -> "INITIALIZATION_FAILURE"
        ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE -> "EXCESSIVE_RESOURCE_USAGE"
        ApplicationExitInfo.REASON_SIGNALED -> "SIGNALED"
        ApplicationExitInfo.REASON_EXIT_SELF -> "EXIT_SELF"
        ApplicationExitInfo.REASON_USER_REQUESTED -> "USER_REQUESTED"
        ApplicationExitInfo.REASON_USER_STOPPED -> "USER_STOPPED"
        ApplicationExitInfo.REASON_DEPENDENCY_DIED -> "DEPENDENCY_DIED"
        ApplicationExitInfo.REASON_PERMISSION_CHANGE -> "PERMISSION_CHANGE"
        ApplicationExitInfo.REASON_OTHER -> "OTHER"
        else -> "UNKNOWN($r)"
    }

    private val abnormal = setOf(
        ApplicationExitInfo.REASON_ANR,
        ApplicationExitInfo.REASON_CRASH,
        ApplicationExitInfo.REASON_CRASH_NATIVE,
        ApplicationExitInfo.REASON_LOW_MEMORY,
        ApplicationExitInfo.REASON_INITIALIZATION_FAILURE,
        ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE,
    )

    /** Abnormal exits after [sinceMs] (newest first), with a trace for ANR /
     *  native crashes where Android keeps one (capped at 48 KB). */
    fun exitReasons(ctx: Context, sinceMs: Long): List<Map<String, Any?>> {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return emptyList()
        val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        return am.getHistoricalProcessExitReasons(ctx.packageName, 0, 20)
            .filter { it.timestamp > sinceMs && it.reason in abnormal }
            .map { info ->
                var trace: String? = null
                if (info.reason == ApplicationExitInfo.REASON_ANR ||
                    info.reason == ApplicationExitInfo.REASON_CRASH_NATIVE
                ) {
                    trace = try {
                        info.traceInputStream?.use { s ->
                            val bytes = s.readBytes()
                            String(bytes, 0, minOf(bytes.size, 48 * 1024))
                        }
                    } catch (_: Throwable) {
                        null
                    }
                }
                mapOf(
                    "timestamp" to info.timestamp,
                    "reason" to reasonName(info.reason),
                    "description" to info.description,
                    "process" to info.processName,
                    "importance" to info.importance,
                    "pssKb" to info.pss,
                    "rssKb" to info.rss,
                    "status" to info.status,
                    "trace" to trace,
                )
            }
    }

    fun deviceInfo(ctx: Context): Map<String, Any?> {
        val am = ctx.getSystemService(Context.ACTIVITY_SERVICE) as ActivityManager
        val mem = ActivityManager.MemoryInfo().also { am.getMemoryInfo(it) }
        val stat = StatFs(ctx.filesDir.absolutePath)
        val prefs = PrefsGuard.prefsFile(ctx)
        return mapOf(
            "manufacturer" to Build.MANUFACTURER,
            "model" to Build.MODEL,
            "android" to Build.VERSION.RELEASE,
            "sdk" to Build.VERSION.SDK_INT,
            "appHeapLimitMb" to am.memoryClass,
            "appLargeHeapLimitMb" to am.largeMemoryClass,
            "deviceRamMb" to mem.totalMem / (1024 * 1024),
            "deviceFreeRamMb" to mem.availMem / (1024 * 1024),
            "lowRamDevice" to am.isLowRamDevice,
            "freeStorageMb" to stat.availableBytes / (1024 * 1024),
            "prefsFileKb" to (if (prefs.exists()) prefs.length() / 1024 else 0),
        )
    }
}
