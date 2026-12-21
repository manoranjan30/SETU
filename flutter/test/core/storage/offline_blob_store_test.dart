import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:setu_mobile/core/storage/offline_blob_store.dart';
import 'package:setu_mobile/core/sync/snag_offline_cache.dart';

void main() {
  late Directory tmp;

  setUp(() async {
    tmp = await Directory.systemTemp.createTemp('blobs_test');
    OfflineBlobStore.baseDirProvider = () async => tmp;
    await OfflineBlobStore.instance.clear();
  });

  tearDown(() async {
    await OfflineBlobStore.instance.clear();
    if (await tmp.exists()) await tmp.delete(recursive: true);
  });

  test('migrateFromPrefs moves large caches out of SharedPreferences, keeps the rest', () async {
    SharedPreferences.setMockInitialValues({
      'snag_offline_list_7': '{"id":7,"rounds":[]}',
      'inspection_detail_3': '{"detail":{}}',
      'quality_inspections_1': '[]',
      'server_url': 'https://x',
      'bg_last_sync_ms': 5,
    });
    final prefs = await SharedPreferences.getInstance();
    final moved = await OfflineBlobStore.instance.migrateFromPrefs(prefs);

    expect(moved, 3);
    expect(prefs.getKeys(), {'server_url', 'bg_last_sync_ms'});
    expect(await OfflineBlobStore.instance.read('inspection_detail_3'), '{"detail":{}}');
    final cache = await SnagOfflineCache.create();
    expect((await cache.readListDetail(7))?['id'], 7);
    expect(await cache.hasListDetail(8), isFalse);

    // Second run is a no-op.
    expect(await OfflineBlobStore.instance.migrateFromPrefs(prefs), 0);
  });

  test('forEachListDetail visits every cached unit; clear removes everything', () async {
    final cache = await SnagOfflineCache.create();
    await cache.saveListDetail(1, {'id': 1});
    await cache.saveListDetail(2, {'id': 2});
    await cache.saveVendors(9, [{'id': 3}]);

    final ids = <int>[];
    await cache.forEachListDetail((l) => ids.add(l['id'] as int));
    expect(ids..sort(), [1, 2]);
    expect(await cache.readVendors(9), [{'id': 3}]);

    await OfflineBlobStore.instance.clear();
    expect(await cache.readListDetail(1), isNull);
  });
}
