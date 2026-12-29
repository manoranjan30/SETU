import 'package:flutter_test/flutter_test.dart';
import 'package:setu_mobile/core/sync/background_download_service.dart';

void main() {
  group('DownloadMath', () {
    test('percent: data part then photo part, never goes backwards', () {
      final m = DownloadMath(dataShare: 0.3);
      expect(m.percent(dataFraction: 0.5), closeTo(0.15, 1e-9));
      expect(m.percent(dataFraction: 1.0), closeTo(0.3, 1e-9));
      // Photos counted: 0 of 10 → still 30%.
      expect(m.percent(dataFraction: 1, photoPhase: true, photosTotal: 10), closeTo(0.3, 1e-9));
      expect(m.percent(dataFraction: 1, photoPhase: true, photosDone: 5, photosTotal: 10),
          closeTo(0.65, 1e-9));
      // A lower raw value (e.g. recount) never moves the bar back.
      expect(m.percent(dataFraction: 0.2), closeTo(0.65, 1e-9));
      // Nothing to fetch → done.
      expect(m.percent(dataFraction: 1, photoPhase: true), 1.0);
    });

    test('speed over the last seconds', () {
      var now = DateTime(2026, 12, 29, 10);
      final m = DownloadMath(dataShare: 0.3, clock: () => now);
      expect(m.speed(0), 0);
      now = now.add(const Duration(seconds: 2));
      expect(m.speed(2 * 1024 * 1024), closeTo(1024 * 1024, 1));
      // Old samples drop out of the window.
      now = now.add(const Duration(seconds: 10));
      m.speed(2 * 1024 * 1024);
      now = now.add(const Duration(seconds: 1));
      expect(m.speed(2 * 1024 * 1024 + 512 * 1024), closeTo(512 * 1024, 1));
    });

    test('remaining photo bytes use the average so far, else the fallback', () {
      expect(
          DownloadMath.remainingPhotoBytes(
              photosDone: 0, photosTotal: 10, photoBytesSoFar: 0, fallbackAvg: 300),
          3000);
      expect(
          DownloadMath.remainingPhotoBytes(
              photosDone: 4, photosTotal: 10, photoBytesSoFar: 800, fallbackAvg: 300),
          1200);
    });
  });

  group('labels', () {
    test('notification line with size, speed and time left', () {
      const p = DownloadProgress(
        status: DownloadStatus.downloading,
        bytesUsed: 12 * 1024 * 1024,
        totalBytesEstimate: 48 * 1024 * 1024,
        bytesPerSecond: 1.5 * 1024 * 1024,
        eta: Duration(seconds: 25),
      );
      expect(BackgroundDownloadService.notificationLine(p),
          '12.0 MB of ~48.0 MB · 1.5 MB/s · 25 s left');
    });

    test('while checking data the step is shown instead of a total', () {
      const p = DownloadProgress(
          status: DownloadStatus.downloading,
          bytesUsed: 300 * 1024,
          stepLabel: 'Checking quality observations…');
      expect(BackgroundDownloadService.notificationLine(p),
          '300 KB · Checking quality observations…');
    });

    test('summary round-trips', () {
      final s = DownloadSummary(
          finishedAt: DateTime(2026, 12, 29, 9),
          bytes: 1000,
          photos: 3,
          unchanged: 12,
          seconds: 40,
          stopped: true);
      final back = DownloadSummary.fromJson(
          '{"at":${s.finishedAt.millisecondsSinceEpoch},"bytes":1000,"photos":3,'
          '"unchanged":12,"seconds":40,"stopped":true}')!;
      expect([back.bytes, back.photos, back.unchanged, back.seconds, back.stopped],
          [1000, 3, 12, 40, true]);
    });
  });
}
