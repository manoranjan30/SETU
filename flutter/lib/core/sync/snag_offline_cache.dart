import 'dart:convert';

import 'package:setu_mobile/core/storage/offline_blob_store.dart';

/// Read-side offline cache for the Snag/De-snag module.
///
/// Unlike quality/progress/EHS, snag has no server-side delta-sync endpoint
/// to pull incremental changes from, so this is a "last known good"
/// snapshot: every successful load of the process-step/unit overview or a
/// unit's list detail is cached (and the background download fills it for
/// every started unit). If a later load fails purely because the device is
/// offline, the bloc falls back to this snapshot. A 4xx/5xx failure does
/// NOT fall back — a cached snapshot masking a real server error would be
/// misleading.
///
/// Stored in [OfflineBlobStore] (one file per key), NOT SharedPreferences —
/// a full unit-detail cache in prefs crashed the app on the next launch.
class SnagOfflineCache {
  static const _overviewPrefix = 'snag_offline_overview_';
  static const _listPrefix = 'snag_offline_list_';
  static const _vendorPrefix = 'snag_offline_vendors_';

  final OfflineBlobStore _store;
  SnagOfflineCache._(this._store);

  static Future<SnagOfflineCache> create() async =>
      SnagOfflineCache._(OfflineBlobStore.instance);

  Future<void> saveOverview(int projectId,
          {required List<dynamic> processSteps, required List<dynamic> units}) =>
      _store.write(
        '$_overviewPrefix$projectId',
        jsonEncode({'processSteps': processSteps, 'units': units}),
      );

  /// Returns `(processSteps, units)` from the last cached snapshot for
  /// [projectId], or `null` if nothing has ever been cached.
  Future<(List<dynamic>, List<dynamic>)?> readOverview(int projectId) async {
    final raw = await _store.read('$_overviewPrefix$projectId');
    if (raw == null) return null;
    try {
      final decoded = jsonDecode(raw) as Map<String, dynamic>;
      return (
        decoded['processSteps'] as List<dynamic>? ?? [],
        decoded['units'] as List<dynamic>? ?? [],
      );
    } catch (_) {
      return null; // corrupt cache entry — treat as absent rather than crash
    }
  }

  /// Project vendor list — vendor is mandatory when raising a snag point,
  /// so it must be available offline too.
  Future<void> saveVendors(int projectId, List<dynamic> vendors) =>
      _store.write('$_vendorPrefix$projectId', jsonEncode(vendors));

  Future<List<dynamic>?> readVendors(int projectId) async {
    final raw = await _store.read('$_vendorPrefix$projectId');
    if (raw == null) return null;
    try {
      return jsonDecode(raw) as List<dynamic>;
    } catch (_) {
      return null;
    }
  }

  Future<void> saveListDetail(int listId, Map<String, dynamic> data) =>
      _store.write('$_listPrefix$listId', jsonEncode(data));

  Future<bool> hasListDetail(int listId) => _store.exists('$_listPrefix$listId');

  /// Visits every cached unit detail on this phone (all units, all
  /// projects), decoding one file at a time so only one unit is in memory
  /// at once — there can be hundreds.
  Future<void> forEachListDetail(void Function(Map<String, dynamic> list) visit) async {
    for (final key in await _store.keys(_listPrefix)) {
      final raw = await _store.read(key);
      if (raw == null) continue;
      Map<String, dynamic> m;
      try {
        m = jsonDecode(raw) as Map<String, dynamic>;
      } catch (_) {
        continue;
      }
      visit(m);
    }
  }

  Future<Map<String, dynamic>?> readListDetail(int listId) async {
    final raw = await _store.read('$_listPrefix$listId');
    if (raw == null) return null;
    try {
      return jsonDecode(raw) as Map<String, dynamic>;
    } catch (_) {
      return null;
    }
  }
}
