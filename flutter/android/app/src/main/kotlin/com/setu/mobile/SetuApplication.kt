package com.setu.mobile

import android.util.Log
import android.util.Xml
import io.flutter.app.FlutterApplication
import org.xmlpull.v1.XmlPullParser
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream

/**
 * Runs before Flutter (and before any plugin reads SharedPreferences) in
 * every process start — app launch, WorkManager background task, FCM.
 *
 * Crash fix (1.0.5): the offline download stored large JSON caches in
 * SharedPreferences. Android keeps all prefs in ONE XML file that is parsed
 * fully on first access, and the Flutter plugin then copies every value into
 * Dart — with tens of MB that ran the app out of memory on the next launch.
 * Newer Dart code stores those caches in files (OfflineBlobStore), and moves
 * leftovers there itself, but an install whose prefs file is already too big
 * would crash before that Dart code runs. So here, natively and streaming,
 * we drop just those cache entries when the file is oversized. They are
 * re-downloaded by the next offline sync; login, settings and the offline
 * work queue are untouched.
 */
class SetuApplication : FlutterApplication() {

    override fun onCreate() {
        try {
            PrefsGuard.trimIfOversized(this)
        } catch (t: Throwable) {
            Log.w("SetuApplication", "prefs guard failed", t)
        }
        super.onCreate()
    }
}

object PrefsGuard {
    private const val TAG = "PrefsGuard"
    private const val PREFS_FILE = "FlutterSharedPreferences.xml"

    /** Above this size the file is trimmed (normal installs are < 1 MB). */
    private const val MAX_BYTES = 3L * 1024 * 1024

    /** Must match OfflineBlobStore.migratedPrefixes (Dart), plus the
     *  download fingerprints that point at those caches. Flutter prefixes
     *  every key with "flutter.". */
    private val DROP_PREFIXES = listOf(
        "snag_offline_overview_",
        "snag_offline_list_",
        "snag_offline_vendors_",
        "tower_progress_",
        "building_coords_",
        "ehs_incidents_",
        "quality_inspections_",
        "inspection_detail_",
        "dl_fp_",
    ).map { "flutter.$it" }

    fun prefsFile(app: android.content.Context): File =
        File(File(app.applicationInfo.dataDir, "shared_prefs"), PREFS_FILE)

    fun trimIfOversized(app: android.content.Context) {
        val file = prefsFile(app)
        if (!file.exists() || file.length() <= MAX_BYTES) return
        val before = file.length()
        val tmp = File(file.parentFile, "$PREFS_FILE.trim")
        var kept = 0
        var dropped = 0

        FileInputStream(file).use { input ->
            FileOutputStream(tmp).use { output ->
                val parser = Xml.newPullParser()
                parser.setFeature(XmlPullParser.FEATURE_PROCESS_NAMESPACES, false)
                parser.setInput(input, "UTF-8")
                val out = Xml.newSerializer()
                out.setOutput(output, "UTF-8")
                out.startDocument("UTF-8", true)
                out.startTag(null, "map")

                var event = parser.eventType
                while (event != XmlPullParser.END_DOCUMENT) {
                    // Direct children of <map>: <string>, <long>, <boolean>,
                    // <int>, <float>, <set>.
                    if (event == XmlPullParser.START_TAG && parser.depth == 2) {
                        val name = parser.getAttributeValue(null, "name") ?: ""
                        if (DROP_PREFIXES.any { name.startsWith(it) }) {
                            skipElement(parser)
                            dropped++
                        } else {
                            copyElement(parser, out)
                            kept++
                        }
                    }
                    event = parser.next()
                }
                out.endTag(null, "map")
                out.endDocument()
                output.fd.sync()
            }
        }
        if (!tmp.renameTo(file)) {
            tmp.delete()
            throw IllegalStateException("rename failed")
        }
        val note = "Trimmed oversized prefs: ${before / 1024} KB -> ${file.length() / 1024} KB, " +
            "dropped $dropped cache entries, kept $kept"
        Log.w(TAG, note)
        DiagnosticsLog.append(app, note)
    }

    /** Copies the element the parser is on (incl. attributes, text and
     *  nested <string> children of a <set>) and leaves the parser on its
     *  END_TAG. */
    private fun copyElement(p: XmlPullParser, out: org.xmlpull.v1.XmlSerializer) {
        val startDepth = p.depth
        var event = p.eventType
        while (true) {
            when (event) {
                XmlPullParser.START_TAG -> {
                    out.startTag(null, p.name)
                    for (i in 0 until p.attributeCount) {
                        out.attribute(null, p.getAttributeName(i), p.getAttributeValue(i))
                    }
                }
                XmlPullParser.TEXT -> out.text(p.text)
                XmlPullParser.END_TAG -> {
                    out.endTag(null, p.name)
                    if (p.depth == startDepth) return
                }
            }
            event = p.next()
        }
    }

    private fun skipElement(p: XmlPullParser) {
        val startDepth = p.depth
        var event = p.next()
        while (!(event == XmlPullParser.END_TAG && p.depth == startDepth)) {
            event = p.next()
        }
    }
}

/** Tiny native-side event log the Dart crash reporter includes in reports. */
object DiagnosticsLog {
    fun file(app: android.content.Context): File =
        File(app.filesDir, "native_diagnostics.log")

    fun append(app: android.content.Context, line: String) {
        try {
            val f = file(app)
            if (f.length() > 64 * 1024) f.delete()
            f.appendText("${java.util.Date()}  $line\n")
        } catch (_: Throwable) {
        }
    }
}
