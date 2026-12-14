import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:setu_mobile/core/sync/sync_service.dart';

DioException _dio(DioExceptionType type, {int? status}) {
  final req = RequestOptions(path: '/x');
  return DioException(
    requestOptions: req,
    type: type,
    response: status == null
        ? null
        : Response(requestOptions: req, statusCode: status),
  );
}

void main() {
  group('SyncService.isConnectivityFailure (weak signal = offline)', () {
    test('timeouts and connection errors keep items queued', () {
      for (final t in [
        DioExceptionType.connectionTimeout,
        DioExceptionType.sendTimeout,
        DioExceptionType.receiveTimeout,
        DioExceptionType.connectionError,
        DioExceptionType.unknown,
      ]) {
        expect(SyncService.isConnectivityFailure(_dio(t)), isTrue,
            reason: t.toString());
      }
    });

    test('expired session and gateway errors keep items queued', () {
      for (final code in [401, 502, 503, 504]) {
        expect(
            SyncService.isConnectivityFailure(
                _dio(DioExceptionType.badResponse, status: code)),
            isTrue,
            reason: '$code');
      }
    });

    test('real server verdicts are not treated as network failures', () {
      for (final code in [400, 403, 404, 409, 422, 500]) {
        expect(
            SyncService.isConnectivityFailure(
                _dio(DioExceptionType.badResponse, status: code)),
            isFalse,
            reason: '$code');
      }
    });

    test('raw socket errors count as network failures', () {
      expect(SyncService.isConnectivityFailure(const SocketException('x')),
          isTrue);
      expect(SyncService.isConnectivityFailure(const FormatException('x')),
          isFalse);
    });
  });
}
