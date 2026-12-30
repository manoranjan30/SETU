import 'dart:io';

import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';

/// Makes room for new offline photos when the phone's offline storage is
/// full: the OLDEST photos that the current download does not need are
/// removed first, so the latest data always gets in.
///
/// Only the photo cache is ever trimmed — offline lists, the database and
/// unsynced work (progress, snag points, the sync queue) are never touched.
/// A removed photo is simply downloaded again if someone opens it online.
class OfflineSpace {
  OfflineSpace._();

  /// Overridable in tests.
  static Future<Directory> Function() photoDirProvider = () async {
    final cache = await getApplicationCacheDirectory();
    return Directory(p.join(cache.path, 'libCachedImageData', 'setu_photos'));
  };

  /// Which files to delete to free [bytesNeeded]: oldest first (by last
  /// modified — opening or re-downloading a photo refreshes it), skipping
  /// [keep]. Returns fewer when not enough can be freed.
  static List<String> pickOldest(
    List<({String path, int size, DateTime modified})> files,
    int bytesNeeded,
    Set<String> keep,
  ) {
    if (bytesNeeded <= 0) return const [];
    final candidates = files.where((f) => !keep.contains(f.path)).toList()
      ..sort((a, b) => a.modified.compareTo(b.modified));
    final out = <String>[];
    var freed = 0;
    for (final f in candidates) {
      if (freed >= bytesNeeded) break;
      out.add(f.path);
      freed += f.size;
    }
    return out;
  }

  /// Deletes the oldest offline photos not in [keep] until [bytesNeeded]
  /// are freed. Returns the bytes actually freed (0 = nothing removable).
  /// [dir] defaults to the photo cache folder.
  static Future<int> freeOldestPhotos(int bytesNeeded, Set<String> keep,
      {Directory? dir}) async {
    try {
      dir ??= await photoDirProvider();
      keep = keep.map(p.normalize).toSet();
      if (!await dir.exists()) return 0;
      final files = <({String path, int size, DateTime modified})>[];
      await for (final e in dir.list(followLinks: false)) {
        if (e is! File) continue;
        try {
          final st = await e.stat();
          files.add((path: p.normalize(e.path), size: st.size, modified: st.modified));
        } catch (_) {}
      }
      final sizes = {for (final f in files) f.path: f.size};
      var freed = 0;
      for (final path in pickOldest(files, bytesNeeded, keep)) {
        try {
          await File(path).delete();
          freed += sizes[path] ?? 0;
        } catch (_) {
          // Already gone / in use — skip it.
        }
      }
      return freed;
    } catch (_) {
      return 0;
    }
  }
}
