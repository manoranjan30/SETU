import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:mockito/mockito.dart';
import 'package:setu_mobile/core/sync/background_download_service.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../../helpers/mocks.mocks.dart';

/// Pause / resume / stop of the offline download, driven by a server call
/// that we hold open. No projects are cached, so every later step is quick.
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late MockSetuApiClient api;
  late MockAppDatabase db;
  late BackgroundDownloadService svc;
  late Completer<List<dynamic>> projects;
  final seen = <DownloadStatus>[];

  setUp(() {
    SharedPreferences.setMockInitialValues({});
    api = MockSetuApiClient();
    db = MockAppDatabase();
    projects = Completer<List<dynamic>>();
    when(api.getMyProjects()).thenAnswer((_) => projects.future);
    when(db.selectOnlyDistinctProjectIds()).thenAnswer((_) async => <int>[]);
    svc = BackgroundDownloadService(apiClient: api, database: db);
    seen.clear();
    svc.progress.listen((p) => seen.add(p.status));
  });

  tearDown(() => svc.dispose());

  Future<void> settle() => Future<void>.delayed(const Duration(milliseconds: 20));

  test('pause holds the run, resume finishes it; state survives in prefs', () async {
    final run = svc.downloadNow();
    await settle();
    expect(svc.isDownloading, isTrue);
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getString(BackgroundDownloadService.prefRunState), 'running');

    await svc.pause();
    expect(svc.lastProgress?.status, DownloadStatus.paused);
    expect(prefs.getString(BackgroundDownloadService.prefRunState), 'paused');

    projects.complete([]); // the request in flight finishes…
    await settle();
    expect(svc.isDownloading, isTrue); // …but the run waits while paused
    verifyNever(db.getCachedQualitySiteObs(any, any));

    await svc.resume();
    await run;
    expect(svc.isDownloading, isFalse);
    expect(svc.lastProgress?.status, DownloadStatus.done);
    expect(prefs.getString(BackgroundDownloadService.prefRunState), isNull);
    expect(await BackgroundDownloadService.lastSummary(), isNotNull);
  });

  test('stop ends the run early and records it as stopped', () async {
    final run = svc.downloadNow();
    await settle();
    await svc.stop();
    projects.complete([]);
    await run;
    expect(svc.isDownloading, isFalse);
    expect(svc.lastProgress?.status, DownloadStatus.stopped);
    final summary = await BackgroundDownloadService.lastSummary();
    expect(summary?.stopped, isTrue);
    // A stopped run does not count as a completed download.
    expect(await BackgroundDownloadService.lastSyncTime(), isNull);
  });

  test('a run interrupted by the app being killed continues on next start', () async {
    SharedPreferences.setMockInitialValues(
        {BackgroundDownloadService.prefRunState: 'running'});
    projects.complete([]);
    await svc.checkAndRunPendingDownload();
    expect(svc.lastProgress?.status, DownloadStatus.done);
    verify(api.getMyProjects()).called(1);
  });

  test('a run paused before the app was closed stays paused (no auto start)', () async {
    SharedPreferences.setMockInitialValues(
        {BackgroundDownloadService.prefRunState: 'paused'});
    await svc.checkAndRunPendingDownload();
    await svc.downloadIfStale();
    expect(svc.lastProgress?.status, DownloadStatus.paused);
    verifyNever(api.getMyProjects());
  });
}
