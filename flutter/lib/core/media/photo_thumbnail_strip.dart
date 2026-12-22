import 'dart:io';
import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:setu_mobile/core/media/full_screen_photo_viewer.dart';
import 'package:setu_mobile/core/media/photo_cache_manager.dart';

/// Horizontal scrollable strip of photo thumbnails.
///
/// Tapping any thumbnail opens [FullScreenPhotoViewer].
/// When [canDelete] is true, each thumbnail shows an ✕ button that calls [onDelete].
/// When [onEdit] is provided, each thumbnail also shows a pencil button that
/// re-opens the photo in the annotation editor (see [editAddedPhoto]) —
/// lets a photo be touched up after adding it but before final submission.
class PhotoThumbnailStrip extends StatelessWidget {
  final List<String> photoUrls;
  final bool canDelete;
  final void Function(String url)? onDelete;
  final void Function(int index, String url)? onEdit;

  const PhotoThumbnailStrip({
    super.key,
    required this.photoUrls,
    this.canDelete = false,
    this.onDelete,
    this.onEdit,
  });

  /// Returns true when [url] is a local file path (not a remote URL).
  static bool isLocalPath(String url) =>
      url.startsWith('/') || url.startsWith('file://');

  @override
  Widget build(BuildContext context) {
    if (photoUrls.isEmpty) return const SizedBox.shrink();

    return SizedBox(
      height: 76,
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(vertical: 2),
        itemCount: photoUrls.length,
        separatorBuilder: (_, __) => const SizedBox(width: 6),
        itemBuilder: (context, i) {
          return _Thumbnail(
            url: photoUrls[i],
            canDelete: canDelete,
            onDelete: onDelete != null ? () => onDelete!(photoUrls[i]) : null,
            onEdit: onEdit != null ? () => onEdit!(i, photoUrls[i]) : null,
            onTap: () => FullScreenPhotoViewer.show(
              context,
              photoUrls,
              initialIndex: i,
            ),
          );
        },
      ),
    );
  }
}

class _Thumbnail extends StatelessWidget {
  final String url;
  final bool canDelete;
  final VoidCallback? onDelete;
  final VoidCallback? onEdit;
  final VoidCallback onTap;

  const _Thumbnail({
    required this.url,
    required this.canDelete,
    this.onDelete,
    this.onEdit,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final isLocal = PhotoThumbnailStrip.isLocalPath(url);
    return Stack(
      clipBehavior: Clip.none,
      children: [
        GestureDetector(
          onTap: onTap,
          child: ClipRRect(
            borderRadius: BorderRadius.circular(8),
            child: isLocal
                ? Image.file(
                    File(url.replaceFirst('file://', '')),
                    width: 72,
                    height: 72,
                    // Decode a thumbnail-sized bitmap, not the full photo —
                    // much less memory and faster scrolling in long lists.
                    cacheWidth: 216,
                    fit: BoxFit.cover,
                    errorBuilder: (_, __, ___) => Container(
                      width: 72,
                      height: 72,
                      color: Colors.grey.shade200,
                      child: const Icon(Icons.broken_image_outlined,
                          color: Colors.grey, size: 28),
                    ),
                  )
                : CachedNetworkImage(
                    imageUrl: url,
                    cacheManager: SetuPhotoCacheManager(),
                    width: 72,
                    height: 72,
                    memCacheWidth: 216,
                    fit: BoxFit.cover,
                    placeholder: (_, __) => Container(
                      width: 72,
                      height: 72,
                      color: Colors.grey.shade200,
                      child: const Icon(Icons.photo_outlined,
                          color: Colors.grey, size: 28),
                    ),
                    errorWidget: (_, __, ___) => Container(
                      width: 72,
                      height: 72,
                      color: Colors.grey.shade200,
                      child: const Icon(Icons.broken_image_outlined,
                          color: Colors.grey, size: 28),
                    ),
                  ),
          ),
        ),
        if (onEdit != null)
          Positioned(
            bottom: -6,
            right: -6,
            child: GestureDetector(
              onTap: onEdit,
              child: Container(
                width: 20,
                height: 20,
                decoration: BoxDecoration(
                  color: Colors.blue.shade600,
                  shape: BoxShape.circle,
                  boxShadow: [
                    BoxShadow(
                      color: Colors.black.withValues(alpha: 0.3),
                      blurRadius: 3,
                    ),
                  ],
                ),
                child: const Icon(Icons.edit, size: 11, color: Colors.white),
              ),
            ),
          ),
        if (canDelete && onDelete != null)
          Positioned(
            top: -6,
            right: -6,
            child: GestureDetector(
              onTap: onDelete,
              child: Container(
                width: 20,
                height: 20,
                decoration: BoxDecoration(
                  color: Colors.red.shade600,
                  shape: BoxShape.circle,
                  boxShadow: [
                    BoxShadow(
                      color: Colors.black.withValues(alpha: 0.3),
                      blurRadius: 3,
                    ),
                  ],
                ),
                child: const Icon(Icons.close, size: 12, color: Colors.white),
              ),
            ),
          ),
      ],
    );
  }
}
