import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:mockito/mockito.dart';
import 'package:setu_mobile/core/database/app_database.dart';
import 'package:setu_mobile/features/quality/data/models/snag_desnag_models.dart';
import 'package:setu_mobile/features/quality/presentation/bloc/snag_desnag_bloc.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../helpers/mocks.mocks.dart';

/// Regression: points raised offline vanished when the unit was refreshed
/// or re-opened, because they only lived in the bloc's memory.
void main() {
  late MockSetuApiClient api;
  late MockSyncService sync;

  final serverList = {
    'id': 7,
    'qualityUnitId': 3,
    'unitLabel': 'A-101',
    'currentRound': 1,
    'rounds': [
      {
        'id': 70,
        'roundNumber': 1,
        'items': [
          {'id': 501, 'snagRoundId': 70, 'defectTitle': 'Server point', 'status': 'open'},
        ],
      },
    ],
  };

  SyncQueueData row(int id, String type, Map<String, dynamic> payload) => SyncQueueData(
        id: id,
        entityType: type,
        entityId: 7,
        operation: 'update',
        payload: jsonEncode(payload),
        priority: 2,
        retryCount: 0,
        createdAt: DateTime(2026, 12, 14, 10),
      );

  setUp(() {
    SharedPreferences.setMockInitialValues({});
    api = MockSetuApiClient();
    sync = MockSyncService();
    when(api.getSnagListDetail(any, any)).thenAnswer((_) async => serverList);
  });

  Future<SnagList> openUnit() async {
    final bloc = SnagDesnagBloc(apiClient: api, syncService: sync);
    bloc.add(const OpenSnagUnit(1, 3, snagListId: 7));
    final state = await bloc.stream.firstWhere((s) => s is SnagUnitDetailLoaded)
        as SnagUnitDetailLoaded;
    await bloc.close();
    return state.list;
  }

  test('queued offline raise is shown after re-opening the unit', () async {
    when(sync.pendingQueueItems(prefix: 'snag_')).thenAnswer((_) async => [
          row(12, 'snag_item_raise', {
            'projectId': 1,
            'listId': 7,
            'roundNumber': 1,
            'defectTitle': 'Offline crack',
            'priority': 'high',
            'beforePhotoUrls': ['/data/user/0/x/photo.jpg'],
          }),
        ]);

    final list = await openUnit();
    final items = list.activeRound!.items;
    expect(items.map((i) => i.defectTitle), ['Server point', 'Offline crack']);
    final pending = items.last;
    expect(pending.id, -12, reason: 'stable id from the queue row');
    expect(pending.isPendingSync, isTrue);
    expect(pending.photos, isEmpty, reason: 'phone-local paths are not rendered as server URLs');
  });

  test('queued offline close is applied to the server item', () async {
    when(sync.pendingQueueItems(prefix: 'snag_')).thenAnswer((_) async => [
          row(13, 'snag_item_close', {'projectId': 1, 'itemId': 501, 'remarks': 'ok'}),
        ]);

    final list = await openUnit();
    final item = list.activeRound!.items.single;
    expect(item.status, SnagItemStatus.closed);
    expect(item.isPendingSync, isTrue);
  });

  test('raise for another unit is not shown here', () async {
    when(sync.pendingQueueItems(prefix: 'snag_')).thenAnswer((_) async => [
          row(14, 'snag_item_raise', {'listId': 99, 'roundNumber': 1, 'defectTitle': 'Other unit'}),
        ]);

    final list = await openUnit();
    expect(list.activeRound!.items.map((i) => i.defectTitle), ['Server point']);
  });
}
