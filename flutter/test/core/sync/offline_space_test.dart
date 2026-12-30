import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:setu_mobile/core/sync/offline_space.dart';

void main() {
  final t0 = DateTime(2026, 1, 1);
  ({String path, int size, DateTime modified}) f(String p, int kb, int day) =>
      (path: p, size: kb * 1024, modified: t0.add(Duration(days: day)));

  test('removes oldest first, just enough, never a kept photo', () {
    final files = [f('new', 300, 9), f('old', 200, 1), f('older', 200, 0), f('mid', 200, 5)];
    expect(OfflineSpace.pickOldest(files, 300 * 1024, {'older'}), ['old', 'mid']);
  });

  test('nothing removable → empty', () {
    expect(OfflineSpace.pickOldest([f('a', 100, 0)], 50 * 1024, {'a'}), isEmpty);
    expect(OfflineSpace.pickOldest([f('a', 100, 0)], 0, {}), isEmpty);
  });

  test('deletes files on disk and reports bytes freed', () async {
    final dir = Directory.systemTemp.createTempSync('setu_photos_');
    addTearDown(() => dir.deleteSync(recursive: true));
    File mk(String name, int bytes, int day) {
      final file = File('${dir.path}/$name')..writeAsBytesSync(List.filled(bytes, 1));
      file.setLastModifiedSync(t0.add(Duration(days: day)));
      return file;
    }

    final old = mk('old.jpg', 1000, 0);
    final keep = mk('keep.jpg', 1000, -5); // oldest, but needed
    final recent = mk('recent.jpg', 1000, 3);
    final freed = await OfflineSpace.freeOldestPhotos(500, {keep.path}, dir: dir);
    expect(freed, 1000);
    expect(old.existsSync(), isFalse);
    expect(keep.existsSync(), isTrue);
    expect(recent.existsSync(), isTrue);
  });
}
