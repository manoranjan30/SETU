import 'package:flutter_cache_manager/flutter_cache_manager.dart';

/// Custom cache manager for SETU server photos.
///
/// Policy (size cap takes priority):
///   - Max entries : 3000 objects (evicts oldest when full) — sized for the
///                   offline downloader's snag evidence photos
///   - Max age     : 30 days (evicted photos are re-fetched by the next
///                   offline download, or on view)
///
/// The 300 MB hard cap is enforced by [MediaCleanupService] on each
/// app launch, which deletes oldest cached files until under the limit.
///
/// Usage with CachedNetworkImage:
/// ```dart
/// CachedNetworkImage(
///   imageUrl: url,
///   cacheManager: SetuPhotoCacheManager(),
/// )
/// ```
class SetuPhotoCacheManager extends CacheManager with ImageCacheManager {
  static const _cacheKey = 'setu_photos';

  static final SetuPhotoCacheManager _instance = SetuPhotoCacheManager._();
  factory SetuPhotoCacheManager() => _instance;

  SetuPhotoCacheManager._()
      : super(Config(
          _cacheKey,
          stalePeriod: const Duration(days: 30),
          maxNrOfCacheObjects: 3000,
        ));
}
