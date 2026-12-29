import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:setu_mobile/core/network/network_status.dart';
import 'package:setu_mobile/core/network/offline_download_http.dart';

/// Answers like Express: 200 + ETag, or 304 when If-None-Match matches.
class _FakeServer implements HttpClientAdapter {
  String body = jsonEncode([
    {'id': 1, 'name': 'Tower A'}
  ]);
  String get etag => 'W/"${body.hashCode}"';
  final List<RequestOptions> seen = [];

  @override
  Future<ResponseBody> fetch(RequestOptions options,
      Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    seen.add(options);
    if (options.headers['If-None-Match'] == etag) {
      return ResponseBody.fromString('', 304, headers: {
        'etag': [etag],
      });
    }
    return ResponseBody.fromString(body, 200, headers: {
      Headers.contentTypeHeader: [Headers.jsonContentType],
      'etag': [etag],
      Headers.contentLengthHeader: ['${utf8.encode(body).length}'],
    });
  }

  @override
  void close({bool force = false}) {}
}

void main() {
  late Directory tmp;
  late _FakeServer server;
  late Dio dio;

  setUp(() async {
    tmp = await Directory.systemTemp.createTemp('setu_cond_get_');
    ConditionalGetStore.baseDirProvider = () async => tmp;
    await ConditionalGetStore.instance.clear();
    DownloadMeter.reset();
    NetworkStatus.instance.reset();
    server = _FakeServer();
    dio = Dio(BaseOptions(baseUrl: 'http://setu.test/api'))
      ..httpClientAdapter = server
      ..interceptors.addAll([
        ConditionalGetInterceptor(bypassMemoryCache: const {}),
        NetworkWatchInterceptor(),
      ]);
  });

  tearDown(() async {
    await ConditionalGetStore.instance.clear();
    try {
      await tmp.delete(recursive: true);
    } catch (_) {}
  });

  test('download run: first GET saves the answer, second gets 304 and reuses it',
      () async {
    final first = await OfflineDownloadZone.run(() => dio.get('/eps'));
    expect(first.data, isA<List<dynamic>>());
    expect((first.data as List).first['name'], 'Tower A');
    expect(server.seen.last.headers['If-None-Match'], isNull);
    expect(DownloadMeter.changed, 1);

    final second = await OfflineDownloadZone.run(() => dio.get('/eps'));
    expect(server.seen.last.headers['If-None-Match'], server.etag);
    expect(second.statusCode, 200);
    expect(second.data, first.data);
    expect(DownloadMeter.unchanged, 1);
  });

  test('changed data on the server is downloaded again', () async {
    await OfflineDownloadZone.run(() => dio.get('/eps'));
    server.body = jsonEncode([
      {'id': 1, 'name': 'Tower A (renamed)'}
    ]);
    final r = await OfflineDownloadZone.run(() => dio.get('/eps'));
    expect((r.data as List).first['name'], 'Tower A (renamed)');
    expect(DownloadMeter.changed, 2);
  });

  test('normal screens are not affected (no If-None-Match, normal JSON)', () async {
    await OfflineDownloadZone.run(() => dio.get('/eps'));
    final r = await dio.get('/eps');
    expect(server.seen.last.headers['If-None-Match'], isNull);
    expect(r.data, isA<List<dynamic>>());
  });

  test('download requests never trigger the "network is slow" banner', () async {
    // A screen request is tracked (begin/end), a download one is not.
    await OfflineDownloadZone.run(() => dio.get('/eps'));
    expect(NetworkStatus.instance.health.value, NetworkHealth.ok);
  });
}
