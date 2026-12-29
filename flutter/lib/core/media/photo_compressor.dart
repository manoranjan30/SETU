import 'dart:io';
import 'package:flutter_image_compress/flutter_image_compress.dart';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';

/// WhatsApp-style photo compression before upload.
///
/// Resizes to max 1280px, strips EXIF, and targets ~150–250KB output.
/// Call [compress] before uploading, then [deleteTempFile] after the upload
/// completes (success or failure) to avoid leaving files on device.
class PhotoCompressor {
  PhotoCompressor._();

  /// Longest side requested from the camera/gallery picker. Big enough for
  /// readable markup, far smaller than a 50–200 MP original.
  static const double captureMaxPx = 2560;

  /// Output above this gets one more, stronger pass (busy scenes at high
  /// quality can still come out at 500 KB+).
  static const _targetMaxBytes = 350 * 1024;

  /// Compress [sourcePath] and return the path of the compressed temp file.
  ///
  /// Quality ladder (mirrors WhatsApp):
  ///   ≥ 4 MB source  → quality 75
  ///   ≥ 2 MB source  → quality 80
  ///   < 2 MB source  → quality 85
  ///
  /// Output is always JPEG, max 1280 × 1280 (aspect ratio preserved, no upscale).
  static Future<String> compress(String sourcePath, {int maxPx = 1280}) async {
    final sourceFile = File(sourcePath);
    final sourceSize = await sourceFile.length();

    final quality = sourceSize >= 4 * 1024 * 1024
        ? 75
        : sourceSize >= 2 * 1024 * 1024
            ? 80
            : 85;

    final tempDir = await getTemporaryDirectory();
    final targetPath = p.join(
      tempDir.path,
      'setu_upload_${DateTime.now().millisecondsSinceEpoch}.jpg',
    );

    final result = await FlutterImageCompress.compressAndGetFile(
      sourcePath,
      targetPath,
      minWidth: maxPx,
      minHeight: maxPx,
      quality: quality,
      keepExif: false,
      format: CompressFormat.jpeg,
    );

    // Fallback to original if compression failed (shouldn't happen in practice)
    if (result == null) return sourcePath;

    // Second pass for stubborn photos: quality 60 at the same 1280 px is
    // still clear for snag evidence and roughly halves the size.
    try {
      if (await result.length() > _targetMaxBytes) {
        final smallerPath = targetPath.replaceFirst('.jpg', '_s.jpg');
        final smaller = await FlutterImageCompress.compressAndGetFile(
          result.path,
          smallerPath,
          minWidth: maxPx,
          minHeight: maxPx,
          quality: 60,
          keepExif: false,
          format: CompressFormat.jpeg,
        );
        if (smaller != null &&
            await smaller.length() < await result.length()) {
          await deleteTempFile(result.path);
          return smaller.path;
        }
        if (smaller != null) await deleteTempFile(smaller.path);
      }
    } catch (_) {}
    return result.path;
  }

  static const _imageExtensions = {'.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif'};

  static bool isImagePath(String path) =>
      _imageExtensions.contains(p.extension(path).toLowerCase());

  /// Safety net applied by the API client to every photo upload: returns a
  /// compressed temp copy of [path], or null when it is not an image or is
  /// already a small JPEG (most screens compress before uploading; this
  /// catches the ones that don't, e.g. gallery picks and documents).
  /// The caller deletes the returned file after the upload.
  static Future<String?> shrinkForUpload(String path, {int maxPx = 1280}) async {
    if (!isImagePath(path)) return null;
    final size = await File(path).length();
    final ext = p.extension(path).toLowerCase();
    if (size <= _targetMaxBytes && (ext == '.jpg' || ext == '.jpeg')) return null;
    final out = await compress(path, maxPx: maxPx);
    if (out == path) return null;
    if (await File(out).length() >= size && (ext == '.jpg' || ext == '.jpeg')) {
      await deleteTempFile(out);
      return null;
    }
    return out;
  }

  /// Photos downloaded for offline use above this size are re-compressed
  /// on the phone to save storage.
  static const offlineShrinkAboveBytes = 300 * 1024;

  /// JPEG bytes of a smaller copy of a downloaded photo ([path]), or null
  /// when it is already small or compression would not help. 1600 px keeps
  /// site evidence clear when zoomed on a phone.
  static Future<List<int>?> shrinkDownloaded(String path) async {
    final size = await File(path).length();
    if (size <= offlineShrinkAboveBytes) return null;
    final out = await FlutterImageCompress.compressWithFile(
      path,
      minWidth: 1600,
      minHeight: 1600,
      quality: 72,
      keepExif: false,
      format: CompressFormat.jpeg,
    );
    if (out == null || out.length > size * 0.85) return null;
    return out;
  }

  /// Silently delete a temp file after upload. Never throws.
  static Future<void> deleteTempFile(String path) async {
    try {
      final file = File(path);
      if (await file.exists()) {
        await file.delete();
      }
    } catch (_) {}
  }
}
