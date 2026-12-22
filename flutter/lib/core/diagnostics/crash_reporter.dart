import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:firebase_crashlytics/firebase_crashlytics.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';
import 'package:setu_mobile/core/config/app_flavor.dart';
import 'package:setu_mobile/core/storage/offline_blob_store.dart';

/// Crash capture + reporting, two channels:
///
/// 1. **Automatic** — Firebase Crashlytics (project setu-723bb). Dart errors,
///    Java/Kotlin crashes and native crashes are uploaded on the next launch
///    with no user action.
/// 2. **User-sent** — everything is also kept in a local log. On the launch
///    after a crash the app offers "Send report", which opens the share
///    sheet (WhatsApp / e-mail / Drive) with a plain-text report the user
///    can forward to the developer. Also available any time from
///    Offline Data › "Send diagnostic report".
///
/// Crashes that kill the process before Dart runs (e.g. out-of-memory at
/// startup) are recovered from Android's own exit records (Android 11+) or,
/// on older phones, from a "launch never became stable" marker.
///
/// Deliberately independent of SharedPreferences — a broken prefs file was
/// exactly the kind of crash this must survive and report.
class CrashReporter {
  CrashReporter._();
  static final CrashReporter instance = CrashReporter._();

  static const _channel = MethodChannel('com.setu.mobile/diagnostics');
  static const _maxEntries = 20;
  static const _maxBreadcrumbs = 120;

  /// A launch counts as "stable" (no startup crash) after this long.
  static const stableAfter = Duration(seconds: 20);

  Directory? _dir;
  bool _crashlytics = false;
  final List<String> _breadcrumbs = [];
  String _appVersion = '?';
  Map<String, dynamic> _device = const {};
  Timer? _stableTimer;

  // ── Setup ────────────────────────────────────────────────────────────────

  /// Call right after `Firebase.initializeApp()` and BEFORE anything reads
  /// SharedPreferences, so even a crash in early startup is caught.
  Future<void> init({required bool firebaseReady}) async {
    try {
      final base = await getApplicationSupportDirectory();
      final dir = Directory('${base.path}${Platform.pathSeparator}diagnostics');
      if (!await dir.exists()) await dir.create(recursive: true);
      _dir = dir;
    } catch (_) {}

    try {
      final info = await PackageInfo.fromPlatform();
      _appVersion = '${info.version} (${info.buildNumber}) ${AppFlavor.name}';
    } catch (_) {}

    _crashlytics = firebaseReady;
    if (_crashlytics) {
      try {
        final c = FirebaseCrashlytics.instance;
        await c.setCrashlyticsCollectionEnabled(!kDebugMode);
        await c.setCustomKey('flavor', AppFlavor.name);
      } catch (_) {
        _crashlytics = false;
      }
    }

    // Dart errors — framework (build/layout/paint) and everything else.
    final previousOnError = FlutterError.onError;
    FlutterError.onError = (details) {
      previousOnError?.call(details);
      _record(details.exception, details.stack,
          kind: 'Flutter error', context: details.context?.toString(), fatal: false);
      if (_crashlytics) {
        FirebaseCrashlytics.instance.recordFlutterError(details).catchError((_) {});
      }
    };
    // Uncaught async errors are logged but the app keeps running (we return
    // true below), so they are not crashes — no prompt, non-fatal in
    // Crashlytics. Real process deaths (crash, ANR, out of memory) come
    // from Android's exit records on the next launch and do prompt.
    PlatformDispatcher.instance.onError = (error, stack) {
      _record(error, stack, kind: 'Uncaught error', fatal: false);
      if (_crashlytics) {
        FirebaseCrashlytics.instance
            .recordError(error, stack, fatal: false)
            .catchError((_) {});
      }
      return true; // handled — keeps the app alive where possible
    };

    await _checkPreviousLaunch();
    breadcrumb('App start $_appVersion');
  }

  /// Marks this launch as healthy after [stableAfter]. Call after runApp.
  void startStableTimer() {
    _stableTimer?.cancel();
    _stableTimer = Timer(stableAfter, () async {
      final state = await _readState();
      state['launchStable'] = true;
      await _writeState(state);
    });
  }

  // ── Recording ────────────────────────────────────────────────────────────

  /// Short "what was the app doing" trail included in every report.
  void breadcrumb(String message) {
    final line = '${DateTime.now().toIso8601String().substring(11, 19)}  $message';
    _breadcrumbs.add(line);
    if (_breadcrumbs.length > _maxBreadcrumbs) _breadcrumbs.removeAt(0);
    if (_crashlytics) {
      FirebaseCrashlytics.instance.log(message).catchError((_) {});
    }
    // Persist so a hard kill (out of memory) still leaves the trail.
    _appendFile('breadcrumbs.log', '$line\n', maxBytes: 48 * 1024);
  }

  /// Report a caught-but-unexpected error (non-fatal).
  Future<void> recordError(Object error, StackTrace? stack, {String? context}) async {
    await _record(error, stack, kind: 'Caught error', context: context, fatal: false);
    if (_crashlytics) {
      try {
        await FirebaseCrashlytics.instance
            .recordError(error, stack, reason: context, fatal: false);
      } catch (_) {}
    }
  }

  Future<void> _record(Object error, StackTrace? stack,
      {required String kind, String? context, required bool fatal}) async {
    try {
      await _addEntry({
        'time': DateTime.now().toIso8601String(),
        'kind': fatal ? '$kind (fatal)' : kind,
        'summary': _trim(error.toString(), 2000),
        if (context != null) 'context': context,
        'stack': _trim(stack?.toString() ?? '', 12000),
        'version': _appVersion,
        // Only crash-level problems prompt the user; non-fatal framework
        // errors are kept for the report but don't trigger the dialog.
        'prompt': fatal,
        'reported': false,
      });
    } catch (_) {}
  }

  // ── Previous launch / Android exit records ───────────────────────────────

  Future<void> _checkPreviousLaunch() async {
    final state = await _readState();
    final now = DateTime.now().millisecondsSinceEpoch;
    final lastCheck = (state['lastExitCheckMs'] as int?) ?? (now - 7 * 86400000);

    try {
      _device = Map<String, dynamic>.from(
          await _channel.invokeMethod<Map<dynamic, dynamic>>('deviceInfo') ?? {});
    } catch (_) {}
    final sdk = _device['sdk'] as int? ?? 0;

    var foundNative = false;
    try {
      final exits = await _channel.invokeMethod<List<dynamic>>(
              'exitReasons', {'sinceMs': lastCheck}) ??
          const [];
      for (final e in exits.whereType<Map<dynamic, dynamic>>()) {
        foundNative = true;
        final ts = e['timestamp'] as int? ?? 0;
        final reason = '${e['reason']}';
        final desc = '${e['description'] ?? ''}';
        // Android routinely closes apps sitting in the background to free
        // memory (importance ≥ 400 = cached/background). The user never sees
        // it — the app just starts fresh next time — so it is not a crash:
        // keep it in the report for context, but don't prompt or alert.
        final importance = e['importance'] as int? ?? 0;
        final backgroundReclaim =
            reason.startsWith('LOW_MEMORY') && importance >= 400;
        await _addEntry({
          'time': DateTime.fromMillisecondsSinceEpoch(ts).toIso8601String(),
          'kind': backgroundReclaim
              ? 'App closed by Android while in background: $reason (normal, not a crash)'
              : 'App closed by Android: $reason',
          'summary': desc.isEmpty ? reason : desc,
          'stack': _trim('${e['trace'] ?? ''}', 48000),
          'memory': 'PSS ${e['pssKb']} KB, RSS ${e['rssKb']} KB, '
              'importance $importance, process ${e['process']}',
          'version': '(previous launch)',
          'prompt': !backgroundReclaim,
          'reported': false,
        });
        if (_crashlytics && !backgroundReclaim) {
          try {
            await FirebaseCrashlytics.instance.recordError(
              'Previous process exit: $reason — $desc',
              StackTrace.empty,
              reason: 'ApplicationExitInfo',
              fatal: false,
            );
          } catch (_) {}
        }
      }
    } catch (_) {}

    // Android < 11 has no exit records — fall back to the stability marker.
    if (!foundNative &&
        sdk < 30 &&
        state['launchStarted'] != null &&
        state['launchStable'] != true) {
      await _addEntry({
        'time': state['launchStarted'],
        'kind': 'Previous launch ended within ${stableAfter.inSeconds}s of starting',
        'summary': 'The app stopped before it finished starting (possible crash). '
            'Previous version: ${state['launchVersion']}',
        'stack': '',
        'version': '${state['launchVersion']}',
        'prompt': true,
        'reported': false,
      });
    }

    // Previous breadcrumbs belong to the crashed session — keep a copy.
    try {
      final prev = await _readFile('breadcrumbs.log');
      if (prev != null && prev.isNotEmpty) {
        await _writeFile('breadcrumbs_previous.log', prev);
        await _writeFile('breadcrumbs.log', '');
      }
    } catch (_) {}

    state['lastExitCheckMs'] = now;
    state['launchStarted'] = DateTime.now().toIso8601String();
    state['launchVersion'] = _appVersion;
    state['launchStable'] = false;
    await _writeState(state);
  }

  // ── Reporting ────────────────────────────────────────────────────────────

  /// True when a crash since the last sent report should prompt the user.
  Future<bool> hasUnreportedCrash() async {
    final entries = await _readEntries();
    return entries.any((e) => e['prompt'] == true && e['reported'] != true);
  }

  Future<void> markAllReported() async {
    final entries = await _readEntries();
    for (final e in entries) {
      e['reported'] = true;
    }
    await _writeFile('crashes.json', jsonEncode(entries));
  }

  /// Plain-text report — no passwords/tokens; only app/device facts, errors
  /// and the in-app activity trail.
  Future<String> buildReport() async {
    final b = StringBuffer()
      ..writeln('SETU crash / diagnostic report')
      ..writeln('Generated: ${DateTime.now().toIso8601String()}')
      ..writeln('App: $_appVersion')
      ..writeln('Crashlytics: ${_crashlytics ? 'on (sent automatically too)' : 'off'}');
    try {
      final d = Map<String, dynamic>.from(
          await _channel.invokeMethod<Map<dynamic, dynamic>>('deviceInfo') ?? {});
      b.writeln('Device: ${d['manufacturer']} ${d['model']}, Android ${d['android']} (SDK ${d['sdk']})');
      b.writeln('RAM: ${d['deviceRamMb']} MB total, ${d['deviceFreeRamMb']} MB free'
          '${d['lowRamDevice'] == true ? ' (low-RAM device)' : ''}; '
          'app heap limit ${d['appHeapLimitMb']} MB');
      b.writeln('Free storage: ${d['freeStorageMb']} MB; settings file: ${d['prefsFileKb']} KB');
    } catch (_) {}
    try {
      final blobs = await OfflineBlobStore.instance.sizeBytes();
      b.writeln('Offline data files: ${(blobs / (1024 * 1024)).toStringAsFixed(1)} MB');
    } catch (_) {}

    final entries = await _readEntries();
    b
      ..writeln()
      ..writeln('===== Crashes / errors (${entries.length}, newest first) =====');
    for (final e in entries.reversed) {
      b
        ..writeln()
        ..writeln('[${e['time']}] ${e['kind']}  — app ${e['version']}')
        ..writeln('${e['summary']}');
      if (e['context'] != null) b.writeln('Context: ${e['context']}');
      if (e['memory'] != null) b.writeln('Memory: ${e['memory']}');
      final st = '${e['stack'] ?? ''}'.trim();
      if (st.isNotEmpty) b.writeln(st);
    }

    final prevCrumbs = await _readFile('breadcrumbs_previous.log');
    if (prevCrumbs != null && prevCrumbs.trim().isNotEmpty) {
      b
        ..writeln()
        ..writeln('===== Activity before the last close =====')
        ..writeln(prevCrumbs.trim());
    }
    b
      ..writeln()
      ..writeln('===== Activity this session =====')
      ..writeln(_breadcrumbs.join('\n'));

    try {
      final native = await _channel.invokeMethod<String>('nativeLog');
      if (native != null && native.trim().isNotEmpty) {
        b
          ..writeln()
          ..writeln('===== Native log =====')
          ..writeln(native.trim());
      }
    } catch (_) {}
    return b.toString();
  }

  /// Writes the report to a file and opens the share sheet.
  Future<void> shareReport() async {
    final text = await buildReport();
    final tmp = await getTemporaryDirectory();
    final stamp = DateTime.now().toIso8601String().replaceAll(RegExp(r'[:.]'), '-');
    final file = File('${tmp.path}${Platform.pathSeparator}setu_crash_report_$stamp.txt');
    await file.writeAsString(text);
    await SharePlus.instance.share(ShareParams(
      files: [XFile(file.path, mimeType: 'text/plain')],
      subject: 'SETU crash report — $_appVersion',
      text: 'SETU crash report ($_appVersion). Please forward to the SETU app team.',
    ));
    await markAllReported();
  }

  // ── Storage helpers (plain files, never SharedPreferences) ───────────────

  Future<List<Map<String, dynamic>>> _readEntries() async {
    final raw = await _readFile('crashes.json');
    if (raw == null || raw.isEmpty) return [];
    try {
      return (jsonDecode(raw) as List<dynamic>)
          .whereType<Map<String, dynamic>>()
          .toList();
    } catch (_) {
      return [];
    }
  }

  Future<void> _addEntry(Map<String, dynamic> entry) async {
    final entries = await _readEntries()..add(entry);
    while (entries.length > _maxEntries) {
      entries.removeAt(0);
    }
    await _writeFile('crashes.json', jsonEncode(entries));
  }

  Future<Map<String, dynamic>> _readState() async {
    final raw = await _readFile('state.json');
    if (raw == null || raw.isEmpty) return {};
    try {
      return jsonDecode(raw) as Map<String, dynamic>;
    } catch (_) {
      return {};
    }
  }

  Future<void> _writeState(Map<String, dynamic> s) => _writeFile('state.json', jsonEncode(s));

  File? _f(String name) {
    final d = _dir;
    return d == null ? null : File('${d.path}${Platform.pathSeparator}$name');
  }

  Future<String?> _readFile(String name) async {
    try {
      final f = _f(name);
      if (f == null || !await f.exists()) return null;
      return await f.readAsString();
    } catch (_) {
      return null;
    }
  }

  Future<void> _writeFile(String name, String content) async {
    try {
      final f = _f(name);
      if (f != null) await f.writeAsString(content, flush: true);
    } catch (_) {}
  }

  /// Breadcrumb appends are fire-and-forget and several can start in the
  /// same millisecond; run them one at a time. Concurrent appends each
  /// seek to the same end offset and overwrite one another, which garbled
  /// the activity trail ("loading settings\ntore").
  Future<void> _appendQueue = Future<void>.value();

  Future<void> _appendFile(String name, String content, {required int maxBytes}) {
    final next = _appendQueue.then(
        (_) => _appendFileNow(name, content, maxBytes: maxBytes));
    _appendQueue = next.catchError((_) {});
    return next;
  }

  Future<void> _appendFileNow(String name, String content, {required int maxBytes}) async {
    try {
      final f = _f(name);
      if (f == null) return;
      if (await f.exists() && await f.length() > maxBytes) {
        // Keep the newer half.
        final s = await f.readAsString();
        await f.writeAsString(s.substring(s.length ~/ 2));
      }
      await f.writeAsString(content, mode: FileMode.append);
    } catch (_) {}
  }

  static String _trim(String s, int max) =>
      s.length <= max ? s : '${s.substring(0, max)}… [${s.length - max} chars cut]';
}
