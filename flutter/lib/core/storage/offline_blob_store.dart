import 'dart:io';

import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// File-backed key → JSON-string store for large offline caches
/// (snag unit details, inspection details, incidents, tower data…).
///
/// Why not SharedPreferences: on Android all prefs live in ONE XML file that
/// is parsed completely — and copied into Dart — on every app start. Once
/// the offline download put tens of MB in it, the next launch ran out of
/// memory and crashed before the first frame (clearing app data "fixed" it).
/// Here every key is its own file, read only when needed.
class OfflineBlobStore {
  OfflineBlobStore._();
  static final OfflineBlobStore instance = OfflineBlobStore._();

  /// Key prefixes that used to live in SharedPreferences. The native side
  /// (SetuApplication.kt) drops the same prefixes from an oversized prefs
  /// file before Flutter loads it — keep both lists in sync.
  static const migratedPrefixes = <String>[
    'snag_offline_overview_',
    'snag_offline_list_',
    'snag_offline_vendors_',
    'tower_progress_',
    'building_coords_',
    'ehs_incidents_',
    'quality_inspections_',
    'inspection_detail_',
  ];

  /// Overridable in tests.
  static Future<Directory> Function() baseDirProvider =
      getApplicationSupportDirectory;

  Directory? _dir;

  Future<Directory> _root() async {
    final d = _dir;
    if (d != null) return d;
    final base = await baseDirProvider();
    final dir = Directory('${base.path}${Platform.pathSeparator}offline_blobs');
    if (!await dir.exists()) await dir.create(recursive: true);
    return _dir = dir;
  }

  /// Keys are app-generated (letters, digits, `_`); anything else is
  /// replaced so a key can never escape the directory.
  static String _fileName(String key) =>
      '${key.replaceAll(RegExp(r'[^A-Za-z0-9_\-]'), '_')}.json';

  Future<File> _file(String key) async =>
      File('${(await _root()).path}${Platform.pathSeparator}${_fileName(key)}');

  Future<String?> read(String key) async {
    try {
      final f = await _file(key);
      if (!await f.exists()) return null;
      return await f.readAsString();
    } catch (_) {
      return null;
    }
  }

  Future<bool> exists(String key) async {
    try {
      return await (await _file(key)).exists();
    } catch (_) {
      return false;
    }
  }

  /// Atomic write (temp file + rename) so a crash mid-write never leaves a
  /// half-written JSON file behind. Best-effort: a cache write failure
  /// (disk full…) must never fail the live screen that triggered it.
  Future<bool> write(String key, String value) async {
    try {
      final f = await _file(key);
      final tmp = File('${f.path}.tmp');
      await tmp.writeAsString(value, flush: true);
      await tmp.rename(f.path);
      return true;
    } catch (_) {
      return false;
    }
  }

  Future<void> remove(String key) async {
    try {
      final f = await _file(key);
      if (await f.exists()) await f.delete();
    } catch (_) {}
  }

  /// Keys (as written) starting with [prefix].
  Future<List<String>> keys(String prefix) async {
    final out = <String>[];
    try {
      await for (final e in (await _root()).list()) {
        if (e is! File) continue;
        final name = e.uri.pathSegments.last;
        if (!name.endsWith('.json')) continue;
        final key = name.substring(0, name.length - 5);
        if (key.startsWith(prefix)) out.add(key);
      }
    } catch (_) {}
    return out;
  }

  /// Total bytes on disk (for the diagnostics report).
  Future<int> sizeBytes() async {
    var total = 0;
    try {
      await for (final e in (await _root()).list()) {
        if (e is File) total += await e.length();
      }
    } catch (_) {}
    return total;
  }

  Future<void> clear() async {
    try {
      final dir = await _root();
      if (await dir.exists()) await dir.delete(recursive: true);
    } catch (_) {}
    _dir = null;
  }

  /// One-time move of the large caches out of SharedPreferences (installs
  /// that downloaded data with an older version). Safe to call every start:
  /// it is a no-op once nothing matches.
  Future<int> migrateFromPrefs(SharedPreferences prefs) async {
    var moved = 0;
    final keys = prefs
        .getKeys()
        .where((k) => migratedPrefixes.any(k.startsWith))
        .toList();
    for (final k in keys) {
      try {
        final v = prefs.get(k);
        // Remove from prefs even if the file write fails — it's only a
        // cache (re-downloaded next sync), and leaving it is what crashes.
        if (v is String) await write(k, v);
        await prefs.remove(k);
        moved++;
      } catch (_) {}
    }
    return moved;
  }
}
