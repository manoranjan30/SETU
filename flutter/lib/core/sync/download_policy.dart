import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';

/// When and how hard the offline download may use the server, so the
/// phones never pile onto it during working hours.
///
/// - Automatic downloads (background job, Wi-Fi, signal back) never run in
///   [peakWindows]; each phone starts a fixed random 0–30 min after a peak
///   ends ([jitterMinutes]) so they don't all start together.
/// - "Download Now" works any time, but in gentle mode during peak hours.
/// - Gentle mode: 2 requests at a time with a short pause between them.
/// - Bulk photos (everything except open snag points) are left for an
///   automatic run outside working hours.
class DownloadPolicy {
  /// Site peak hours (local time): 8:30–11:00 and 14:00–18:00.
  static const peakWindows = <(int, int)>[
    (8 * 60 + 30, 11 * 60),
    (14 * 60, 18 * 60),
  ];

  /// Working hours (local time): automatic runs are gentle and skip bulk
  /// photos inside this range.
  static const workStart = 8 * 60;
  static const workEnd = 20 * 60;

  /// Signal back after an outage: refresh offline data only when it is
  /// older than this (and only on Wi-Fi).
  static const reconnectStaleAfter = Duration(hours: 6);

  final int jitterMinutes;

  /// [deviceSeed] is stable per phone/user (e.g. the user id), so the
  /// offset is the same every day.
  DownloadPolicy({int deviceSeed = 0})
      : jitterMinutes = math.Random(deviceSeed).nextInt(31);

  static int _minuteOfDay(DateTime t) => t.hour * 60 + t.minute;

  static bool isPeak(DateTime t) {
    final m = _minuteOfDay(t);
    return peakWindows.any((w) => m >= w.$1 && m < w.$2);
  }

  static bool isWorkHours(DateTime t) {
    final m = _minuteOfDay(t);
    return m >= workStart && m < workEnd;
  }

  /// May an automatic download start now? Not in peak hours, nor in the
  /// first [jitterMinutes] after a peak window ends.
  bool autoAllowed(DateTime t) {
    if (isPeak(t)) return false;
    final m = _minuteOfDay(t);
    return !peakWindows.any((w) => m >= w.$2 && m < w.$2 + jitterMinutes);
  }

  /// When an automatic download deferred at [t] may start.
  DateTime nextAutoStart(DateTime t) {
    var c = DateTime(t.year, t.month, t.day, t.hour, t.minute);
    for (var i = 0; i < 24 * 60; i++) {
      if (autoAllowed(c)) return c;
      c = c.add(const Duration(minutes: 1));
    }
    return t;
  }

  /// Gentle mode for a run: automatic runs during working hours, manual
  /// runs during peak hours.
  static bool gentle(DateTime t, {required bool manual}) =>
      manual ? isPeak(t) : isWorkHours(t);

  /// Bulk photos (anything but open snag points of the current round) are
  /// fetched only by automatic runs outside working hours, and by manual
  /// runs outside peak hours.
  static bool bulkPhotos(DateTime t, {required bool manual}) =>
      manual ? !isPeak(t) : !isWorkHours(t);
}

/// Backs off when the server is struggling: slow answers (> [slowAfter])
/// or 429/503 double the pause between requests (up to [maxPause]) and
/// drop to one request at a time; a `Retry-After` is respected. Healthy
/// answers ease it back step by step.
class DownloadThrottle {
  DownloadThrottle({required bool gentle})
      : _basePause = gentle ? const Duration(milliseconds: 300) : Duration.zero,
        _baseParallel = gentle ? 2 : 6 {
    _pause = _basePause;
  }

  static const slowAfter = Duration(seconds: 3);
  static const maxPause = Duration(seconds: 8);
  static const maxRetryAfter = Duration(minutes: 2);

  final Duration _basePause;
  final int _baseParallel;
  late Duration _pause;
  int _level = 0; // 0 = normal; each struggle signal +1
  DateTime? _holdUntil;

  /// Clock / sleep, overridable in tests.
  @visibleForTesting
  DateTime Function() now = DateTime.now;
  @visibleForTesting
  Future<void> Function(Duration) sleep = Future.delayed;

  /// How many requests may run at once right now.
  int get parallel => _level == 0 ? _baseParallel : 1;

  /// Photo downloads: a little lower than data (they are heavier).
  int get photoParallel => math.min(parallel, _baseParallel >= 6 ? 3 : 2);

  Duration get pause => _pause;
  bool get backingOff => _level > 0;

  /// Wait before sending the next request.
  Future<void> beforeRequest() async {
    final hold = _holdUntil;
    if (hold != null) {
      final wait = hold.difference(now());
      if (wait > Duration.zero) await sleep(wait);
      _holdUntil = null;
    }
    if (_pause > Duration.zero) await sleep(_pause);
  }

  /// Report how a request went.
  void after(Duration took, {int? status, Duration? retryAfter}) {
    final overloaded = status == 429 || status == 503;
    if (overloaded || took > slowAfter) {
      _level++;
      final next = _pause == Duration.zero
          ? const Duration(milliseconds: 500)
          : _pause * 2;
      _pause = next > maxPause ? maxPause : next;
      if (overloaded) {
        final hold = retryAfter ?? const Duration(seconds: 30);
        _holdUntil =
            now().add(hold > maxRetryAfter ? maxRetryAfter : hold);
      }
    } else if (_level > 0) {
      _level--;
      if (_level == 0) {
        _pause = _basePause;
      } else {
        final half = _pause ~/ 2;
        _pause = half < _basePause ? _basePause : half;
      }
    }
  }

  /// Parse a `Retry-After` header (seconds form).
  static Duration? parseRetryAfter(String? v) {
    final s = int.tryParse(v?.trim() ?? '');
    return s == null ? null : Duration(seconds: s);
  }
}
