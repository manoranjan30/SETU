import 'package:dio/dio.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mockito/mockito.dart';
import 'package:setu_mobile/core/api/api_exceptions.dart';
import 'package:setu_mobile/core/database/app_database.dart';
import 'package:setu_mobile/core/sync/background_download_service.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../helpers/mocks.mocks.dart';

/// Work packages for offline use: one `execution-ready/by-node` call per
/// project, falling back to one call per floor on older servers (404).
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late MockSetuApiClient api;
  late MockAppDatabase db;
  late BackgroundDownloadService svc;

  CachedEpsNode node(int id, int? parent) => CachedEpsNode(
        id: id,
        projectId: 1,
        parentId: parent,
        name: 'N$id',
        type: 'FLOOR',
        progress: 0,
        rawData: '{}',
        cachedAt: DateTime(2026),
      );

  // Project 1 → tower 10 → floors 11, 12 (the leaves).
  final tree = [node(10, 1), node(11, 10), node(12, 10)];

  Map<String, dynamic> body(String generatedAt) => {
        'projectId': 1,
        'generatedAt': generatedAt,
        'nodes': [
          {
            'epsNodeId': 11,
            'activities': [
              {'id': 42, 'activityName': 'Slab', 'epsNodeId': 11, 'plans': []},
            ],
          },
        ],
      };

  setUp(() {
    SharedPreferences.setMockInitialValues({});
    api = MockSetuApiClient();
    db = MockAppDatabase();
    when(api.getMyProjects()).thenAnswer((_) async => []);
    when(db.selectOnlyDistinctProjectIds()).thenAnswer((_) async => [1]);
    when(db.getEpsNodesForProject(1)).thenAnswer((_) async => tree);
    when(db.replaceActivitiesForNodes(any, any, any)).thenAnswer((_) async {});
    svc = BackgroundDownloadService(apiClient: api, database: db);
  });

  tearDown(() => svc.dispose());

  test('one call per project; floors missing from the answer are cleared',
      () async {
    when(api.getExecutionReadyByNode(1)).thenAnswer((_) async => body('t1'));

    await svc.downloadNow();

    final args = verify(db.replaceActivitiesForNodes(1, captureAny, captureAny))
        .captured;
    expect(args[0], {11, 12}); // both leaves reset (12 had nothing → empty)
    final byNode = args[1] as Map<int, List<Map<String, dynamic>>>;
    expect(byNode.keys, [11]);
    expect(byNode[11]!.single['activityName'], 'Slab');
    verifyNever(api.getExecutionReadyActivities(any, any));
  });

  test('unchanged answer (same generatedAt, e.g. 304) is not rewritten',
      () async {
    when(api.getExecutionReadyByNode(1)).thenAnswer((_) async => body('t1'));
    await svc.downloadNow();
    await svc.downloadNow();
    verify(db.replaceActivitiesForNodes(any, any, any)).called(1);

    when(api.getExecutionReadyByNode(1)).thenAnswer((_) async => body('t2'));
    await svc.downloadNow();
    verify(db.replaceActivitiesForNodes(any, any, any)).called(1);
  });

  test('older server (404) falls back to one call per floor', () async {
    final req = RequestOptions(path: '/by-node');
    when(api.getExecutionReadyByNode(1)).thenThrow(DioException(
      requestOptions: req,
      response: Response(requestOptions: req, statusCode: 404),
      error: const NotFoundException(),
    ));
    when(api.getExecutionReadyActivities(1, any)).thenAnswer((_) async => [
          {'id': 7, 'activityName': 'Plaster'},
        ]);

    await svc.downloadNow();

    verify(api.getExecutionReadyActivities(1, 11)).called(1);
    verify(api.getExecutionReadyActivities(1, 12)).called(1);
    verify(db.replaceActivitiesForNodes(1, {11}, any)).called(1);
    verify(db.replaceActivitiesForNodes(1, {12}, any)).called(1);
  });

  test('network error keeps the cached work packages untouched', () async {
    when(api.getExecutionReadyByNode(1)).thenThrow(DioException(
      requestOptions: RequestOptions(path: '/by-node'),
      type: DioExceptionType.connectionError,
    ));

    await svc.downloadNow();

    verifyNever(db.replaceActivitiesForNodes(any, any, any));
    verifyNever(api.getExecutionReadyActivities(any, any));
  });
}
