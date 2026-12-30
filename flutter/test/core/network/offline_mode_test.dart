import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:setu_mobile/core/network/offline_mode.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Offline mode: requests fail at once as a connection error (so screens
/// use offline data and saves go to the sync queue) — except signing in.
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late Dio dio;
  late int reachedServer;

  setUp(() async {
    SharedPreferences.setMockInitialValues({});
    await OfflineMode.instance.set(false);
    reachedServer = 0;
    dio = Dio(BaseOptions(baseUrl: 'http://example.test'));
    dio.interceptors.addAll([
      OfflineModeInterceptor(),
      InterceptorsWrapper(onRequest: (o, h) {
        reachedServer++;
        h.resolve(Response(requestOptions: o, statusCode: 200, data: 'ok'));
      }),
    ]);
  });

  test('online: requests go through', () async {
    final r = await dio.get('/projects');
    expect(r.data, 'ok');
    expect(reachedServer, 1);
  });

  test('offline: fails instantly as a connection error, server never hit', () async {
    await OfflineMode.instance.set(true);
    final sw = Stopwatch()..start();
    await expectLater(
      dio.get('/projects'),
      throwsA(isA<DioException>()
          .having((e) => e.type, 'type', DioExceptionType.connectionError)),
    );
    expect(sw.elapsedMilliseconds, lessThan(500));
    expect(reachedServer, 0);
  });

  test('offline: sign-in is still allowed', () async {
    await OfflineMode.instance.set(true);
    expect((await dio.post('/auth/login')).data, 'ok');
  });

  test('the switch is remembered across restarts', () async {
    await OfflineMode.instance.set(true);
    OfflineMode.instance.enabled.value = false; // fresh start
    await OfflineMode.instance.load();
    expect(OfflineMode.instance.isOn, isTrue);
    await OfflineMode.instance.set(false);
  });
}
