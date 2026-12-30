import 'package:flutter_test/flutter_test.dart';
import 'package:setu_mobile/core/sync/download_policy.dart';

DateTime at(int h, int m) => DateTime(2026, 12, 30, h, m);

void main() {
  test('peak hours: 8:30–11:00 and 14:00–18:00', () {
    expect(DownloadPolicy.isPeak(at(8, 29)), isFalse);
    expect(DownloadPolicy.isPeak(at(8, 30)), isTrue);
    expect(DownloadPolicy.isPeak(at(10, 59)), isTrue);
    expect(DownloadPolicy.isPeak(at(11, 0)), isFalse);
    expect(DownloadPolicy.isPeak(at(15, 0)), isTrue);
    expect(DownloadPolicy.isPeak(at(18, 0)), isFalse);
  });

  test('automatic runs wait for this phone\'s slot after a peak', () {
    final p = DownloadPolicy(deviceSeed: 7);
    expect(p.jitterMinutes, inInclusiveRange(0, 30));
    expect(p.autoAllowed(at(9, 0)), isFalse);
    expect(p.autoAllowed(at(11, 0 + p.jitterMinutes)), isTrue);
    expect(p.nextAutoStart(at(9, 15)), at(11, p.jitterMinutes));
    expect(p.autoAllowed(at(21, 0)), isTrue);
  });

  test('phones get different offsets (spread out)', () {
    final offsets = {for (var s = 0; s < 50; s++) DownloadPolicy(deviceSeed: s).jitterMinutes};
    expect(offsets.length, greaterThan(10));
  });

  test('gentle mode and bulk photos', () {
    expect(DownloadPolicy.gentle(at(12, 0), manual: false), isTrue); // work hours
    expect(DownloadPolicy.gentle(at(12, 0), manual: true), isFalse); // not peak
    expect(DownloadPolicy.gentle(at(9, 0), manual: true), isTrue);
    expect(DownloadPolicy.bulkPhotos(at(21, 0), manual: false), isTrue);
    expect(DownloadPolicy.bulkPhotos(at(12, 0), manual: false), isFalse);
    expect(DownloadPolicy.bulkPhotos(at(12, 0), manual: true), isTrue);
  });

  group('throttle', () {
    test('gentle: 2 at a time with a pause; full: 6', () {
      expect(DownloadThrottle(gentle: true).parallel, 2);
      expect(DownloadThrottle(gentle: true).pause, const Duration(milliseconds: 300));
      expect(DownloadThrottle(gentle: false).parallel, 6);
      expect(DownloadThrottle(gentle: false).pause, Duration.zero);
    });

    test('slow answers back off, healthy ones recover', () {
      final t = DownloadThrottle(gentle: false);
      t.after(const Duration(seconds: 5));
      expect(t.parallel, 1);
      expect(t.pause, const Duration(milliseconds: 500));
      t.after(const Duration(seconds: 5));
      expect(t.pause, const Duration(seconds: 1));
      t.after(const Duration(milliseconds: 200));
      t.after(const Duration(milliseconds: 200));
      expect(t.parallel, 6);
      expect(t.pause, Duration.zero);
    });

    test('429 honours Retry-After (capped at 2 min)', () async {
      final t = DownloadThrottle(gentle: false);
      final waits = <Duration>[];
      var now = DateTime(2026);
      t.now = () => now;
      t.sleep = (d) async => waits.add(d);
      t.after(Duration.zero, status: 429, retryAfter: const Duration(seconds: 20));
      await t.beforeRequest();
      expect(waits.first, const Duration(seconds: 20));
      t.after(Duration.zero, status: 503, retryAfter: const Duration(hours: 1));
      waits.clear();
      await t.beforeRequest();
      expect(waits.first, const Duration(minutes: 2));
      expect(DownloadThrottle.parseRetryAfter(' 15 '), const Duration(seconds: 15));
    });
  });
}
