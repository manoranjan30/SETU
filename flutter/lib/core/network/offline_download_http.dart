import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter/widgets.dart' show WidgetsBinding, AppLifecycleState;
import 'package:flutter/foundation.dart';
import 'package:path_provider/path_provider.dart';
import 'package:setu_mobile/core/network/network_status.dart';
import 'package:setu_mobile/core/sync/download_policy.dart';

/// Marks code running as part of the offline download, so the API client
/// can treat those requests differently (conditional GETs, no "slow
/// network" banner) without changing every API method's signature.
class OfflineDownloadZone {
  OfflineDownloadZone._();
  static const _key = #setuOfflineDownload;
  static const _throttleKey = #setuOfflineDownloadThrottle;

  static bool get active => Zone.current[_key] == true;

  /// Pacing / back-off for this run's requests (see [DownloadThrottle]).
  static DownloadThrottle? get throttle =>
      Zone.current[_throttleKey] as DownloadThrottle?;

  static Future<R> run<R>(Future<R> Function() body,
          {DownloadThrottle? throttle}) =>
      runZoned(body, zoneValues: {_key: true, _throttleKey: throttle});
}

/// Offline-download requests only: tags them for the server
/// (`X-Setu-Offline-Download: 1`, so it can tell them apart / deprioritise
/// them), paces them and backs off when the server is slow or overloaded
/// (429/503, `Retry-After`) — see [DownloadThrottle].
class DownloadThrottleInterceptor extends Interceptor {
  static const header = 'X-Setu-Offline-Download';
  static const _t = 'setuThrottle';
  static const _start = 'setuThrottleStart';

  @override
  Future<void> onRequest(
      RequestOptions options, RequestInterceptorHandler handler) async {
    if (!OfflineDownloadZone.active) return handler.next(options);
    options.headers[header] = '1';
    final t = OfflineDownloadZone.throttle;
    if (t != null) {
      await t.beforeRequest();
      options.extra[_t] = t;
      options.extra[_start] = DateTime.now();
    }
    handler.next(options);
  }

  void _report(RequestOptions o, int? status, Headers? headers) {
    final t = o.extra.remove(_t);
    final start = o.extra.remove(_start);
    if (t is! DownloadThrottle || start is! DateTime) return;
    t.after(DateTime.now().difference(start),
        status: status,
        retryAfter:
            DownloadThrottle.parseRetryAfter(headers?.value('retry-after')));
  }

  @override
  void onResponse(Response response, ResponseInterceptorHandler handler) {
    _report(response.requestOptions, response.statusCode, response.headers);
    handler.next(response);
  }

  @override
  void onError(DioException err, ErrorInterceptorHandler handler) {
    _report(err.requestOptions, err.response?.statusCode, err.response?.headers);
    handler.next(err);
  }
}

/// Bytes received by the offline download (data + photos), read by the
/// download service for "MB downloaded" and speed.
class DownloadMeter {
  DownloadMeter._();
  static int bytes = 0;

  /// Server answered "not changed" (HTTP 304) — the saved copy was reused.
  static int unchanged = 0;

  /// Requests that downloaded a fresh copy.
  static int changed = 0;

  static void reset() {
    bytes = 0;
    unchanged = 0;
    changed = 0;
  }
}

/// Last server answer (+ its ETag) for each URL the offline download
/// fetched. Next run sends `If-None-Match`; when nothing changed the server
/// replies 304 with no body and the saved answer is reused — so unchanged
/// data is not downloaded again.
class ConditionalGetStore {
  ConditionalGetStore._();
  static final ConditionalGetStore instance = ConditionalGetStore._();

  /// Overridable in tests.
  static Future<Directory> Function() baseDirProvider =
      getApplicationSupportDirectory;

  /// Bigger answers are not kept (they would only double storage).
  static const maxBodyBytes = 8 * 1024 * 1024;

  Directory? _dir;

  Future<Directory> _root() async {
    final d = _dir;
    if (d != null) return d;
    final base = await baseDirProvider();
    final dir = Directory('${base.path}${Platform.pathSeparator}offline_http');
    if (!await dir.exists()) await dir.create(recursive: true);
    return _dir = dir;
  }

  /// 64-bit FNV-1a (two 32-bit halves with different seeds); the full URL
  /// is stored too and checked on read, so a collision can never mix data.
  static String keyFor(String url) {
    int fnv(int seed) {
      var h = seed;
      for (final b in utf8.encode(url)) {
        h ^= b;
        h = (h * 0x01000193) & 0xffffffff;
      }
      return h;
    }

    return fnv(0x811c9dc5).toRadixString(16).padLeft(8, '0') +
        fnv(0x01000193).toRadixString(16).padLeft(8, '0');
  }

  Future<File> _meta(String key) async =>
      File('${(await _root()).path}${Platform.pathSeparator}$key.meta');
  Future<File> _body(String key) async =>
      File('${(await _root()).path}${Platform.pathSeparator}$key.body');

  /// ETag saved for [url], if its body is also still there.
  Future<String?> etagFor(String url) async {
    try {
      final key = keyFor(url);
      final meta = await _meta(key);
      if (!await meta.exists() || !await (await _body(key)).exists()) return null;
      final m = jsonDecode(await meta.readAsString()) as Map<String, dynamic>;
      if (m['url'] != url) return null;
      return m['etag'] as String?;
    } catch (_) {
      return null;
    }
  }

  Future<String?> bodyFor(String url) async {
    try {
      final f = await _body(keyFor(url));
      return await f.exists() ? await f.readAsString() : null;
    } catch (_) {
      return null;
    }
  }

  Future<void> save(String url, String etag, String body) async {
    if (body.length > maxBodyBytes) return;
    try {
      final key = keyFor(url);
      final b = await _body(key);
      final tmp = File('${b.path}.tmp');
      await tmp.writeAsString(body, flush: true);
      await tmp.rename(b.path);
      await (await _meta(key))
          .writeAsString(jsonEncode({'url': url, 'etag': etag}), flush: true);
    } catch (_) {}
  }

  Future<void> forget(String url) async {
    try {
      final key = keyFor(url);
      for (final f in [await _meta(key), await _body(key)]) {
        if (await f.exists()) await f.delete();
      }
    } catch (_) {}
  }

  Future<void> clear() async {
    try {
      final dir = await _root();
      if (await dir.exists()) await dir.delete(recursive: true);
    } catch (_) {}
    _dir = null;
  }
}

/// Conditional GETs for the offline download (see [ConditionalGetStore]).
///
/// Must run BEFORE the in-memory cache interceptor: it switches that cache
/// off for download requests ([bypassMemoryCache]) and reads the raw body
/// (to save it) before decoding the JSON itself.
class ConditionalGetInterceptor extends Interceptor {
  ConditionalGetInterceptor({
    required this.bypassMemoryCache,
    ConditionalGetStore? store,
  }) : _store = store ?? ConditionalGetStore.instance;

  /// Extra entries that make the in-memory cache skip a request.
  final Map<String, dynamic> bypassMemoryCache;
  final ConditionalGetStore _store;

  static const _flag = 'setuDownloadGet';
  static const _sentEtag = 'setuDownloadEtag';

  @override
  Future<void> onRequest(
      RequestOptions options, RequestInterceptorHandler handler) async {
    final retry = options.extra[_flag] == true;
    if (options.method.toUpperCase() != 'GET' ||
        !(OfflineDownloadZone.active || retry)) {
      return handler.next(options);
    }
    options.extra[_flag] = true;
    options.extra.addAll(bypassMemoryCache);
    final etag = await _store.etagFor(options.uri.toString());
    if (etag != null) {
      options.headers['If-None-Match'] = etag;
      options.extra[_sentEtag] = etag;
    }
    options.responseType = ResponseType.plain;
    options.validateStatus =
        (s) => s != null && ((s >= 200 && s < 300) || s == 304);
    handler.next(options);
  }

  @override
  Future<void> onResponse(
      Response response, ResponseInterceptorHandler handler) async {
    final options = response.requestOptions;
    if (options.extra[_flag] != true || response.data is! String?) {
      return handler.next(response);
    }
    final url = options.uri.toString();
    if (response.statusCode == 304) {
      final saved = await _store.bodyFor(url);
      if (saved == null) {
        // Saved copy vanished — forget the ETag so the next run downloads.
        await _store.forget(url);
        return handler.reject(DioException(
          requestOptions: options,
          response: response,
          type: DioExceptionType.badResponse,
          message: 'Saved copy missing',
        ));
      }
      DownloadMeter.bytes += 300; // headers only
      DownloadMeter.unchanged++;
      response
        ..statusCode = 200
        ..data = await decodeJson(saved);
      return handler.next(response);
    }

    final raw = (response.data as String?) ?? '';
    final length =
        int.tryParse(response.headers.value(Headers.contentLengthHeader) ?? '') ??
            raw.length;
    DownloadMeter.bytes += length + 300;
    DownloadMeter.changed++;
    final etag = response.headers.value('etag');
    if (etag != null && etag.isNotEmpty) await _store.save(url, etag, raw);
    response.data = await decodeJson(raw);
    handler.next(response);
  }

  @override
  Future<void> onError(DioException err, ErrorInterceptorHandler handler) async {
    // Error bodies arrive as text for download requests; decode them so the
    // error interceptor can read the server's message as usual.
    final res = err.response;
    if (err.requestOptions.extra[_flag] == true && res?.data is String) {
      try {
        res!.data = jsonDecode(res.data as String);
      } catch (_) {}
    }
    handler.next(err);
  }

  /// Same decoding Dio does for JSON (large bodies off the UI thread).
  static Future<dynamic> decodeJson(String raw) async {
    if (raw.trim().isEmpty) return null;
    try {
      return raw.length > 50 * 1024 ? await compute(jsonDecode, raw) : jsonDecode(raw);
    } catch (_) {
      return raw; // not JSON — hand the text through unchanged
    }
  }
}

/// Feeds [NetworkStatus] with how long the screens' GETs take. Placed after
/// the in-memory cache so instant cache hits are never counted.
class NetworkWatchInterceptor extends Interceptor {
  static const _id = 'setuNetWatchId';

  static bool _appInForeground() {
    try {
      final st = WidgetsBinding.instance.lifecycleState;
      return st == null || st == AppLifecycleState.resumed;
    } catch (_) {
      return true; // no binding (tests)
    }
  }

  @override
  void onRequest(RequestOptions options, RequestInterceptorHandler handler) {
    if (options.method.toUpperCase() == 'GET' &&
        // File downloads (documents) are long by nature — not "slow network".
        options.responseType != ResponseType.stream &&
        options.responseType != ResponseType.bytes &&
        !OfflineDownloadZone.active &&
        // Background sync — nobody is waiting on screen for it.
        !NetworkStatus.isQuiet &&
        _appInForeground() &&
        options.extra[ConditionalGetInterceptor._flag] != true) {
      options.extra[_id] = NetworkStatus.instance.begin();
    }
    handler.next(options);
  }

  @override
  void onResponse(Response response, ResponseInterceptorHandler handler) {
    final id = response.requestOptions.extra.remove(_id);
    if (id is int) NetworkStatus.instance.end(id);
    handler.next(response);
  }

  @override
  void onError(DioException err, ErrorInterceptorHandler handler) {
    final id = err.requestOptions.extra.remove(_id);
    if (id is int) {
      NetworkStatus.instance.end(id, answered: err.response != null);
    }
    handler.next(err);
  }
}
