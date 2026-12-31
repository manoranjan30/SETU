import 'dart:math';

import 'package:flutter_test/flutter_test.dart';
import 'package:image/image.dart' as img;
import 'package:setu_mobile/core/media/photo_compressor.dart';

void main() {
  PhotoContent analyze(img.Image im) =>
      PhotoCompressor.analyze(img.encodeJpg(im, quality: 90))!;

  test('flat wall is plain → smallest target', () {
    final wall = img.Image(width: 256, height: 192);
    img.fill(wall, color: img.ColorRgb8(180, 170, 160));
    final c = analyze(wall);
    expect(c.kind, PhotoKind.plain);
    final plan = PhotoCompressor.planFor(c);
    expect(plan.targetBytes, lessThan(PhotoCompressor.planFor(null).targetBytes));
  });

  test('busy texture is detailed → keeps more quality', () {
    final rnd = Random(1);
    final busy = img.Image(width: 256, height: 192);
    for (var y = 0; y < 192; y++) {
      for (var x = 0; x < 256; x++) {
        final v = rnd.nextInt(256);
        busy.setPixelRgb(x, y, v, (v * 3) % 256, 255 - v);
      }
    }
    final c = analyze(busy);
    expect(c.kind, PhotoKind.detailed);
    final plan = PhotoCompressor.planFor(c);
    expect(plan.quality, greaterThanOrEqualTo(82));
    expect(plan.minQuality, greaterThanOrEqualTo(65));
  });

  test('white page with black text lines is a document → higher resolution', () {
    final page = img.Image(width: 192, height: 256);
    img.fill(page, color: img.ColorRgb8(250, 250, 250));
    for (var y = 20; y < 240; y += 12) {
      for (var x = 16; x < 176; x += 6) {
        img.fillRect(page, x1: x, y1: y, x2: x + 3, y2: y + 5,
            color: img.ColorRgb8(20, 20, 20));
      }
    }
    final c = analyze(page);
    expect(c.looksLikeDocument, isTrue);
    final plan = PhotoCompressor.planFor(c);
    expect(plan.maxPx, greaterThanOrEqualTo(1600));
  });

  test('every plan stays under the upload safety-net size', () {
    for (final k in [null, ...PhotoKind.values]) {
      final c = switch (k) {
        PhotoKind.plain => const PhotoContent(detail: 0.05, whiteShare: 0, strongEdgeShare: 0),
        PhotoKind.normal => const PhotoContent(detail: 0.3, whiteShare: 0, strongEdgeShare: 0),
        PhotoKind.detailed => const PhotoContent(detail: 0.7, whiteShare: 0, strongEdgeShare: 0.1),
        PhotoKind.document => const PhotoContent(detail: 0.4, whiteShare: 0.9, strongEdgeShare: 0.1),
        null => null,
      };
      if (k != null) expect(c!.kind, k);
      expect(PhotoCompressor.planFor(c).targetBytes, lessThan(350 * 1024));
    }
  });
}
