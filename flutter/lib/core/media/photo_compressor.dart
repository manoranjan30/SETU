import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter_image_compress/flutter_image_compress.dart';
import 'package:image/image.dart' as img;
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';

/// What the phone saw in a photo before compressing it (from a 256 px
/// preview, so it takes a few milliseconds).
class PhotoContent {
  /// Average edge strength, 0 (flat wall / sky) … ~1 (dense texture, text).
  final double detail;

  /// Share of near-white pixels — high for documents, drawings, forms.
  final double whiteShare;

  /// Share of strong edges — text and line drawings have many.
  final double strongEdgeShare;

  const PhotoContent({
    required this.detail,
    required this.whiteShare,
    required this.strongEdgeShare,
  });

  /// Paper document, drawing, challan or screen shot: keep resolution so
  /// the text stays readable.
  bool get looksLikeDocument => whiteShare >= 0.45 && strongEdgeShare >= 0.04;

  PhotoKind get kind => looksLikeDocument
      ? PhotoKind.document
      // Calibrated on real phone photos: plain shots ≈0.03–0.08, typical
      // site photos ≈0.4–0.75.
      : detail < 0.2
          ? PhotoKind.plain
          : detail < 0.5
              ? PhotoKind.normal
              : PhotoKind.detailed;

  @override
  String toString() => 'detail=${detail.toStringAsFixed(3)} '
      'white=${whiteShare.toStringAsFixed(2)} '
      'edges=${strongEdgeShare.toStringAsFixed(3)} → ${kind.name}';
}

enum PhotoKind { plain, normal, detailed, document }

/// How a photo will be compressed: longest side, first quality to try,
/// lowest quality allowed, and target size.
class CompressionPlan {
  final int maxPx;
  final int quality;
  final int minQuality;
  final int targetBytes;
  const CompressionPlan(
      {required this.maxPx,
      required this.quality,
      required this.minQuality,
      required this.targetBytes});

  @override
  String toString() =>
      'max ${maxPx}px, q$quality→q$minQuality, ≤${targetBytes ~/ 1024} KB';
}

/// Smart, content-aware photo compression before upload.
///
/// Instead of one fixed quality for every photo, the phone first looks at a
/// tiny preview of the photo (on the device, offline, no model download):
/// - **plain** scenes (wall, floor, sky) compress hard — small files, no
///   visible loss;
/// - **detailed** scenes (cracks, rebar, fittings) keep more quality so the
///   evidence stays sharp;
/// - **documents / drawings** keep a higher resolution so text is readable.
/// It then searches for the quality that lands under the target size.
/// Output is always JPEG without EXIF, never upscaled.
///
/// Call [compress] before uploading, then [deleteTempFile] after the upload
/// completes (success or failure) to avoid leaving files on device.
class PhotoCompressor {
  PhotoCompressor._();

  /// Longest side requested from the camera/gallery picker. Big enough for
  /// readable markup, far smaller than a 50–200 MP original.
  static const double captureMaxPx = 2560;

  /// Output above this gets re-compressed by the upload safety net
  /// ([shrinkForUpload]); every plan targets below it.
  static const _targetMaxBytes = 350 * 1024;

  /// Compression plan for [content]. [maxPx] is the caller's size for
  /// ordinary photos (1280 by default); documents get at least 1600 px.
  static CompressionPlan planFor(PhotoContent? content, {int maxPx = 1280}) {
    switch (content?.kind) {
      case PhotoKind.plain:
        return CompressionPlan(
            maxPx: maxPx, quality: 72, minQuality: 55, targetBytes: 140 * 1024);
      case PhotoKind.detailed:
        return CompressionPlan(
            maxPx: maxPx, quality: 82, minQuality: 66, targetBytes: 240 * 1024);
      case PhotoKind.document:
        return CompressionPlan(
            maxPx: maxPx < 1600 ? 1600 : maxPx,
            quality: 82,
            minQuality: 66,
            targetBytes: 330 * 1024);
      case PhotoKind.normal:
      case null:
        return CompressionPlan(
            maxPx: maxPx, quality: 78, minQuality: 60, targetBytes: 180 * 1024);
    }
  }

  /// Measures detail / document-ness of an image (any size; callers pass a
  /// small preview). Returns null when it can't be decoded.
  static PhotoContent? analyze(Uint8List bytes) {
    final decoded = img.decodeImage(bytes);
    if (decoded == null) return null;
    final im = decoded.width > 256 || decoded.height > 256
        ? img.copyResize(decoded,
            width: decoded.width >= decoded.height ? 256 : null,
            height: decoded.height > decoded.width ? 256 : null)
        : decoded;
    final w = im.width, h = im.height;
    if (w < 3 || h < 3) return null;
    final lum = List<double>.filled(w * h, 0);
    var white = 0;
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        final px = im.getPixel(x, y);
        final l = (0.299 * px.r + 0.587 * px.g + 0.114 * px.b) / px.maxChannelValue;
        lum[y * w + x] = l.toDouble();
        if (l > 0.78) white++;
      }
    }
    var sum = 0.0;
    var strong = 0;
    var n = 0;
    for (var y = 1; y < h - 1; y++) {
      for (var x = 1; x < w - 1; x++) {
        final i = y * w + x;
        final gx = (lum[i + 1] - lum[i - 1]).abs();
        final gy = (lum[i + w] - lum[i - w]).abs();
        final g = gx + gy;
        sum += g;
        if (g > 0.35) strong++;
        n++;
      }
    }
    return PhotoContent(
      detail: n == 0 ? 0 : (sum / n * 4).clamp(0.0, 1.0),
      whiteShare: white / (w * h),
      strongEdgeShare: n == 0 ? 0 : strong / n,
    );
  }

  /// Compress [sourcePath] and return the path of the compressed temp file
  /// (the source path itself if compression failed).
  static Future<String> compress(String sourcePath, {int maxPx = 1280}) async {
    PhotoContent? content;
    try {
      final preview = await FlutterImageCompress.compressWithFile(
        sourcePath,
        minWidth: 256,
        minHeight: 256,
        quality: 90,
        format: CompressFormat.jpeg,
      );
      if (preview != null) content = await compute(analyze, preview);
    } catch (_) {
      // Analysis is a nice-to-have; fall back to the "normal" plan.
    }
    final plan = planFor(content, maxPx: maxPx);

    final tempDir = await getTemporaryDirectory();
    final stamp = DateTime.now().microsecondsSinceEpoch;
    String? best;
    int? bestSize;
    var q = plan.quality;
    for (var pass = 0; pass < 4; pass++) {
      final out = p.join(tempDir.path, 'setu_upload_${stamp}_$pass.jpg');
      final file = await FlutterImageCompress.compressAndGetFile(
        sourcePath,
        out,
        minWidth: plan.maxPx,
        minHeight: plan.maxPx,
        quality: q,
        keepExif: false,
        format: CompressFormat.jpeg,
      );
      if (file == null) break;
      final size = await file.length();
      if (bestSize == null || size < bestSize) {
        if (best != null) await deleteTempFile(best);
        best = file.path;
        bestSize = size;
      } else {
        await deleteTempFile(file.path);
      }
      if (size <= plan.targetBytes || q <= plan.minQuality) break;
      // JPEG size falls roughly linearly with quality in this range: step
      // further when far over the target.
      final over = size / plan.targetBytes;
      final step = over > 2 ? 14 : over > 1.4 ? 9 : 5;
      q = (q - step).clamp(plan.minQuality, 95);
    }
    if (kDebugMode && best != null) {
      final src = await File(sourcePath).length();
      debugPrint('[PhotoCompressor] $content · $plan · '
          '${src ~/ 1024} KB → ${bestSize! ~/ 1024} KB');
    }
    return best ?? sourcePath;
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
