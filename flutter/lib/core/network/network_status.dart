import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:setu_mobile/core/api/api_exceptions.dart';

/// What the app-wide network banner should say.
enum NetworkHealth {
  /// Requests come back normally — no banner.
  ok,

  /// A screen has been waiting longer than [NetworkStatus.slowAfter] for the
  /// server: "Network is slow…".
  slow,

  /// A screen gave up waiting after [NetworkPatience.patience] and is showing
  /// the copy saved on the phone: "Showing offline data…".
  showingOffline,
}

/// Watches how long the screens' server requests take, so the app can warn
/// "network is slow" on weak site signal instead of just spinning.
///
/// Fed by the API client for foreground GETs only — the offline download
/// and uploads are excluded (they are slow by nature and have their own
/// progress UI).
class NetworkStatus {
  NetworkStatus._();
  static final NetworkStatus instance = NetworkStatus._();

  /// A request still unanswered after this long marks the network slow.
  /// (8 s, was 4 s: some screens are simply heavy on the server even on a
  /// good network, and the strip came up on almost every screen.)
  static const slowAfter = Duration(seconds: 8);

  /// The slow strip stays up at most this long per slow spell — the
  /// screen's own spinner keeps showing that it is still loading.
  static const maxSlowShown = Duration(seconds: 20);

  /// After the user closes the strip it stays away this long.
  static const snoozeFor = Duration(minutes: 10);

  /// A request older than this is treated as lost (no request in the app
  /// waits longer: receive timeouts are 15–30 s).
  static const lostAfter = Duration(seconds: 35);

  static final Object _quietKey = Object();

  /// Runs [body] with its requests not counted as "the screen is waiting"
  /// — for background work (sync queue upload, delta pulls) that the user
  /// is not looking at.
  static Future<T> quiet<T>(Future<T> Function() body) =>
      runZoned(body, zoneValues: {_quietKey: true});

  /// True inside [quiet].
  static bool get isQuiet => Zone.current[_quietKey] == true;

  /// A request answered faster than this counts as "network is fine again".
  static const healthyUnder = Duration(milliseconds: 2500);

  /// How long the "showing offline data" notice stays up.
  static const offlineNoticeFor = Duration(seconds: 8);

  final ValueNotifier<NetworkHealth> health = ValueNotifier(NetworkHealth.ok);

  final Map<int, DateTime> _inFlight = {};
  int _nextId = 1;
  Timer? _ticker;
  DateTime? _offlineUntil;
  DateTime? _slowSince;
  DateTime? _snoozedUntil;

  /// User closed the strip: hide slow-network notices for [snoozeFor].
  void dismiss() {
    _snoozedUntil = now().add(snoozeFor);
    _offlineUntil = null;
    evaluate();
  }

  /// Clock, overridable in tests.
  @visibleForTesting
  DateTime Function() now = DateTime.now;

  /// Registers a request; returns the id to pass to [end].
  int begin() {
    final id = _nextId++;
    _inFlight[id] = now();
    _ticker ??= Timer.periodic(const Duration(seconds: 1), (_) => evaluate());
    return id;
  }

  /// [answered] is false for connection failures (being offline is shown by
  /// the screens' own offline indicators, not as "slow").
  void end(int id, {bool answered = true}) {
    final started = _inFlight.remove(id);
    if (started != null && answered && now().difference(started) < healthyUnder) {
      _setSlow(false);
    }
    evaluate();
  }

  /// A screen fell back to the copy saved on the phone because the server
  /// took too long.
  void reportOfflineFallback() {
    _offlineUntil = now().add(offlineNoticeFor);
    _ticker ??= Timer.periodic(const Duration(seconds: 1), (_) => evaluate());
    evaluate();
  }

  bool _slow = false;

  void _setSlow(bool v) => _slow = v;

  @visibleForTesting
  void evaluate() {
    final t = now();
    // Safety net: a request that never reported back (cancelled somewhere
    // without an error) must not keep the warning up forever.
    _inFlight.removeWhere((_, s) => t.difference(s) > lostAfter);
    if (_inFlight.values.any((s) => t.difference(s) >= slowAfter)) _slow = true;
    // Nothing waiting any more → the warning has done its job.
    if (_inFlight.isEmpty) {
      _slow = false;
      _slowSince = null;
    }
    if (_slow) _slowSince ??= t;

    final offline = _offlineUntil != null && t.isBefore(_offlineUntil!);
    if (!offline) _offlineUntil = null;

    final snoozed = _snoozedUntil != null && t.isBefore(_snoozedUntil!);
    if (!snoozed) _snoozedUntil = null;
    final slowShown = _slow &&
        _slowSince != null &&
        t.difference(_slowSince!) < maxSlowShown;

    health.value = snoozed
        ? NetworkHealth.ok
        : offline
            ? NetworkHealth.showingOffline
            : slowShown
                ? NetworkHealth.slow
                : NetworkHealth.ok;

    if (_inFlight.isEmpty && _offlineUntil == null) {
      _ticker?.cancel();
      _ticker = null;
    }
  }

  /// Clear the slow / showing-offline notice — used when the user flips
  /// the Offline-mode switch (requests in flight are no longer "slow").
  void clearNotice() => reset();

  @visibleForTesting
  void reset() {
    _inFlight.clear();
    _offlineUntil = null;
    _slow = false;
    _slowSince = null;
    _snoozedUntil = null;
    _ticker?.cancel();
    _ticker = null;
    health.value = NetworkHealth.ok;
  }
}

/// "Wait for the server, but not forever" for screens that keep an offline
/// copy on the phone.
///
/// The server gets [patience] (10 s) to answer. If it hasn't by then **and**
/// [hasOffline] says a saved copy exists, the returned future fails with a
/// network error, so the screen's existing offline fallback shows the saved
/// copy (and its "offline" badge). The real request keeps running; when it
/// finally answers, [onLate] receives the result (e.g. to refresh the saved
/// copy for next time).
///
/// With no saved copy the screen simply keeps waiting for the server (the
/// normal request timeouts still apply).
class NetworkPatience {
  NetworkPatience._();

  static const patience = Duration(seconds: 10);

  static Future<T> race<T>(
    Future<T> online, {
    required Future<bool> Function() hasOffline,
    void Function(T value)? onLate,
    Duration? after,
  }) {
    final result = Completer<T>();
    online.then((v) {
      if (!result.isCompleted) {
        result.complete(v);
      } else {
        try {
          onLate?.call(v);
        } catch (_) {}
      }
    }, onError: (Object e, StackTrace st) {
      if (!result.isCompleted) result.completeError(e, st);
    });

    Timer(after ?? patience, () async {
      if (result.isCompleted) return;
      var saved = false;
      try {
        saved = await hasOffline();
      } catch (_) {}
      if (saved && !result.isCompleted) {
        NetworkStatus.instance.reportOfflineFallback();
        result.completeError(slowNetworkError());
      }
    });
    return result.future;
  }

  /// Looks exactly like a connection timeout to the screens' error handling
  /// (no response → "network error" → offline fallback).
  static DioException slowNetworkError() => DioException(
        requestOptions: RequestOptions(path: ''),
        type: DioExceptionType.receiveTimeout,
        error: const ApiException.networkError('Network is slow'),
        message: 'Network is slow',
      );
}
