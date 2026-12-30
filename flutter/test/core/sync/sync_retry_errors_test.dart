import 'dart:io';

import 'package:dio/dio.dart';
import 'package:drift/drift.dart' hide isNull, isNotNull;
import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:setu_mobile/core/api/api_exceptions.dart';
import 'package:setu_mobile/core/database/app_database.dart';
import 'package:setu_mobile/core/network/network_info.dart';
import 'package:setu_mobile/core/sync/sync_service.dart';

import '../../helpers/mocks.mocks.dart';

class _FakeNet extends Fake implements NetworkInfo {}

DioException _http(int code, dynamic data) {
  final req = RequestOptions(path: '/x');
  return DioException(
    requestOptions: req,
    response: Response(requestOptions: req, statusCode: code, data: data),
    type: DioExceptionType.badResponse,
  );
}

void main() {
  group('friendly sync error messages', () {
    test('server validation message (NestJS list) is shown', () {
      final m = SyncService.friendlyError(_http(400, {
        'message': ['quantity must be positive', 'date is required']
      }));
      expect(m, 'Rejected by server: quantity must be positive; date is required');
    });

    test('permission, not found, server error, no connection, timeout', () {
      expect(SyncService.friendlyError(_http(403, {'message': 'Forbidden resource'})),
          "Rejected by server: you don't have permission for this action");
      expect(SyncService.friendlyError(_http(404, null)), contains('not found'));
      expect(SyncService.friendlyError(_http(500, {'message': 'DB down'})),
          'Server error (500): DB down');
      expect(SyncService.friendlyError(_http(502, '<html>bad gateway</html>')),
          'Server error (502)');
      final req = RequestOptions(path: '/x');
      expect(
          SyncService.friendlyError(DioException(
              requestOptions: req, type: DioExceptionType.connectionError)),
          'No connection to the server');
      expect(
          SyncService.friendlyError(DioException(
              requestOptions: req, type: DioExceptionType.receiveTimeout)),
          startsWith('Timed out'));
      expect(SyncService.friendlyError(const SocketException('x')),
          'No connection to the server');
    });

    test('ApiException wrapped in DioException (app error interceptor)', () {
      final req = RequestOptions(path: '/x');
      final e = DioException(
          requestOptions: req,
          error: const ApiException(message: 'Activity is locked', statusCode: 422));
      expect(SyncService.friendlyError(e), 'Rejected by server: Activity is locked');
    });

    test('after 10 tries the real reason is kept', () {
      expect(SyncService.stoppedMessage('Server error (500)'),
          'Auto-sync stopped after 10 tries. Last error: Server error (500). Tap Retry to try again.');
      expect(SyncService.stoppedMessage(null),
          'Auto-sync stopped after 10 tries. Tap Retry to try again.');
      // Already final → not prefixed again (runs every sync cycle).
      final once = SyncService.stoppedMessage('No connection to the server');
      expect(SyncService.stoppedMessage(once), once);
      expect(SyncService.stoppedMessage('Rejected by server: x'), 'Rejected by server: x');
    });

    test('messages saved by older versions are cleaned up', () {
      expect(SyncService.friendlyStoredError('Max retry attempts exceeded'),
          startsWith('Auto-sync stopped after 10 tries'));
      expect(
          SyncService.friendlyStoredError(
              'DioException [bad response]: This exception was thrown because the response has a status code of 503 and RequestOptions.validateStatus was configured'),
          'Server error (503)');
      expect(SyncService.friendlyStoredError('ApiException: Not found (statusCode: 404)'),
          'Not found');
      expect(SyncService.friendlyStoredError('SocketException: Failed host lookup'),
          'No connection to the server');
    });
  });

  group('manual Retry All after automatic retries stopped', () {
    late AppDatabase db;
    late SyncService sync;
    setUp(() {
      driftRuntimeOptions.dontWarnAboutMultipleDatabases = true;
      db = AppDatabase.forTesting(NativeDatabase.memory());
      sync = SyncService(db, MockSetuApiClient(), _FakeNet());
    });
    tearDown(() => db.close());

    test('stopped items get a fresh set of tries', () async {
      await db.into(db.progressEntries).insert(ProgressEntriesCompanion.insert(
            projectId: 1, activityId: 2, epsNodeId: 3, boqItemId: 4,
            quantity: 5, date: '2026-12-30',
            syncStatus: Value(SyncStatus.error.value),
            retryCount: const Value(10),
            syncError: const Value('Auto-sync stopped after 10 tries.'),
          ));
      await db.into(db.syncQueue).insert(SyncQueueCompanion.insert(
            entityType: 'snag_item_close', entityId: 9, operation: 'update',
            payload: '{}', retryCount: const Value(10),
            lastError: const Value('Server error (500)'),
          ));
      expect(await sync.getErrorSyncCount(), 2);
      expect(await sync.latestErrorMessage(), isNotNull);

      expect(await sync.resetStoppedItems(), 2);

      final p = await db.select(db.progressEntries).getSingle();
      expect(p.syncStatus, SyncStatus.pending.value);
      expect(p.retryCount, 0);
      final q = await db.select(db.syncQueue).getSingle();
      expect(q.retryCount, 0);
      expect(await sync.getErrorSyncCount(), 0);
    });
  });
}
