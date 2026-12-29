import 'dart:async';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:setu_mobile/core/api/api_exceptions.dart';
import 'package:setu_mobile/core/network/network_status.dart';

void main() {
  final status = NetworkStatus.instance;
  late DateTime clock;

  setUp(() {
    status.reset();
    clock = DateTime(2026, 12, 29, 10);
    status.now = () => clock;
  });
  tearDown(() {
    status.reset();
    status.now = DateTime.now;
  });

  group('NetworkStatus', () {
    test('a request waiting > 4 s marks the network slow; answering clears it', () {
      final id = status.begin();
      clock = clock.add(const Duration(seconds: 3));
      status.evaluate();
      expect(status.health.value, NetworkHealth.ok);

      clock = clock.add(const Duration(seconds: 2));
      status.evaluate();
      expect(status.health.value, NetworkHealth.slow);

      status.end(id);
      expect(status.health.value, NetworkHealth.ok);
    });

    test('offline fallback notice shows, then expires', () {
      status.reportOfflineFallback();
      expect(status.health.value, NetworkHealth.showingOffline);
      clock = clock.add(NetworkStatus.offlineNoticeFor + const Duration(seconds: 1));
      status.evaluate();
      expect(status.health.value, NetworkHealth.ok);
    });

    test('a request that never reports back does not keep the warning forever', () {
      status.begin();
      clock = clock.add(const Duration(seconds: 10));
      status.evaluate();
      expect(status.health.value, NetworkHealth.slow);
      clock = clock.add(const Duration(seconds: 100));
      status.evaluate();
      expect(status.health.value, NetworkHealth.ok);
    });
  });

  group('NetworkPatience.race', () {
    const wait = Duration(milliseconds: 30);

    test('fast answer is returned as is', () async {
      final v = await NetworkPatience.race(Future.value(42),
          hasOffline: () async => true, after: wait);
      expect(v, 42);
    });

    test('slow answer + saved copy → network error (screen shows offline data); '
        'late answer still delivered to onLate', () async {
      final server = Completer<int>();
      int? late;
      final f = NetworkPatience.race(server.future,
          hasOffline: () async => true, onLate: (v) => late = v, after: wait);

      await expectLater(
        f,
        throwsA(isA<DioException>()
            .having((e) => e.response, 'response', isNull)
            .having((e) => e.error, 'error', isA<NetworkException>())),
      );
      expect(status.health.value, NetworkHealth.showingOffline);

      server.complete(7);
      await Future<void>.delayed(Duration.zero);
      expect(late, 7);
    });

    test('slow answer + nothing saved → keeps waiting for the server', () async {
      final server = Completer<String>();
      final f = NetworkPatience.race(server.future,
          hasOffline: () async => false, after: wait);
      await Future<void>.delayed(wait * 3);
      server.complete('fresh');
      expect(await f, 'fresh');
      expect(status.health.value, isNot(NetworkHealth.showingOffline));
    });

    test('server errors before the deadline pass through unchanged', () async {
      final f = NetworkPatience.race<int>(Future.error(StateError('boom')),
          hasOffline: () async => true, after: wait);
      await expectLater(f, throwsA(isA<StateError>()));
    });
  });
}
