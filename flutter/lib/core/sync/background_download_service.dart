import 'dart:async';
import 'dart:convert';
import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:logger/logger.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:workmanager/workmanager.dart';
import 'package:setu_mobile/core/api/api_endpoints.dart';
import 'package:setu_mobile/core/api/setu_api_client.dart';
import 'package:setu_mobile/core/database/app_database.dart';
import 'package:setu_mobile/core/media/photo_cache_manager.dart';
import 'package:setu_mobile/core/diagnostics/crash_reporter.dart';
import 'package:setu_mobile/core/storage/offline_blob_store.dart';
import 'package:setu_mobile/core/sync/offline_window.dart';
import 'package:setu_mobile/core/sync/snag_offline_cache.dart';

// ---------------------------------------------------------------------------
// WorkManager top-level callback — runs in a separate isolate.
// Must be a top-level function annotated with @pragma('vm:entry-point').
// ---------------------------------------------------------------------------

/// Entry point registered with WorkManager for background task execution.
///
/// This function runs in a **separate Dart isolate** spawned by the Android
/// WorkManager framework. Because it is a different isolate, it cannot access
/// any singleton objects or DI containers from the main isolate. The only
/// shared state available is [SharedPreferences] (which is persisted to disk).
///
/// Rather than attempting to recreate the full DI graph in this isolate, the
/// strategy is to write a flag (`bg_pending_download`) that the main isolate
/// reads on next resume via [BackgroundDownloadService.checkAndRunPendingDownload].
/// This keeps the background isolate thin and avoids complex isolate-to-isolate
/// communication.
///
/// `@pragma('vm:entry-point')` prevents the Dart tree-shaker from removing
/// this function, which would silently break WorkManager's ability to call it.
@pragma('vm:entry-point')
void callbackDispatcher() {
  Workmanager().executeTask((taskName, inputData) async {
    if (taskName == BackgroundDownloadService.bgTaskName) {
      final prefs = await SharedPreferences.getInstance();

      // Skip if already synced within the last 4 hours (guard against over-firing).
      // WorkManager's minimum period is 15 minutes on Android, so the platform
      // may fire more frequently than our 6-hour target. The time check here
      // provides a second layer of throttling that persists across app restarts.
      final lastSync = prefs.getInt(BackgroundDownloadService.prefLastSyncMs) ?? 0;
      final now = DateTime.now().millisecondsSinceEpoch;
      if (now - lastSync < 4 * 3600 * 1000) return true; // 4 h guard in isolate

      // Signal the app to download next time it resumes (avoids complex isolate DI).
      // The flag is read and cleared by [checkAndRunPendingDownload] when the
      // main isolate resumes, ensuring the download runs with full DI context.
      await prefs.setBool(BackgroundDownloadService.prefPendingBgDownload, true);
    }
    return true; // Always return true — WorkManager treats false as "retry"
  });
}

// ---------------------------------------------------------------------------
// Download progress model
// ---------------------------------------------------------------------------

/// Represents the lifecycle state of a background download operation.
enum DownloadStatus { idle, starting, downloading, done, capReached, error }

/// Immutable progress snapshot emitted by [BackgroundDownloadService.progress].
///
/// The UI listens to the [BackgroundDownloadService.progress] stream and
/// renders a status row based on this object.
class DownloadProgress {
  final DownloadStatus status;

  /// Human-readable label for the current download step (e.g. "Projects…").
  final String? stepLabel;

  /// Cumulative bytes downloaded in this session.
  final int bytesUsed;

  final String? errorMessage;

  const DownloadProgress({
    required this.status,
    this.stepLabel,
    this.bytesUsed = 0,
    this.errorMessage,
  });

  /// True when the download has finished (either successfully or due to cap).
  bool get isDone =>
      status == DownloadStatus.done || status == DownloadStatus.capReached;
}

// ---------------------------------------------------------------------------
// BackgroundDownloadService
// ---------------------------------------------------------------------------

/// Manages offline data pre-download — both WiFi-triggered and manual.
///
/// Responsibility: keep the local SQLite cache fresh so the app works fully
/// offline for field engineers. Data is downloaded in priority order:
///   1. Projects list (~2 MB) — needed for any feature.
///   2. Quality activity lists for all known projects.
///   3. Quality activities (checklist items) within each activity list.
///   4. Quality site observations for all known projects.
///   5. EHS site observations for all known projects.
///
/// Storage cap: 500 MB total. The cap is evaluated against the byte count
/// from the **previous** completed run (stored in SharedPreferences) to
/// avoid re-accumulating on every fresh download.
///
/// The service supports three trigger mechanisms:
/// - **Periodic background task** (WorkManager, every 6 h, WiFi only).
/// - **WiFi event listener** (`startWifiListener`) — triggers when the device
///   connects to WiFi and the last download was > 6 hours ago.
/// - **Manual** (`downloadNow`) — called from the Settings screen.
class BackgroundDownloadService {
  /// WorkManager task identifier — must be unique within the app.
  static const bgTaskName = 'setuBgDownload';

  /// SharedPreferences key: epoch ms of the last completed download.
  static const prefLastSyncMs = 'bg_last_sync_ms';

  /// SharedPreferences key: cumulative bytes downloaded in the last run.
  static const prefTotalBytes = 'bg_total_bytes';

  /// SharedPreferences key: user preference for auto-download on WiFi.
  static const prefAutoDownload = 'bg_auto_download';

  /// SharedPreferences key: flag set by the WorkManager isolate to request a
  /// download on next main-isolate resume.
  static const prefPendingBgDownload = 'bg_pending_download';

  /// SharedPreferences key for tower progress data for a given project.
  /// Used by both [BackgroundDownloadService] and [TowerProgressRepository]
  /// so the same key is read/written consistently.
  static String towerProgressKey(int projectId) => 'tower_progress_$projectId';

  /// SharedPreferences key for building line coordinate data for a given project.
  static String buildingCoordsKey(int projectId) =>
      'building_coords_$projectId';

  /// SharedPreferences key for cached EHS incidents for a given project.
  /// Read by [EhsIncidentBloc] when the device is offline.
  static String ehsIncidentsKey(int projectId) => 'ehs_incidents_$projectId';

  /// SharedPreferences key for cached quality inspections for a given project.
  /// Read by [QualityApprovalBloc] when the device is offline.
  static String qualityInspectionsKey(int projectId) =>
      'quality_inspections_$projectId';

  /// SharedPreferences key for a cached inspection detail (stages, observations, workflow).
  /// Read by [QualityApprovalBloc._onLoadInspectionDetail] when the device is offline.
  static String inspectionDetailKey(int inspectionId) =>
      'inspection_detail_$inspectionId';

  /// Hard cap on total cached data. Chosen to fit comfortably on low-end
  /// Android devices common on Indian construction sites (typically 8–16 GB
  /// internal storage), without monopolising storage for a single app.
  static const maxStorageBytes = 500 * 1024 * 1024; // 500 MB

  final SetuApiClient _apiClient;
  final AppDatabase _database;
  final Logger _log = Logger();
  final OfflineBlobStore _blobs = OfflineBlobStore.instance;
  String? _lastCrumb;

  bool _isDownloading = false;

  /// True while a download is in progress — prevents concurrent runs.
  bool get isDownloading => _isDownloading;

  /// Broadcast stream of [DownloadProgress] events.
  ///
  /// Broadcast (not single-subscription) so multiple UI widgets can listen
  /// simultaneously (e.g. a status bar widget and a settings page detail).
  final _progressCtrl = StreamController<DownloadProgress>.broadcast();
  Stream<DownloadProgress> get progress => _progressCtrl.stream;

  // Use dynamic to be compatible with both connectivity_plus v4 (single result)
  // and v5+ (list of results). The connectivity_plus API changed its emission
  // type between major versions; [_isWifi] normalises both shapes.
  StreamSubscription<dynamic>? _connectivitySub;

  BackgroundDownloadService({
    required SetuApiClient apiClient,
    required AppDatabase database,
  })  : _apiClient = apiClient,
        _database = database;

  // ---- WorkManager setup --------------------------------------------------

  /// Initialise the WorkManager framework with our [callbackDispatcher].
  ///
  /// Must be called once at app startup (before registering tasks).
  static Future<void> initWorkManager() async {
    await Workmanager().initialize(callbackDispatcher);
  }

  /// Register periodic background task (WiFi only, battery not low, every 6h).
  ///
  /// [ExistingPeriodicWorkPolicy.keep] means that if a task with this unique
  /// name already exists in the WorkManager queue, the registration is ignored.
  /// This prevents a new 6-hour window from starting every time the app launches.
  static Future<void> schedulePeriodicTask() async {
    await Workmanager().registerPeriodicTask(
      bgTaskName,
      bgTaskName,
      frequency: const Duration(hours: 6),
      constraints: Constraints(
        // `unmetered` = WiFi or ethernet — prevents downloads over mobile data
        // which would consume the user's data allowance without consent.
        networkType: NetworkType.unmetered,
        requiresBatteryNotLow: true, // Avoid draining battery on site
      ),
      existingWorkPolicy: ExistingPeriodicWorkPolicy.keep,
    );
  }

  /// Cancel the periodic background task.
  ///
  /// Called when the user disables auto-download in settings.
  static Future<void> cancelPeriodicTask() async {
    await Workmanager().cancelByUniqueName(bgTaskName);
  }

  // ---- Auto-WiFi listener -------------------------------------------------

  /// Start watching for WiFi connections. Auto-downloads when detected.
  ///
  /// The WiFi listener is a foreground complement to the WorkManager background
  /// task: it triggers immediately when the user walks into a WiFi zone, rather
  /// than waiting up to 6 hours for the next WorkManager window.
  ///
  /// Cancels any existing subscription before re-subscribing so this can be
  /// called multiple times (e.g. after a settings toggle) without leaking
  /// stream subscriptions.
  void startWifiListener() {
    _connectivitySub?.cancel();
    _connectivitySub =
        Connectivity().onConnectivityChanged.listen((dynamic result) async {
      final bool onWifi = _isWifi(result);
      // Bail out early if not on WiFi or a download is already in progress.
      if (!onWifi || _isDownloading) return;

      final prefs = await SharedPreferences.getInstance();
      final autoEnabled = prefs.getBool(prefAutoDownload) ?? true;
      if (!autoEnabled) return; // Respect the user's setting

      // Enforce the 6-hour minimum gap between downloads to avoid re-downloading
      // the same data every time the user briefly disconnects and reconnects.
      final lastSync = prefs.getInt(prefLastSyncMs) ?? 0;
      final now = DateTime.now().millisecondsSinceEpoch;
      if (now - lastSync < 6 * 3600 * 1000) return; // 6h minimum gap

      _log.i('BackgroundDownload: WiFi detected, starting auto-download');
      await _performDownload(prefs);
    });
  }

  /// Stop the WiFi connectivity listener and cancel the subscription.
  void stopWifiListener() {
    _connectivitySub?.cancel();
    _connectivitySub = null;
  }

  /// Normalise the connectivity_plus result to a simple WiFi boolean.
  ///
  /// connectivity_plus v4 emits a single [ConnectivityResult]; v5+ emits a
  /// [List<ConnectivityResult>]. This helper handles both without requiring
  /// a version-specific import.
  bool _isWifi(dynamic result) {
    if (result is List) {
      // v5+: check if any of the active connections is WiFi.
      return result.any((r) => r == ConnectivityResult.wifi);
    }
    // v4: result is a single enum value.
    return result == ConnectivityResult.wifi;
  }

  // ---- Check pending flag set by WorkManager isolate ----------------------

  /// Check whether the WorkManager isolate set a pending download flag and,
  /// if so, execute the download now in the main isolate.
  ///
  /// Called on app resume (from `main.dart`). The flag is cleared before the
  /// download starts to prevent a second download if the app is backgrounded
  /// and resumed again before the first completes.
  Future<void> checkAndRunPendingDownload() async {
    final prefs = await SharedPreferences.getInstance();
    final pending = prefs.getBool(prefPendingBgDownload) ?? false;
    if (!pending || _isDownloading) return;
    // Clear the flag before starting so it isn't processed again on the next
    // resume if the download is still in progress.
    await prefs.setBool(prefPendingBgDownload, false);
    await _performDownload(prefs);
  }

  // ---- Manual trigger (from settings UI) ----------------------------------

  /// Trigger a download immediately, regardless of the last sync time.
  ///
  /// Used by the "Download now" button in the Settings screen. The 6-hour
  /// cooldown is intentionally bypassed here because the user explicitly
  /// requested a refresh.
  Future<void> downloadNow() async {
    if (_isDownloading) return; // Prevent double-tap
    final prefs = await SharedPreferences.getInstance();
    await _performDownload(prefs);
  }

  /// Trigger a download only if the last completed download is older than
  /// [staleAfter]. Defaults to 1 hour so reconnect events don't spam the
  /// server when the device frequently drops and regains signal on-site.
  ///
  /// Called by [ConnectivitySyncService] when the device comes back online,
  /// ensuring the offline cache is refreshed with current server data without
  /// requiring a WorkManager flag to be set first.
  Future<void> downloadIfStale({
    Duration staleAfter = const Duration(hours: 1),
  }) async {
    if (_isDownloading) return;
    final prefs = await SharedPreferences.getInstance();
    final lastSync = prefs.getInt(prefLastSyncMs) ?? 0;
    final ageMs = DateTime.now().millisecondsSinceEpoch - lastSync;
    if (ageMs < staleAfter.inMilliseconds) return; // still fresh — skip
    await _performDownload(prefs);
  }

  // ---- Core download logic ------------------------------------------------

  /// Execute the full download sequence and update SharedPreferences state.
  ///
  /// Downloads are performed in priority order (projects first, then activity
  /// lists) with a storage cap check between steps. Each step emits a
  /// [DownloadProgress] event so the UI can show granular progress.
  ///
  /// [bytesUsed] is reset to 0 at the start of each run rather than
  /// accumulated across runs. This is correct because all inserts use
  /// [InsertMode.insertOrReplace] — a re-download replaces existing rows and
  /// does not increase the actual on-disk footprint. Accumulating would cause
  /// the cap to be hit prematurely on subsequent runs.
  Future<void> _performDownload(SharedPreferences prefs) async {
    _isDownloading = true;
    _emit(const DownloadProgress(status: DownloadStatus.starting));

    try {
      // Always start from 0 — each download upserts (replaces) existing cached
      // data in SQLite, so the footprint of a re-download is the same as the
      // first download and should NOT be accumulated on top of prior runs.
      var bytesUsed = 0;
      // No "previous run was full → skip" guard: photo downloads are a
      // one-time cost (cached photos are skipped and add 0 bytes next run),
      // so a run that hit the cap must not block every later refresh —
      // that froze offline data permanently. The per-run cap below still
      // bounds each run, and data steps run before photo steps.

      // P1: Refresh EPS/project list (~2 MB).
      // Always downloaded first because every other feature depends on the
      // project list being current.
      _emit(DownloadProgress(
          status: DownloadStatus.downloading,
          stepLabel: 'Projects…',
          bytesUsed: bytesUsed));
      bytesUsed += await _downloadProjects();

      if (bytesUsed < maxStorageBytes) {
        // P2: Activity lists for all cached projects.
        // Only attempted if P1 left room under the cap.
        _emit(DownloadProgress(
            status: DownloadStatus.downloading,
            stepLabel: 'Activity lists…',
            bytesUsed: bytesUsed));
        bytesUsed += await _downloadActivityLists(prefs, bytesUsed);
      }

      if (bytesUsed < maxStorageBytes) {
        // P3: Checklist activities within each activity list.
        // Downloads the individual activity items so the quality request
        // workflow (raise RFI) works fully offline.
        _emit(DownloadProgress(
            status: DownloadStatus.downloading,
            stepLabel: 'Checklist items…',
            bytesUsed: bytesUsed));
        bytesUsed += await _downloadChecklistActivities(bytesUsed);
      }

      if (bytesUsed < maxStorageBytes) {
        // P4: Quality site observations for all known projects.
        _emit(DownloadProgress(
            status: DownloadStatus.downloading,
            stepLabel: 'Quality observations…',
            bytesUsed: bytesUsed));
        bytesUsed += await _downloadQualitySiteObs(bytesUsed);
      }

      if (bytesUsed < maxStorageBytes) {
        // P5: EHS site observations for all known projects.
        _emit(DownloadProgress(
            status: DownloadStatus.downloading,
            stepLabel: 'EHS observations…',
            bytesUsed: bytesUsed));
        bytesUsed += await _downloadEhsSiteObs(bytesUsed);
      }

      if (bytesUsed < maxStorageBytes) {
        // P6: BOQ items for all known projects.
        // Critical for the progress entry workflow — field engineers must be
        // able to see BOQ items and enter quantities even without signal.
        _emit(DownloadProgress(
            status: DownloadStatus.downloading,
            stepLabel: 'BOQ items…',
            bytesUsed: bytesUsed));
        bytesUsed += await _downloadBoqItems(bytesUsed);
      }

      if (bytesUsed < maxStorageBytes) {
        // P7: Tower progress (aggregated floor progress per project).
        // Used by the 3D Tower Lens feature when offline.
        _emit(DownloadProgress(
            status: DownloadStatus.downloading,
            stepLabel: 'Tower progress…',
            bytesUsed: bytesUsed));
        bytesUsed += await _downloadTowerProgress(bytesUsed);
      }

      if (bytesUsed < maxStorageBytes) {
        // P8: Building coordinate polygons per project.
        // Used to render actual building footprints in Tower Lens when offline.
        _emit(DownloadProgress(
            status: DownloadStatus.downloading,
            stepLabel: 'Building coordinates…',
            bytesUsed: bytesUsed));
        bytesUsed += await _downloadBuildingCoordinates(bytesUsed);
      }

      if (bytesUsed < maxStorageBytes) {
        // P9: EPS node execution activities for all known projects.
        // Pre-caches activities for every block/tower so the Project Structure
        // screen shows work packages even if the user has never visited that
        // node while online. Backend aggregates recursively — one call per
        // top-level node covers all floors and units beneath it.
        _emit(DownloadProgress(
            status: DownloadStatus.downloading,
            stepLabel: 'Work packages…',
            bytesUsed: bytesUsed));
        bytesUsed += await _downloadEpsNodeActivities(bytesUsed);
      }

      if (bytesUsed < maxStorageBytes) {
        // P10: EHS incidents for all known projects.
        // Stored in SharedPreferences (keyed per project) so the EHS Incidents
        // screen can show recent records when offline.
        _emit(DownloadProgress(
            status: DownloadStatus.downloading,
            stepLabel: 'EHS incidents…',
            bytesUsed: bytesUsed));
        bytesUsed += await _downloadEhsIncidents(bytesUsed);
      }

      if (bytesUsed < maxStorageBytes) {
        // P11: Quality inspections (RFIs) for all known projects.
        // Stored in SharedPreferences so the Quality Approvals screen shows
        // the inspection list when offline.
        _emit(DownloadProgress(
            status: DownloadStatus.downloading,
            stepLabel: 'Quality inspections…',
            bytesUsed: bytesUsed));
        bytesUsed += await _downloadQualityInspections(bytesUsed);
      }

      if (bytesUsed < maxStorageBytes) {
        // P12b: Pre-download inspection detail for recently cached inspections.
        // Allows field engineers to open checklists without a network call.
        // Limited to 20 inspections per project to keep storage use bounded.
        _emit(DownloadProgress(
            status: DownloadStatus.downloading,
            stepLabel: 'Inspection details…',
            bytesUsed: bytesUsed));
        bytesUsed += await _downloadInspectionDetails(bytesUsed);
      }

      if (bytesUsed < maxStorageBytes) {
        // P13: Snag / de-snag unit board and unit details (was never
        // downloaded — snag screens only worked offline for units the user
        // had already opened while online).
        _emit(DownloadProgress(
            status: DownloadStatus.downloading,
            stepLabel: 'Snag lists…',
            bytesUsed: bytesUsed));
        bytesUsed += await _downloadSnagData(bytesUsed);
      }

      if (bytesUsed < maxStorageBytes) {
        // P13b: Snag evidence photos (snagged / rectified / de-snag
        // confirmed) for every downloaded unit, so the evidence can be
        // checked offline before rectifying or closing a point.
        _emit(DownloadProgress(
            status: DownloadStatus.downloading,
            stepLabel: 'Snag photos…',
            bytesUsed: bytesUsed));
        bytesUsed += await _downloadSnagPhotos(bytesUsed);
      }

      if (bytesUsed < maxStorageBytes) {
        // P12: Pre-cache observation photos from recently downloaded obs data.
        // Field engineers frequently review past observations offline; this
        // ensures the photo thumbnails are available without a network call.
        // Limited to 100 photos to stay well within the 150 MB photo cap.
        _emit(DownloadProgress(
            status: DownloadStatus.downloading,
            stepLabel: 'Observation photos…',
            bytesUsed: bytesUsed));
        bytesUsed += await _preCacheObservationPhotos(bytesUsed);
      }

      if (bytesUsed < maxStorageBytes) {
        // P14: Checklist (RFI) evidence — checklist observation photos,
        // their closure evidence and image attachments — plus EHS incident
        // photos, from the inspection details / incidents cached above.
        _emit(DownloadProgress(
            status: DownloadStatus.downloading,
            stepLabel: 'Checklist & incident photos…',
            bytesUsed: bytesUsed));
        bytesUsed += await _preCacheInspectionAndIncidentPhotos(bytesUsed);
      }

      // Persist the final byte count so the cap guard works on the next run,
      // and record the completion timestamp for the 6-hour cooldown checks.
      await prefs.setInt(prefTotalBytes, bytesUsed);
      await prefs.setInt(prefLastSyncMs, DateTime.now().millisecondsSinceEpoch);

      _emit(DownloadProgress(status: DownloadStatus.done, bytesUsed: bytesUsed));
      _log.i('BackgroundDownload: done. Storage: ${_fmt(bytesUsed)}');
    } catch (e, st) {
      _log.e('BackgroundDownload error: $e');
      CrashReporter.instance.recordError(e, st, context: 'offline download');
      _emit(DownloadProgress(
          status: DownloadStatus.error, errorMessage: e.toString()));
    } finally {
      // Always clear the downloading flag so future triggers are not blocked.
      _isDownloading = false;
    }
  }

  /// Download the projects list and cache it locally.
  ///
  /// Returns the approximate byte count of the downloaded data (measured as
  /// the JSON-encoded length) so the caller can track cumulative storage use.
  /// Returns 0 on failure so a projects-fetch error does not abort the rest
  /// of the download sequence — the user may still benefit from activity list
  /// updates even if the project list call fails.
  Future<int> _downloadProjects() async {
    try {
      final raw = await _apiClient.getMyProjects();
      // Byte estimate: JSON string length ≈ UTF-8 byte count for ASCII content.
      return jsonEncode(raw).length;
    } catch (_) {
      // Swallow errors silently — the caller only needs a byte count of 0
      // to indicate nothing was cached. The main download flow continues.
      return 0;
    }
  }

  /// Download quality activity lists for all projects currently in the cache.
  ///
  /// Project IDs are discovered by querying [AppDatabase.selectOnlyDistinctProjectIds]
  /// rather than hardcoded, so the list automatically grows as the user opens
  /// new projects in the foreground.
  ///
  /// [alreadyUsedBytes] is passed in so the per-project cap check accounts for
  /// data downloaded in earlier steps (e.g. the projects list). The loop
  /// breaks as soon as the combined total reaches [maxStorageBytes].
  Future<int> _downloadActivityLists(
      SharedPreferences prefs, int alreadyUsedBytes) async {
    try {
      // Discover known project IDs from the local cache.
      final rows = await _database.selectOnlyDistinctProjectIds();
      int totalBytes = 0;

      for (final projectId in rows) {
        final raw = await _apiClient.getQualityActivityLists(
            projectId: projectId);
        // Upsert into local cache — existing rows for this project are replaced
        // with fresher data.
        await _database.cacheActivityLists(
            raw.cast<Map<String, dynamic>>(), projectId);
        totalBytes += jsonEncode(raw).length;

        // Stop downloading more projects once the combined storage cap is hit,
        // to avoid exceeding [maxStorageBytes]. Already-cached projects are
        // not evicted — the cap only limits further writes.
        if (alreadyUsedBytes + totalBytes >= maxStorageBytes) break;
      }
      return totalBytes;
    } catch (_) {
      return 0;
    }
  }

  /// Download the activities (checklist items) for every cached activity list.
  ///
  /// [_downloadActivityLists] only caches the list *metadata*. This step
  /// fetches the individual activity rows within each list so the quality
  /// request flow (raise RFI, view checklist) works fully offline.
  Future<int> _downloadChecklistActivities(int alreadyUsedBytes) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final projectIds = await _database.selectOnlyDistinctProjectIds();
      int totalBytes = 0;
      for (final projectId in projectIds) {
        final lists = await _database.getCachedActivityLists(projectId, null);
        for (final list in lists) {
          // Smart: one call per checklist list — skip when the list's own
          // server record (rawData, just refreshed in P2) is unchanged.
          if (_unchanged(prefs, 'qlist_${list.id}', list.rawData)) continue;
          final raw = await _apiClient.getQualityListActivities(list.id);
          await _database.cacheQualityActivities(
            raw.cast<Map<String, dynamic>>(),
            list.id,
            projectId,
            list.epsNodeId,
          );
          await _remember(prefs, 'qlist_${list.id}', list.rawData);
          totalBytes += jsonEncode(raw).length;
          if (alreadyUsedBytes + totalBytes >= maxStorageBytes) return totalBytes;
        }
      }
      return totalBytes;
    } catch (_) {
      return 0;
    }
  }

  /// Download quality site observations for all known projects.
  Future<int> _downloadQualitySiteObs(int alreadyUsedBytes) async {
    try {
      final projectIds = await _database.selectOnlyDistinctProjectIds();
      int totalBytes = 0;
      for (final projectId in projectIds) {
        // Fetch with a high limit to get all records in one call.
        final raw = await _apiClient.getQualitySiteObs(
            projectId: projectId, limit: 200);
        await _database.cacheQualitySiteObs(
            raw.cast<Map<String, dynamic>>(), projectId);
        totalBytes += jsonEncode(raw).length;
        if (alreadyUsedBytes + totalBytes >= maxStorageBytes) return totalBytes;
      }
      return totalBytes;
    } catch (_) {
      return 0;
    }
  }

  /// Download EHS site observations for all known projects.
  Future<int> _downloadEhsSiteObs(int alreadyUsedBytes) async {
    try {
      final projectIds = await _database.selectOnlyDistinctProjectIds();
      int totalBytes = 0;
      for (final projectId in projectIds) {
        final raw = await _apiClient.getEhsSiteObs(
            projectId: projectId, limit: 200);
        await _database.cacheEhsSiteObs(
            raw.cast<Map<String, dynamic>>(), projectId);
        totalBytes += jsonEncode(raw).length;
        if (alreadyUsedBytes + totalBytes >= maxStorageBytes) return totalBytes;
      }
      return totalBytes;
    } catch (_) {
      return 0;
    }
  }

  /// Download BOQ (Bill of Quantities) items for all known projects.
  ///
  /// BOQ items are required by the progress entry workflow — field engineers
  /// select a BOQ item and enter a quantity when recording progress. Without
  /// this cache the progress entry page fails completely offline.
  ///
  /// Two-level fetch: first get all BOQ documents for the project, then fetch
  /// the line items for each document. Items are stored in [CachedBoqItems].
  Future<int> _downloadBoqItems(int alreadyUsedBytes) async {
    try {
      final projectIds = await _database.selectOnlyDistinctProjectIds();
      int totalBytes = 0;

      for (final projectId in projectIds) {
        // Fetch the list of BOQ documents for this project.
        final boqDocs = await _apiClient.getProjectBoq(projectId);
        if (boqDocs.isEmpty) continue;

        // Collect all line items across every BOQ document in one batch.
        final allItems = <Map<String, dynamic>>[];
        for (final doc in boqDocs) {
          final boqId = doc['id'];
          if (boqId == null) continue;
          final id = boqId is int ? boqId : int.tryParse(boqId.toString());
          if (id == null) continue;

          final items = await _apiClient.getBoqItems(id);
          for (final item in items) {
            if (item is Map<String, dynamic>) {
              allItems.add(item);
            }
          }
        }

        if (allItems.isNotEmpty) {
          await _database.cacheBoqItems(allItems, projectId);
          totalBytes += jsonEncode(allItems).length;
        }

        if (alreadyUsedBytes + totalBytes >= maxStorageBytes) return totalBytes;
      }
      return totalBytes;
    } catch (_) {
      return 0;
    }
  }

  /// Download aggregated tower/floor progress for all known projects.
  ///
  /// The response is stored in SharedPreferences (keyed per project) because
  /// it is read-only cached data — no Drift table is needed. The Tower Lens
  /// bloc reads from this cache when the network is unavailable.
  Future<int> _downloadTowerProgress(int alreadyUsedBytes) async {
    try {
      final projectIds = await _database.selectOnlyDistinctProjectIds();
      int totalBytes = 0;
      for (final projectId in projectIds) {
        final raw = await _apiClient.getTowerProgress(projectId);
        if (raw != null) {
          final encoded = jsonEncode(raw);
          // Persist as JSON string under a per-project key.
          await _blobs.write(towerProgressKey(projectId), encoded);
          totalBytes += encoded.length;
        }
        if (alreadyUsedBytes + totalBytes >= maxStorageBytes) return totalBytes;
      }
      return totalBytes;
    } catch (_) {
      return 0;
    }
  }

  /// Download building coordinate polygons for all known projects.
  ///
  /// Stored in SharedPreferences alongside tower progress so the Tower Lens
  /// painter can render real building footprints without a network call.
  Future<int> _downloadBuildingCoordinates(int alreadyUsedBytes) async {
    try {
      final projectIds = await _database.selectOnlyDistinctProjectIds();
      int totalBytes = 0;
      for (final projectId in projectIds) {
        final raw = await _apiClient.getBuildingLineCoordinates(projectId);
        if (raw != null) {
          final encoded = jsonEncode(raw);
          await _blobs.write(buildingCoordsKey(projectId), encoded);
          totalBytes += encoded.length;
        }
        if (alreadyUsedBytes + totalBytes >= maxStorageBytes) return totalBytes;
      }
      return totalBytes;
    } catch (_) {
      return 0;
    }
  }

  /// Download execution-ready activities for all EPS nodes in all projects.
  ///
  /// Uses the already-cached EPS node tree (written by [ProjectBloc] when the
  /// user first opens a project) rather than an additional API call. Root nodes
  /// (parentId == null) are used as entry points because the backend
  /// `getExecutionReadyActivities` endpoint aggregates recursively — one call
  /// per root node returns ALL activities under every floor and unit beneath it.
  ///
  /// This ensures the Project Structure screen never shows "No work packages
  /// defined" even for nodes the user has not yet visited while online.
  Future<int> _downloadEpsNodeActivities(int alreadyUsedBytes) async {
    try {
      final projectIds = await _database.selectOnlyDistinctProjectIds();
      int totalBytes = 0;
      for (final projectId in projectIds) {
        // EPS nodes are cached by ProjectBloc when the user opens a project.
        final cachedNodes = await _database.getEpsNodesForProject(projectId);
        if (cachedNodes.isEmpty) continue;

        // Use LEAF nodes as entry points — leaf nodes are floor/zone-level nodes
        // that have no children. The backend's execution-ready endpoint returns
        // only activities that belong directly to the requested node when it is a
        // leaf, so injecting epsNodeId = leafNode.id is always correct.
        //
        // This avoids the ambiguity of aggregate calls on block/tower nodes where
        // the response spans multiple floors with different epsNodeIds.
        final parentIds = cachedNodes
            .where((n) => n.parentId != null)
            .map((n) => n.parentId!)
            .toSet();
        final leafNodes =
            cachedNodes.where((n) => !parentIds.contains(n.id)).toList();

        // Fallback: if we somehow have no leaf nodes, use all cached nodes.
        final entryNodes = leafNodes.isNotEmpty ? leafNodes : cachedNodes;

        for (final node in entryNodes) {
          try {
            final rawActivities = await _apiClient
                .getExecutionReadyActivities(projectId, node.id);
            if (rawActivities.isEmpty) continue;

            // Mirror the online path: inject epsNodeId = node.id for activities
            // that the server returns without an explicit epsNodeId field.
            // Without this, Activity.fromJson falls back to projectId and all
            // activities appear under the project root → "No work packages".
            final activities = rawActivities.map((raw) {
              final map = Map<String, dynamic>.from(raw as Map<String, dynamic>);
              if (map['epsNodeId'] == null && map['eps_node_id'] == null) {
                map['epsNodeId'] = node.id;
              }
              return map;
            }).toList();

            await _database.cacheActivities(activities, projectId);
            totalBytes += jsonEncode(activities).length;
          } catch (_) {
            // Per-node failure is non-fatal — continue with the next node.
          }
          if (alreadyUsedBytes + totalBytes >= maxStorageBytes) {
            return totalBytes;
          }
        }
      }
      return totalBytes;
    } catch (_) {
      return 0;
    }
  }

  /// Download EHS incidents for all known projects and store in SharedPrefs.
  ///
  /// Incidents are stored as a JSON-encoded list under a per-project key so
  /// [EhsIncidentBloc] can display them when the network is unavailable.
  Future<int> _downloadEhsIncidents(int alreadyUsedBytes) async {
    try {
      final projectIds = await _database.selectOnlyDistinctProjectIds();
      int totalBytes = 0;
      for (final projectId in projectIds) {
        final raw = await _apiClient.getEhsIncidents(projectId);
        final encoded = jsonEncode(raw);
        await _blobs.write(ehsIncidentsKey(projectId), encoded);
        totalBytes += encoded.length;
        if (alreadyUsedBytes + totalBytes >= maxStorageBytes) return totalBytes;
      }
      return totalBytes;
    } catch (_) {
      return 0;
    }
  }

  /// Download quality inspections (RFIs) for all known projects.
  ///
  /// Stored in SharedPreferences so [QualityApprovalBloc] can show the
  /// inspection list even when the server is unreachable.
  Future<int> _downloadQualityInspections(int alreadyUsedBytes) async {
    try {
      final projectIds = await _database.selectOnlyDistinctProjectIds();
      int totalBytes = 0;
      for (final projectId in projectIds) {
        final raw = await _apiClient.getQualityInspections(
            projectId: projectId);
        final encoded = jsonEncode(raw);
        await _blobs.write(qualityInspectionsKey(projectId), encoded);
        totalBytes += encoded.length;
        if (alreadyUsedBytes + totalBytes >= maxStorageBytes) return totalBytes;
      }
      return totalBytes;
    } catch (_) {
      return 0;
    }
  }

  /// Pre-downloads inspection detail (stages, observations, workflow) for the
  /// most recent cached inspections so the checklist screen works offline.
  ///
  /// Reads the inspection list already stored under [qualityInspectionsKey],
  /// then fetches detail for up to [_maxInspectionDetails] per project.
  /// Each result is stored under [inspectionDetailKey] in SharedPreferences.
  Future<int> _downloadInspectionDetails(int alreadyUsedBytes) async {
    // Every OPEN RFI (any age) + every RFI from the last 30 days, newest
    // first — see OfflineWindow. Unchanged ones are skipped by fingerprint,
    // so after the first run only new/changed RFIs cost network calls.
    // The cap is only a safety net for unusually large projects.
    const maxPerProject = 1500;
    try {
      final prefs = await SharedPreferences.getInstance();
      final projectIds = await _database.selectOnlyDistinctProjectIds();
      int totalBytes = 0;
      final keep = <String>{};

      for (final projectId in projectIds) {
        final cachedJson = await _blobs.read(qualityInspectionsKey(projectId));
        if (cachedJson == null) continue;

        final list = (jsonDecode(cachedJson) as List<dynamic>)
            .whereType<Map<String, dynamic>>();
        final toFetch =
            OfflineWindow.selectRfis(list).take(maxPerProject).toList();
        for (final i in toFetch) {
          if (i['id'] is int) keep.add(inspectionDetailKey(i['id'] as int));
        }

        for (final inspection in toFetch) {
          if (alreadyUsedBytes + totalBytes >= maxStorageBytes) return totalBytes;
          try {
            final inspectionId = inspection['id'] as int;
            final activityId = inspection['activityId'] as int;

            // Smart: 3 API calls per inspection — skip when its list entry
            // (status, stages, updatedAt…) is unchanged and already cached.
            final summary = jsonEncode(inspection);
            if (await _blobs.exists(inspectionDetailKey(inspectionId)) &&
                _unchanged(prefs, 'insp_$inspectionId', summary)) {
              continue;
            }

            final results = await Future.wait([
              _apiClient.getQualityInspectionDetail(inspectionId),
              _apiClient.getActivityObservations(activityId, inspectionId: inspectionId),
              _apiClient.getInspectionWorkflow(inspectionId),
            ]);

            final encoded = jsonEncode({
              'detail': results[0],
              'observations': results[1],
              'workflow': results[2],
            });
            await _blobs.write(inspectionDetailKey(inspectionId), encoded);
            await _remember(prefs, 'insp_$inspectionId', summary);
            totalBytes += encoded.length;
          } catch (_) {
            // Skip this inspection and continue with the next.
          }
        }
      }
      // Drop details of RFIs that left the window (finished and older than
      // 30 days) so the device doesn't keep growing. Only when the list
      // step actually produced lists — never wipe on a failed run.
      if (keep.isNotEmpty) {
        for (final k in await _blobs.keys('inspection_detail_')) {
          if (!keep.contains(k)) await _blobs.remove(k);
        }
      }
      return totalBytes;
    } catch (_) {
      return 0;
    }
  }

  /// Pre-cache observation photo thumbnails using [SetuPhotoCacheManager].
  ///
  /// Iterates the cached quality and EHS site observations, extracts photo
  /// URLs from the [rawData] JSON, and downloads each image into the local
  /// flutter_cache_manager store so they are available offline.
  ///
  /// Capped at 100 photos per run to stay within the 150 MB photo store limit
  /// enforced by [MediaCleanupService].
  Future<int> _preCacheObservationPhotos(int alreadyUsedBytes) async {
    try {
      final cacheManager = SetuPhotoCacheManager();
      final projectIds = await _database.selectOnlyDistinctProjectIds();
      final allRaw = <String>[];
      for (final projectId in projectIds) {
        final qualityObs =
            await _database.getCachedQualitySiteObs(projectId, null);
        final ehsObs = await _database.getCachedEhsSiteObs(projectId, null);
        allRaw
          ..addAll(qualityObs.map((o) => o.rawData))
          ..addAll(ehsObs.map((o) => o.rawData));
      }
      final urls = observationPhotoUrls(allRaw);

      int totalBytes = 0;
      int fetched = 0;
      for (final url in urls) {
        if (fetched >= maxObservationPhotosPerRun) break;
        if (alreadyUsedBytes + totalBytes >= maxStorageBytes) break;
        // Smart: photos never change once uploaded — skip cached ones.
        try {
          if (await cacheManager.getFileFromCache(url) != null) continue;
        } catch (_) {}
        try {
          final file = await cacheManager.downloadFile(url);
          totalBytes += await file.file.length();
          fetched++;
        } catch (_) {
          // Missing/unreachable file — try again next run.
        }
      }
      _log.i('BackgroundDownload: observation photos — $fetched new of ${urls.length}');
      return totalBytes;
    } catch (_) {
      return 0;
    }
  }

  static const maxObservationPhotosPerRun = 600;
  static const maxInspectionPhotosPerRun = 600;

  /// Downloads checklist evidence + incident photos into the shared photo
  /// cache. URLs come from what was cached in P10/P12b.
  Future<int> _preCacheInspectionAndIncidentPhotos(int alreadyUsedBytes) async {
    try {
      final projectIds = await _database.selectOnlyDistinctProjectIds();
      // URLs are extracted one cached file at a time — never hold every
      // inspection detail in memory together.
      final urlSet = <String>{};
      for (final projectId in projectIds) {
        final list = await _blobs.read(qualityInspectionsKey(projectId));
        if (list != null) {
          try {
            for (final i in (jsonDecode(list) as List<dynamic>)
                .whereType<Map<String, dynamic>>()) {
              final id = i['id'];
              final d = id is int ? await _blobs.read(inspectionDetailKey(id)) : null;
              if (d != null) urlSet.addAll(inspectionPhotoUrls([d]));
            }
          } catch (_) {}
        }
        final inc = await _blobs.read(ehsIncidentsKey(projectId));
        if (inc != null) urlSet.addAll(incidentPhotoUrls([inc]));
      }
      final urls = urlSet.toList();

      final cacheManager = SetuPhotoCacheManager();
      int totalBytes = 0;
      int fetched = 0;
      for (final url in urls) {
        if (fetched >= maxInspectionPhotosPerRun) break;
        if (alreadyUsedBytes + totalBytes >= maxStorageBytes) break;
        try {
          if (await cacheManager.getFileFromCache(url) != null) continue;
        } catch (_) {}
        try {
          final file = await cacheManager.downloadFile(url);
          totalBytes += await file.file.length();
          fetched++;
        } catch (_) {}
      }
      _log.i('BackgroundDownload: checklist/incident photos — $fetched new of ${urls.length}');
      return totalBytes;
    } catch (_) {
      return 0;
    }
  }

  static String? _serverUrl(dynamic v) {
    if (v is! String || v.isEmpty || v.startsWith('file://')) return null;
    return ApiEndpoints.resolveUrl(v);
  }

  /// From cached inspection-detail blobs (`{detail, observations,
  /// workflow}`): observation `photos` + `closureEvidence`, and image
  /// attachments' preview URL (annotated copy if any) — matching what
  /// ObservationCard and AttachmentGrid display.
  static List<String> inspectionPhotoUrls(Iterable<String> detailJson) {
    final out = <String>{};
    for (final raw in detailJson) {
      Map<String, dynamic> blob;
      try {
        blob = jsonDecode(raw) as Map<String, dynamic>;
      } catch (_) {
        continue;
      }
      final obs = blob['observations'];
      if (obs is List) {
        for (final o in obs.whereType<Map<String, dynamic>>()) {
          for (final key in ['photos', 'closureEvidence']) {
            final l = o[key];
            if (l is! List) continue;
            for (final p in l) {
              final u = _serverUrl(p?.toString());
              if (u != null) out.add(u);
            }
          }
        }
      }
      final detail = blob['detail'];
      final atts = detail is Map ? detail['attachments'] : null;
      if (atts is List) {
        for (final a in atts.whereType<Map<String, dynamic>>()) {
          final name = (a['originalName'] as String? ?? '').toLowerCase();
          final mime = a['mimeType'] as String? ?? '';
          if (mime == 'application/pdf' || name.endsWith('.pdf')) continue;
          final u = _serverUrl(a['annotatedUrl'] ?? a['originalUrl']);
          if (u != null) out.add(u);
        }
      }
    }
    return out.toList();
  }

  /// `photoUrls` of every cached EHS incident list.
  static List<String> incidentPhotoUrls(Iterable<String> incidentListsJson) {
    final out = <String>{};
    for (final raw in incidentListsJson) {
      try {
        for (final i in (jsonDecode(raw) as List<dynamic>)
            .whereType<Map<String, dynamic>>()) {
          final l = i['photoUrls'];
          if (l is! List) continue;
          for (final p in l) {
            final u = _serverUrl(p?.toString());
            if (u != null) out.add(u);
          }
        }
      } catch (_) {}
    }
    return out.toList();
  }

  /// Resolved server URLs of the raised + rectification photos in cached
  /// site observations ([rawJson] = the stored API rows). Uses the same
  /// field names and URL resolution as the observation models, so the
  /// cache keys match what the detail screens load.
  static List<String> observationPhotoUrls(Iterable<String> rawJson) {
    final seen = <String>{};
    final out = <String>[];
    for (final raw in rawJson) {
      Map<String, dynamic> data;
      try {
        data = jsonDecode(raw) as Map<String, dynamic>;
      } catch (_) {
        continue;
      }
      for (final list in [
        data['photoUrls'] ?? data['photos'],
        data['rectificationPhotoUrls'] ?? data['rectificationPhotos'],
      ]) {
        if (list is! List) continue;
        for (final p in list) {
          final u = p is String
              ? p
              : p is Map
                  ? (p['url'] ?? p['photoUrl'] ?? p['fileUrl']) as String?
                  : null;
          if (u == null || u.isEmpty || u.startsWith('file://')) continue;
          final url = ApiEndpoints.resolveUrl(u);
          if (seen.add(url)) out.add(url);
        }
      }
    }
    return out;
  }

  // ---- Change detection ("smart" download) -------------------------------

  static const _fpPrefix = 'dl_fp_';

  /// Stable FNV-1a hash of [content] (String.hashCode is not guaranteed to
  /// be stable across app runs).
  static String _hash(String content) {
    var h = 0x811c9dc5;
    for (final b in utf8.encode(content)) {
      h ^= b;
      h = (h * 0x01000193) & 0xffffffff;
    }
    return h.toRadixString(16);
  }

  /// True when [content] for [key] is identical to what was stored last
  /// time AND that was less than [maxAge] ago — the caller can skip the
  /// fetch/write. [maxAge] is a safety net for changes the fingerprint
  /// can't see (e.g. a field the summary doesn't include).
  bool _unchanged(SharedPreferences prefs, String key, String content,
      {Duration maxAge = const Duration(hours: 24)}) {
    final stored = prefs.getString('$_fpPrefix$key');
    if (stored == null) return false;
    final parts = stored.split('|');
    if (parts.length != 2 || parts[0] != _hash(content)) return false;
    final at = int.tryParse(parts[1]) ?? 0;
    return DateTime.now().millisecondsSinceEpoch - at < maxAge.inMilliseconds;
  }

  Future<void> _remember(SharedPreferences prefs, String key, String content) =>
      prefs.setString('$_fpPrefix$key',
          '${_hash(content)}|${DateTime.now().millisecondsSinceEpoch}');

  /// Snag/de-snag: unit board + every started unit's detail, so the snag
  /// screens open offline for units never visited while online.
  ///
  /// Smart: a unit's detail is re-downloaded only when its summary changed
  /// (status/round) or the cached copy is older than 6 h. Points raised
  /// offline are not affected — they live in the sync queue and are
  /// overlaid on whatever is cached here.
  Future<int> _downloadSnagData(int alreadyUsedBytes) async {
    if (!await _userHasSnagAccess()) return 0;
    final prefs = await SharedPreferences.getInstance();
    final cache = await SnagOfflineCache.create();
    final projectIds = await _database.selectOnlyDistinctProjectIds();
    int totalBytes = 0;
    for (final projectId in projectIds) {
      List<dynamic> steps;
      List<dynamic> units;
      try {
        steps = await _apiClient.getSnagProcessSteps(projectId);
        units = await _apiClient.getSnagUnits(projectId);
      } catch (_) {
        continue; // project without snag access/config — skip it
      }
      final overview = jsonEncode({'s': steps, 'u': units});
      if (!_unchanged(prefs, 'snag_overview_$projectId', overview)) {
        await cache.saveOverview(projectId, processSteps: steps, units: units);
        await _remember(prefs, 'snag_overview_$projectId', overview);
        totalBytes += overview.length;
      }
      // Vendor list — mandatory on Raise Snag, so needed offline.
      try {
        final vendors = await _apiClient.getSnagVendors(projectId);
        await cache.saveVendors(projectId, vendors);
      } catch (_) {}

      for (final u in units.whereType<Map<String, dynamic>>()) {
        final listId = u['snagListId'];
        if (listId is! int) continue; // unit not started — nothing to fetch
        final summary = jsonEncode(u);
        if (await cache.hasListDetail(listId) &&
            _unchanged(prefs, 'snag_list_$listId', summary,
                maxAge: const Duration(hours: 6))) {
          continue;
        }
        try {
          final detail = await _apiClient.getSnagListDetail(projectId, listId);
          await cache.saveListDetail(listId, detail);
          await _remember(prefs, 'snag_list_$listId', summary);
          totalBytes += jsonEncode(detail).length;
        } catch (_) {
          // Per-unit failure is non-fatal.
        }
        if (alreadyUsedBytes + totalBytes >= maxStorageBytes) return totalBytes;
      }
    }
    return totalBytes;
  }

  /// Snag module is downloaded only for users who hold a snag permission
  /// (`QUALITY.SNAG.*`). The server additionally scopes every snag call to
  /// the projects/units the user can access — a 403 there just skips that
  /// project. If the cached profile can't be read, the server decides.
  Future<bool> _userHasSnagAccess() async {
    try {
      final raw = await _apiClient.tokenManager.getCachedUserJson();
      if (raw == null) return true;
      final perms = (jsonDecode(raw) as Map<String, dynamic>)['permissions'];
      if (perms is! List) return true;
      return perms.any((p) => p is String && p.startsWith('QUALITY.SNAG.'));
    } catch (_) {
      return true;
    }
  }

  /// Max snag evidence photos fetched per run (~200 KB each after upload
  /// compression → ~300 MB worst case, also bounded by [maxStorageBytes]).
  static const maxSnagPhotosPerRun = 1500;

  /// Server photo URLs of every snag point in [lists] (cached unit
  /// details), most useful first: photos of the current round's points
  /// that are still open/rectified (needed to rectify or close), then the
  /// rest of the current round, then older rounds.
  static List<String> snagPhotoUrls(List<Map<String, dynamic>> lists,
      {DateTime? now}) {
    final tiers = <List<String>>[[], [], []];
    final seen = <String>{};
    for (final list in lists) {
      collectSnagPhotoUrls(list, tiers, seen, now: now);
    }
    return [...tiers[0], ...tiers[1], ...tiers[2]];
  }

  /// Adds one unit detail's photo URLs into [tiers] (see [snagPhotoUrls]),
  /// so callers can stream unit files without holding them all in memory.
  static void collectSnagPhotoUrls(
      Map<String, dynamic> list, List<List<String>> tiers, Set<String> seen,
      {DateTime? now}) {
    {
      final current = list['currentRound'];
      for (final round in (list['rounds'] as List<dynamic>? ?? const [])
          .whereType<Map<String, dynamic>>()) {
        final isCurrent = round['roundNumber'] == current;
        for (final item in (round['items'] as List<dynamic>? ?? const [])
            .whereType<Map<String, dynamic>>()) {
          // Last-30-days window: skip finished points not touched recently
          // (their text is still in the unit detail; only photos are skipped).
          if (!OfflineWindow.keepSnagItemPhotos(item,
              currentRound: isCurrent, now: now)) {
            continue;
          }
          final status = item['status'];
          final pending = status != 'closed' && status != 'desnag_confirmed';
          final tier = !isCurrent ? 2 : (pending ? 0 : 1);
          for (final ph in (item['photos'] as List<dynamic>? ?? const [])
              .whereType<Map<String, dynamic>>()) {
            final url = ph['fileUrl'] as String?;
            // Only server files — offline-raised points carry local paths.
            if (url == null ||
                !(url.startsWith('http') || url.startsWith('/uploads'))) {
              continue;
            }
            if (seen.add(url)) tiers[tier].add(url);
          }
        }
      }
    }
  }

  /// Downloads snag evidence photos into the shared photo cache — the same
  /// cache the snag evidence viewer reads, so they show offline.
  /// Smart: photos never change once uploaded, so any already cached are
  /// skipped; only new evidence is fetched on later runs.
  Future<int> _downloadSnagPhotos(int alreadyUsedBytes) async {
    if (!await _userHasSnagAccess()) return 0;
    try {
      final projectIds = (await _database.selectOnlyDistinctProjectIds()).toSet();
      final cache = await SnagOfflineCache.create();
      final tiers = <List<String>>[[], [], []];
      final seen = <String>{};
      await cache.forEachListDetail((l) {
        final pid = l['projectId'];
        if (pid is! int || projectIds.contains(pid)) {
          collectSnagPhotoUrls(l, tiers, seen);
        }
      });
      final urls = [...tiers[0], ...tiers[1], ...tiers[2]];
      if (urls.isEmpty) return 0;

      final cacheManager = SetuPhotoCacheManager();
      int totalBytes = 0;
      int fetched = 0;
      for (var i = 0; i < urls.length; i++) {
        if (fetched >= maxSnagPhotosPerRun) break;
        if (alreadyUsedBytes + totalBytes >= maxStorageBytes) break;
        final url = ApiEndpoints.resolveUrl(urls[i]);
        try {
          if (await cacheManager.getFileFromCache(url) != null) continue;
        } catch (_) {}
        try {
          final file = await cacheManager.downloadFile(url);
          totalBytes += await file.file.length();
          fetched++;
        } catch (_) {
          // Missing/unreachable file — skip it, try again next run.
        }
        if (fetched % 20 == 0 && fetched > 0) {
          _emit(DownloadProgress(
              status: DownloadStatus.downloading,
              stepLabel: 'Snag photos ${i + 1}/${urls.length}…',
              bytesUsed: alreadyUsedBytes + totalBytes));
        }
      }
      _log.i('BackgroundDownload: snag photos — $fetched new of ${urls.length}');
      return totalBytes;
    } catch (e) {
      _log.w('BackgroundDownload: snag photos failed: $e');
      return 0;
    }
  }

  /// Emit a [DownloadProgress] event to all current stream listeners.
  ///
  /// The `isClosed` guard prevents a `Bad state: Cannot add event after close`
  /// error if `dispose()` is called while a download is still in progress.
  void _emit(DownloadProgress p) {
    // Trail for crash reports — one line per step (not per photo).
    final label = p.stepLabel?.replaceAll(RegExp(r' \d+/\d+…$'), '');
    final crumb = '${p.status.name}${label != null ? ': $label' : ''}';
    if (crumb != _lastCrumb) {
      _lastCrumb = crumb;
      CrashReporter.instance.breadcrumb('Offline download $crumb'
          '${p.errorMessage != null ? ' — ${p.errorMessage}' : ''}');
    }
    if (!_progressCtrl.isClosed) _progressCtrl.add(p);
  }

  /// Format a byte count as a human-readable string (KB or MB).
  String _fmt(int bytes) {
    if (bytes >= 1024 * 1024) {
      return '${(bytes / (1024 * 1024)).toStringAsFixed(1)} MB';
    }
    return '${(bytes / 1024).toStringAsFixed(0)} KB';
  }

  /// Release resources.
  ///
  /// Stops the WiFi listener and closes the progress stream controller so
  /// any downstream stream consumers are properly notified of closure.
  void dispose() {
    stopWifiListener();
    _progressCtrl.close();
  }

  // ---- Static preference helpers (used by settings UI) --------------------

  /// Return whether auto-download on WiFi is currently enabled.
  ///
  /// Defaults to `true` on first launch — opt-out rather than opt-in, because
  /// the majority of field engineers benefit from having fresh data without
  /// needing to configure anything.
  static Future<bool> isAutoDownloadEnabled() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getBool(prefAutoDownload) ?? true;
  }

  /// Enable or disable auto-download and update the WorkManager task accordingly.
  ///
  /// If enabled, schedules the periodic background task so downloads happen
  /// even when the app is not running. If disabled, cancels the task to stop
  /// background activity entirely.
  static Future<void> setAutoDownload(bool enabled) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(prefAutoDownload, enabled);
    if (enabled) {
      await schedulePeriodicTask();
    } else {
      await cancelPeriodicTask();
    }
  }

  /// Return the [DateTime] of the last completed download, or null if never run.
  static Future<DateTime?> lastSyncTime() async {
    final prefs = await SharedPreferences.getInstance();
    final ms = prefs.getInt(prefLastSyncMs);
    return ms != null ? DateTime.fromMillisecondsSinceEpoch(ms) : null;
  }

  /// Return the byte count cached during the last completed download run.
  ///
  /// Used by the Settings screen to display "Cache size: X MB".
  static Future<int> cachedStorageBytes() async {
    final prefs = await SharedPreferences.getInstance();
    return prefs.getInt(prefTotalBytes) ?? 0;
  }

  /// Reset the storage counter and last-sync timestamp.
  ///
  /// Called from the "Clear cache" action in Settings so the next download
  /// starts fresh without the cap guard blocking it.
  static Future<void> clearStorageCounter() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.remove(prefTotalBytes);
    await prefs.remove(prefLastSyncMs);
    // Forget change fingerprints too, or the next download would skip data
    // as "unchanged" even though the cached copy was just cleared.
    for (final k in prefs.getKeys().where((k) => k.startsWith(_fpPrefix)).toList()) {
      await prefs.remove(k);
    }
    // Large offline caches live in files now — clear them with the rest.
    await OfflineBlobStore.instance.clear();
  }
}
