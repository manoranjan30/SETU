import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';
import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter/foundation.dart' show visibleForTesting;
import 'package:dio/dio.dart';
import 'package:flutter_cache_manager/flutter_cache_manager.dart'
    show FileInfo, HttpExceptionWithStatus;
import 'package:logger/logger.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:workmanager/workmanager.dart';
import 'package:setu_mobile/core/api/api_endpoints.dart';
import 'package:setu_mobile/core/api/api_exceptions.dart';
import 'package:setu_mobile/core/api/setu_api_client.dart';
import 'package:setu_mobile/core/database/app_database.dart';
import 'package:setu_mobile/core/media/photo_cache_manager.dart';
import 'package:setu_mobile/core/media/photo_compressor.dart';
import 'package:setu_mobile/core/network/offline_download_http.dart';
import 'package:setu_mobile/core/network/offline_mode.dart';
import 'package:setu_mobile/core/diagnostics/crash_reporter.dart';
import 'package:setu_mobile/core/sync/download_notification.dart';
import 'package:setu_mobile/core/sync/download_policy.dart';
import 'package:setu_mobile/core/storage/offline_blob_store.dart';
import 'package:setu_mobile/core/sync/offline_space.dart';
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
enum DownloadStatus {
  idle,
  starting,
  downloading,
  paused,
  done,
  stopped,
  capReached,
  error,
}

/// Immutable progress snapshot emitted by [BackgroundDownloadService.progress].
///
/// The UI listens to the [BackgroundDownloadService.progress] stream and
/// renders a status row based on this object.
class DownloadProgress {
  final DownloadStatus status;

  /// Human-readable label for the current download step (e.g. "Projects…").
  final String? stepLabel;

  /// Bytes received from the server in this run (data + photos).
  final int bytesUsed;

  final String? errorMessage;

  /// 0.0–1.0, null before anything is known.
  final double? percent;

  /// Current download speed (bytes per second, last few seconds).
  final double bytesPerSecond;

  /// Estimated total for this run (bytes) — known once the photos to fetch
  /// have been counted; null while still checking the data for changes.
  final int? totalBytesEstimate;

  /// Estimated time left (photo phase only).
  final Duration? eta;

  final int photosDone;
  final int photosTotal;

  /// Lists/records the server reported unchanged (not downloaded again).
  final int unchangedCount;

  const DownloadProgress({
    required this.status,
    this.stepLabel,
    this.bytesUsed = 0,
    this.errorMessage,
    this.percent,
    this.bytesPerSecond = 0,
    this.totalBytesEstimate,
    this.eta,
    this.photosDone = 0,
    this.photosTotal = 0,
    this.unchangedCount = 0,
  });

  /// True when the download has finished (either successfully or due to cap).
  bool get isDone =>
      status == DownloadStatus.done || status == DownloadStatus.capReached;

  /// A run exists (downloading or paused) — show Pause/Resume/Stop.
  bool get isActive =>
      status == DownloadStatus.starting ||
      status == DownloadStatus.downloading ||
      status == DownloadStatus.paused;

  DownloadProgress copyWith({DownloadStatus? status, String? stepLabel}) =>
      DownloadProgress(
        status: status ?? this.status,
        stepLabel: stepLabel ?? this.stepLabel,
        bytesUsed: bytesUsed,
        errorMessage: errorMessage,
        percent: percent,
        bytesPerSecond: status == DownloadStatus.downloading ? bytesPerSecond : 0,
        totalBytesEstimate: totalBytesEstimate,
        eta: status == DownloadStatus.downloading ? eta : null,
        photosDone: photosDone,
        photosTotal: photosTotal,
        unchangedCount: unchangedCount,
      );
}

/// Summary of the last finished (or stopped) run, for the Offline Data page.
class DownloadSummary {
  final DateTime finishedAt;
  final int bytes;
  final int photos;
  final int unchanged;
  final int seconds;
  final bool stopped;

  const DownloadSummary({
    required this.finishedAt,
    required this.bytes,
    required this.photos,
    required this.unchanged,
    required this.seconds,
    this.stopped = false,
  });

  Map<String, dynamic> toJson() => {
        'at': finishedAt.millisecondsSinceEpoch,
        'bytes': bytes,
        'photos': photos,
        'unchanged': unchanged,
        'seconds': seconds,
        'stopped': stopped,
      };

  static DownloadSummary? fromJson(String? raw) {
    if (raw == null) return null;
    try {
      final m = jsonDecode(raw) as Map<String, dynamic>;
      return DownloadSummary(
        finishedAt: DateTime.fromMillisecondsSinceEpoch(m['at'] as int),
        bytes: m['bytes'] as int? ?? 0,
        photos: m['photos'] as int? ?? 0,
        unchanged: m['unchanged'] as int? ?? 0,
        seconds: m['seconds'] as int? ?? 0,
        stopped: m['stopped'] as bool? ?? false,
      );
    } catch (_) {
      return null;
    }
  }
}

/// Percent / speed / ETA bookkeeping for one run. Pure (clock injected) so
/// it can be unit-tested.
class DownloadMath {
  DownloadMath({required this.dataShare, DateTime Function()? clock})
      : _clock = clock ?? DateTime.now;

  /// Part of the bar (0–1) given to checking/downloading data; photos get
  /// the rest. Fixed at the start of a run so the bar never goes backwards.
  final double dataShare;
  final DateTime Function() _clock;

  final List<(DateTime, int)> _samples = [];
  double _best = 0;

  /// Records the bytes received so far; returns bytes/second over the last
  /// ~5 seconds.
  double speed(int bytesSoFar) {
    final now = _clock();
    _samples.add((now, bytesSoFar));
    _samples.removeWhere((s) => now.difference(s.$1) > const Duration(seconds: 6));
    if (_samples.length < 2) return 0;
    final first = _samples.first;
    final secs = now.difference(first.$1).inMilliseconds / 1000;
    if (secs <= 0) return 0;
    return ((bytesSoFar - first.$2) / secs).clamp(0, double.infinity).toDouble();
  }

  /// Overall percent, never lower than a previous answer.
  double percent({
    required double dataFraction,
    int photosDone = 0,
    int photosTotal = 0,
    bool photoPhase = false,
  }) {
    final double p;
    if (!photoPhase) {
      p = dataShare * dataFraction.clamp(0.0, 1.0);
    } else if (photosTotal == 0) {
      p = 1.0;
    } else {
      p = dataShare + (1 - dataShare) * (photosDone / photosTotal).clamp(0.0, 1.0);
    }
    if (p > _best) _best = p;
    return _best;
  }

  /// Bytes still to fetch for the remaining photos, from the average size
  /// of the photos fetched so far (or [fallbackAvg] before the first one).
  static int remainingPhotoBytes({
    required int photosDone,
    required int photosTotal,
    required int photoBytesSoFar,
    required int fallbackAvg,
  }) {
    final avg = photosDone > 0 ? photoBytesSoFar ~/ photosDone : fallbackAvg;
    return (photosTotal - photosDone).clamp(0, 1 << 30) * avg;
  }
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
  /// Seed for this phone's fixed off-peak start offset (0–30 min).
  static const prefJitterSeed = 'bg_jitter_seed';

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

  /// Latest snapshot — lets a screen opened mid-download show the current
  /// state immediately instead of waiting for the next event.
  DownloadProgress? get lastProgress => _last;
  DownloadProgress? _last;

  // ---- Pause / stop -------------------------------------------------------

  /// SharedPreferences key: 'running' while a run is in progress, 'paused'
  /// when the user paused it. Survives the app being killed, so the run is
  /// continued (or shown as paused) on the next start.
  static const prefRunState = 'dl_run_state';
  static const prefSummary = 'dl_last_summary';
  static const prefDataBytes = 'dl_last_data_bytes';
  static const prefPhotoBytes = 'dl_last_photo_bytes';
  static const prefAvgPhoto = 'dl_avg_photo_bytes';

  bool _paused = false;
  bool _stopRequested = false;
  Completer<void>? _resumeSignal;

  bool get isPaused => _paused;

  /// Pauses at the next safe point (the request in flight finishes first).
  Future<void> pause() async {
    if (!_isDownloading || _paused) return;
    _paused = true;
    _resumeSignal = Completer<void>();
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(prefRunState, 'paused');
    _emitState(DownloadStatus.paused);
    await DownloadNotification.instance.finish(
        'Offline download paused', 'Open SETU → Offline Data to resume.');
  }

  /// Continues a paused run — or, if the app was restarted while paused,
  /// starts a new run (everything already saved is skipped).
  Future<void> resume() async {
    if (!_isDownloading) {
      await downloadNow();
      return;
    }
    if (!_paused) return;
    _paused = false;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(prefRunState, 'running');
    await DownloadNotification.instance.start('Resuming…');
    _emitState(DownloadStatus.downloading);
    _resumeSignal?.complete();
    _resumeSignal = null;
  }

  /// Stops the run. Everything downloaded so far stays on the phone; the
  /// next download continues from there.
  Future<void> stop() async {
    if (!_isDownloading) {
      // Paused in an earlier app session — just clear that.
      final prefs = await SharedPreferences.getInstance();
      await prefs.remove(prefRunState);
      if (_last?.status == DownloadStatus.paused) {
        _emit(_last!.copyWith(status: DownloadStatus.stopped));
      }
      return;
    }
    _stopRequested = true;
    _emitState(DownloadStatus.stopped, label: 'Stopping…');
    if (_paused) {
      _paused = false;
      _resumeSignal?.complete();
      _resumeSignal = null;
    }
  }

  /// Stops the current run (if any) and starts again from the beginning.
  /// Data and photos already saved and unchanged are skipped quickly.
  Future<void> restart() async {
    if (_isDownloading) {
      await stop();
      final done = _runDone;
      if (done != null) await done.future;
    }
    await downloadNow();
  }

  Completer<void>? _runDone;

  /// Waits while paused; true when the run should stop now.
  Future<bool> _halt() async {
    while (_paused && !_stopRequested) {
      await (_resumeSignal ??= Completer<void>()).future;
    }
    return _stopRequested;
  }

  /// Photo phase: phone storage full and no old photo could be removed.
  bool _spaceFull = false;

  /// This run's pacing / back-off (gentle in working or peak hours).
  DownloadThrottle _throttle = DownloadThrottle(gentle: false);

  /// False in working hours: only open-snag photos are fetched; the bulk
  /// waits for an off-hours run.
  bool _bulkPhotos = true;

  /// Waits until fewer than [limit] requests of this run are in flight.
  int _inFlight = 0;
  Future<void> _slot(int Function() limit) async {
    while (_inFlight >= limit()) {
      await Future<void>.delayed(const Duration(milliseconds: 150));
    }
    _inFlight++;
  }

  void _release() => _inFlight = _inFlight > 0 ? _inFlight - 1 : 0;

  /// Bytes of old photos removed this run to make room.
  int _bytesEvicted = 0;

  // Live counters for the progress ticker.
  DownloadMath? _math;
  String _stepLabel = '';
  int _stepIndex = 0;
  int _stepCount = 1;
  double _stepSub = 0;
  bool _photoPhase = false;
  int _photosDone = 0; // attempted (drives the bar)
  int _photosFetched = 0; // actually saved
  int _photosTotal = 0;
  int _photoBytes = 0;
  int _skippedUnchanged = 0;
  int _fallbackAvgPhoto = 300 * 1024;
  Timer? _ticker;

  /// Progress within the current step (e.g. project 3 of 8).
  void _sub(int done, int total) {
    if (total > 0) _stepSub = (done / total).clamp(0.0, 1.0);
  }

  DownloadProgress _snapshot(DownloadStatus status, {String? label}) {
    final math = _math;
    final bytes = DownloadMeter.bytes;
    final speed = math?.speed(bytes) ?? 0;
    final percent = math?.percent(
      dataFraction: (_stepIndex + _stepSub) / _stepCount,
      photosDone: _photosDone,
      photosTotal: _photosTotal,
      photoPhase: _photoPhase,
    );
    int? total;
    Duration? eta;
    if (_photoPhase) {
      final remaining = DownloadMath.remainingPhotoBytes(
        photosDone: _photosDone,
        photosTotal: _photosTotal,
        photoBytesSoFar: _photoBytes,
        fallbackAvg: _fallbackAvgPhoto,
      );
      total = bytes + remaining;
      if (speed > 1024 && remaining > 0) {
        eta = Duration(seconds: (remaining / speed).ceil());
      } else if (remaining == 0) {
        eta = Duration.zero;
      }
    }
    return DownloadProgress(
      status: status,
      stepLabel: label ?? _stepLabel,
      bytesUsed: bytes,
      percent: percent,
      bytesPerSecond: speed,
      totalBytesEstimate: total,
      eta: eta,
      photosDone: _photosDone,
      photosTotal: _photosTotal,
      unchangedCount: DownloadMeter.unchanged + _skippedUnchanged,
    );
  }

  void _emitState(DownloadStatus status, {String? label}) =>
      _emit(_snapshot(status, label: label));

  void _tick() {
    if (!_isDownloading || _paused || _stopRequested) return;
    final p = _snapshot(DownloadStatus.downloading);
    _emit(p);
    DownloadNotification.instance.update(
      p.percent == null
          ? 'Downloading offline data'
          : 'Downloading offline data · ${(p.percent! * 100).floor()}%',
      notificationLine(p),
      percent: p.percent == null ? null : (p.percent! * 100).floor(),
    );
  }

  /// One-line status, shared by the notification and the page.
  static String notificationLine(DownloadProgress p) {
    final parts = <String>[];
    if (p.totalBytesEstimate != null) {
      parts.add('${formatBytes(p.bytesUsed)} of ~${formatBytes(p.totalBytesEstimate!)}');
    } else {
      parts.add('${formatBytes(p.bytesUsed)} · ${p.stepLabel ?? 'Checking for updates…'}');
    }
    if (p.bytesPerSecond > 0) parts.add('${formatBytes(p.bytesPerSecond.round())}/s');
    if (p.eta != null && p.eta! > Duration.zero) parts.add('${formatDuration(p.eta!)} left');
    return parts.join(' · ');
  }

  static String formatBytes(int bytes) {
    if (bytes >= 1024 * 1024 * 1024) {
      return '${(bytes / (1024 * 1024 * 1024)).toStringAsFixed(2)} GB';
    }
    if (bytes >= 1024 * 1024) return '${(bytes / (1024 * 1024)).toStringAsFixed(1)} MB';
    return '${(bytes / 1024).toStringAsFixed(0)} KB';
  }

  static String formatDuration(Duration d) {
    if (d.inHours > 0) return '${d.inHours} h ${d.inMinutes.remainder(60)} min';
    if (d.inMinutes > 0) return '${d.inMinutes} min ${d.inSeconds.remainder(60)} s';
    return '${d.inSeconds} s';
  }

  /// Last finished/stopped run, for the Offline Data page.
  static Future<DownloadSummary?> lastSummary() async {
    final prefs = await SharedPreferences.getInstance();
    return DownloadSummary.fromJson(prefs.getString(prefSummary));
  }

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
      if (prefs.getString(prefRunState) == 'paused') return; // user paused it

      // Enforce the 6-hour minimum gap between downloads to avoid re-downloading
      // the same data every time the user briefly disconnects and reconnects.
      final lastSync = prefs.getInt(prefLastSyncMs) ?? 0;
      final now = DateTime.now().millisecondsSinceEpoch;
      if (now - lastSync < 6 * 3600 * 1000) return; // 6h minimum gap

      // Peak hours: wait for the phone's off-peak slot.
      if (!await _autoAllowedNow(prefs)) return;
      _log.i('BackgroundDownload: WiFi detected, starting auto-download');
      await _performDownload(prefs, manual: false);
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
    // A run that was going when the app was closed/killed: continue it.
    // One the user had paused: show it as paused (Resume button).
    final runState = prefs.getString(prefRunState);
    if (runState == 'running' && !_isDownloading) {
      CrashReporter.instance.breadcrumb('Offline download: continuing interrupted run');
      await _performDownload(prefs, manual: true);
      return;
    }
    if (runState == 'paused' && !_isDownloading) {
      _emit(const DownloadProgress(
          status: DownloadStatus.paused, stepLabel: 'Paused — tap Resume to continue'));
      return;
    }
    final pending = prefs.getBool(prefPendingBgDownload) ?? false;
    if (!pending || _isDownloading) return;
    // Peak hours: keep the flag; it runs in this phone's off-peak slot.
    if (!await _autoAllowedNow(prefs)) return;
    // Clear the flag before starting so it isn't processed again on the next
    // resume if the download is still in progress.
    await prefs.setBool(prefPendingBgDownload, false);
    await _performDownload(prefs, manual: false);
  }

  // ---- Peak-hour policy ----------------------------------------------------

  /// Clock, overridable in tests.
  @visibleForTesting
  DateTime Function() clock = DateTime.now;

  DownloadPolicy? _policy;
  Timer? _deferred;

  /// Per-phone policy; the random off-peak offset is kept in prefs so it
  /// is the same every day.
  Future<DownloadPolicy> _policyFor(SharedPreferences prefs) async {
    if (_policy != null) return _policy!;
    var seed = prefs.getInt(prefJitterSeed);
    if (seed == null) {
      seed = DateTime.now().microsecondsSinceEpoch & 0x7fffffff;
      await prefs.setInt(prefJitterSeed, seed);
    }
    return _policy = DownloadPolicy(deviceSeed: seed);
  }

  /// True when an automatic download may start now. Otherwise schedules
  /// one retry at this phone's next off-peak slot (while the app runs).
  Future<bool> _autoAllowedNow(SharedPreferences prefs) async {
    final policy = await _policyFor(prefs);
    final now = clock();
    if (policy.autoAllowed(now)) return true;
    final at = policy.nextAutoStart(now);
    _deferred?.cancel();
    _deferred = Timer(at.difference(now), () {
      _deferred = null;
      _runDeferredAuto();
    });
    _log.i('BackgroundDownload: peak hours — automatic download deferred to $at');
    return false;
  }

  Future<void> _runDeferredAuto() async {
    if (_isDownloading) return;
    final prefs = await SharedPreferences.getInstance();
    if (!(prefs.getBool(prefAutoDownload) ?? true)) return;
    if (prefs.getBool(prefPendingBgDownload) ?? false) {
      await checkAndRunPendingDownload();
    } else {
      await downloadIfStale();
    }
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
    await _performDownload(prefs, manual: true);
  }

  /// Automatic refresh when signal comes back (called by
  /// [ConnectivitySyncService] after the sync queue was sent).
  ///
  /// Server-friendly: only when the offline data is older than
  /// [staleAfter] (6 h), only on Wi-Fi (mobile data is for "Download Now"),
  /// and never in peak hours — then it waits for this phone's off-peak
  /// slot. Uploading the user's saved work is not affected by any of this.
  Future<void> downloadIfStale({
    Duration staleAfter = DownloadPolicy.reconnectStaleAfter,
    bool requireWifi = true,
  }) async {
    if (_isDownloading) return;
    final prefs = await SharedPreferences.getInstance();
    if (prefs.getString(prefRunState) == 'paused') return; // user paused it
    if (!(prefs.getBool(prefAutoDownload) ?? true)) return;
    final lastSync = prefs.getInt(prefLastSyncMs) ?? 0;
    final ageMs = clock().millisecondsSinceEpoch - lastSync;
    if (ageMs < staleAfter.inMilliseconds) return; // still fresh — skip
    if (requireWifi) {
      try {
        if (!_isWifi(await Connectivity().checkConnectivity())) return;
      } catch (_) {
        return;
      }
    }
    if (!await _autoAllowedNow(prefs)) return;
    await _performDownload(prefs, manual: false);
  }

  // ---- Core download logic ------------------------------------------------

  /// Execute the full download sequence and update SharedPreferences state.
  ///
  /// Phase 1 — data, in priority order (projects first). Each request asks
  /// the server "changed since last time?" (ETag), so unchanged lists cost
  /// a few hundred bytes instead of a full download.
  /// Phase 2 — photos: every photo still missing on the phone is counted
  /// first (so the page can show "~X MB to download"), then fetched 3 at a
  /// time and re-compressed for storage.
  ///
  /// Runs inside [OfflineDownloadZone] and as an Android foreground service
  /// ([DownloadNotification]) so it keeps going when the user leaves the
  /// screen or the app. Pause/stop take effect at the next safe point.
  Future<void> _performDownload(SharedPreferences prefs,
      {bool manual = true}) async {
    if (_isDownloading) return;
    // User switched to offline mode — no network use at all. Read from
    // prefs so the WorkManager isolate respects it too.
    await prefs.reload();
    if (prefs.getBool(OfflineMode.prefKey) ?? false) {
      _emit(const DownloadProgress(
        status: DownloadStatus.error,
        errorMessage: 'Offline mode is on — switch to Online to download.',
      ));
      return;
    }
    _isDownloading = true;
    // Peak-hour friendly pacing for this run (see DownloadPolicy).
    final startedAt = clock();
    _throttle = DownloadThrottle(
        gentle: DownloadPolicy.gentle(startedAt, manual: manual));
    _bulkPhotos = DownloadPolicy.bulkPhotos(startedAt, manual: manual);
    _paused = false;
    _stopRequested = false;
    _runDone = Completer<void>();
    DownloadMeter.reset();
    _skippedUnchanged = 0;
    _photoPhase = false;
    _photosDone = 0;
    _photosFetched = 0;
    _photosTotal = 0;
    _photoBytes = 0;
    _spaceFull = false;
    _bytesEvicted = 0;
    _stepIndex = 0;
    _stepSub = 0;
    _stepLabel = 'Starting…';
    final started = DateTime.now();

    // Bar split between data and photos, from the previous run's sizes.
    final lastData = prefs.getInt(prefDataBytes) ?? 0;
    final lastPhotos = prefs.getInt(prefPhotoBytes) ?? 0;
    _fallbackAvgPhoto = prefs.getInt(prefAvgPhoto) ?? 300 * 1024;
    final dataShare = (lastData + lastPhotos) == 0
        ? 0.3
        : (lastData / (lastData + lastPhotos)).clamp(0.15, 0.9).toDouble();
    _math = DownloadMath(dataShare: dataShare);

    await prefs.setString(prefRunState, 'running');
    _emitState(DownloadStatus.starting, label: 'Starting…');
    await DownloadNotification.instance.start('Checking for updates…');
    _ticker = Timer.periodic(const Duration(seconds: 1), (_) => _tick());

    var bytesUsed = 0;
    var capped = false;
    try {
      await OfflineDownloadZone.run(throttle: _throttle, () async {
        final steps = <(String, Future<int> Function(int used))>[
          ('Projects', (_) => _downloadProjects()),
          ('Activity lists', (u) => _downloadActivityLists(prefs, u)),
          ('Checklist items', _downloadChecklistActivities),
          ('Quality observations', _downloadQualitySiteObs),
          ('EHS observations', _downloadEhsSiteObs),
          ('BOQ items', _downloadBoqItems),
          ('Tower progress', _downloadTowerProgress),
          ('Building coordinates', _downloadBuildingCoordinates),
          ('Work packages', _downloadEpsNodeActivities),
          ('EHS incidents', _downloadEhsIncidents),
          ('Quality inspections', _downloadQualityInspections),
          ('Inspection details', _downloadInspectionDetails),
          ('Snag lists', _downloadSnagData),
        ];
        _stepCount = steps.length;
        for (var i = 0; i < steps.length; i++) {
          if (await _halt()) return;
          if (bytesUsed >= maxStorageBytes) {
            capped = true;
            break;
          }
          _stepIndex = i;
          _stepSub = 0;
          _stepLabel = 'Checking ${steps[i].$1.toLowerCase()}…';
          _emitState(DownloadStatus.downloading);
          bytesUsed += await steps[i].$2(bytesUsed);
        }
        _stepIndex = steps.length;
        _stepSub = 0;
        await prefs.setInt(prefDataBytes, DownloadMeter.bytes);

        if (await _halt()) return;
        if (bytesUsed >= maxStorageBytes) {
          capped = true;
          return;
        }
        bytesUsed += await _downloadAllPhotos(bytesUsed);
        if (_spaceFull) capped = true;
      });

      final stopped = _stopRequested;
      if (!stopped) {
        // Persist the final byte count and completion time (6-hour cooldown).
        await prefs.setInt(prefTotalBytes, bytesUsed);
        await prefs.setInt(prefLastSyncMs, DateTime.now().millisecondsSinceEpoch);
        await prefs.setInt(prefPhotoBytes, _photoBytes);
        if (_photosDone > 0) {
          await prefs.setInt(prefAvgPhoto, _photoBytes ~/ _photosDone);
        }
      }
      final summary = DownloadSummary(
        finishedAt: DateTime.now(),
        bytes: DownloadMeter.bytes,
        photos: _photosFetched,
        unchanged: DownloadMeter.unchanged + _skippedUnchanged,
        seconds: DateTime.now().difference(started).inSeconds,
        stopped: stopped,
      );
      await prefs.setString(prefSummary, jsonEncode(summary.toJson()));
      await prefs.remove(prefRunState);

      final status = stopped
          ? DownloadStatus.stopped
          : capped
              ? DownloadStatus.capReached
              : DownloadStatus.done;
      _stepLabel = stopped
          ? 'Stopped — what was downloaded is saved'
          : capped
              ? 'Storage full — latest data saved; some older photos not downloaded'
              : _bytesEvicted > 0
                  ? 'Download complete · ${formatBytes(_bytesEvicted)} of old photos removed to make room'
              : DownloadMeter.changed == 0 && _photosDone == 0
                  ? 'Up to date — nothing new to download'
                  : 'Download complete';
      _emit(DownloadProgress(
        status: status,
        stepLabel: _stepLabel,
        bytesUsed: DownloadMeter.bytes,
        percent: stopped ? _last?.percent : 1.0,
        photosDone: _photosDone,
        photosTotal: _photosTotal,
        unchangedCount: summary.unchanged,
      ));
      await DownloadNotification.instance.finish(
        stopped ? 'Offline download stopped' : 'Offline data ready',
        stopped
            ? '${formatBytes(DownloadMeter.bytes)} saved. Download again to continue.'
            : '$_stepLabel · ${formatBytes(DownloadMeter.bytes)}'
                '${_photosFetched > 0 ? ' · $_photosFetched photos' : ''}',
      );
      _log.i('BackgroundDownload: $status. Received ${_fmt(DownloadMeter.bytes)}');
    } catch (e, st) {
      _log.e('BackgroundDownload error: $e');
      CrashReporter.instance.recordError(e, st, context: 'offline download');
      await prefs.remove(prefRunState);
      _emit(DownloadProgress(
          status: DownloadStatus.error,
          bytesUsed: DownloadMeter.bytes,
          errorMessage: e.toString()));
      await DownloadNotification.instance
          .finish('Offline download failed', 'Open SETU → Offline Data to retry.');
    } finally {
      // Always clear the downloading flag so future triggers are not blocked.
      _ticker?.cancel();
      _ticker = null;
      _isDownloading = false;
      _paused = false;
      _stopRequested = false;
      _resumeSignal = null;
      _runDone?.complete();
      _runDone = null;
    }
  }

  /// Phase 2: every photo the offline screens need (snag evidence first,
  /// then observation, checklist and incident photos) that is not on the
  /// phone yet. Counted up front so the page can show how much is left.
  Future<int> _downloadAllPhotos(int alreadyUsedBytes) async {
    _stepLabel = 'Counting photos to download…';
    _emitState(DownloadStatus.downloading);

    // URLs first; the photo cache is opened only if there is anything to
    // check (it touches storage on creation).
    final sources = <(List<String>, int)>[];
    try {
      sources.add((
        (await _snagPhotoUrls(openOnly: !_bulkPhotos))
            .map(ApiEndpoints.resolveUrl)
            .toList(),
        maxSnagPhotosPerRun
      ));
    } catch (_) {}
    if (await _halt()) return 0;
    // Working hours: open snag points only — the bulk (observation,
    // checklist, incident and closed-snag photos) waits for an off-hours run.
    if (_bulkPhotos) {
      try {
        sources.add((await _observationPhotoUrls(), maxObservationPhotosPerRun));
      } catch (_) {}
      if (await _halt()) return 0;
      try {
        sources.add((await _inspectionAndIncidentPhotoUrls(), maxInspectionPhotosPerRun));
      } catch (_) {}
    }
    if (sources.every((s) => s.$1.isEmpty)) {
      _photoPhase = true;
      _stepLabel = 'No photos to download';
      return 0;
    }
    final cacheManager = SetuPhotoCacheManager();

    // Photos this run needs (already on the phone or just downloaded) —
    // never removed to make room.
    final keep = <String>{};
    Directory? photoDir;

    Future<List<String>> missing(List<String> urls, int cap) async {
      final out = <String>[];
      for (final url in urls) {
        if (out.length >= cap) break;
        try {
          final have = await cacheManager.getFileFromCache(url);
          if (have != null) {
            keep.add(have.file.path);
            photoDir ??= Directory(have.file.parent.path);
            continue;
          }
        } catch (_) {}
        out.add(url);
      }
      return out;
    }

    final queue = <String>[];
    final seen = <String>{};
    void addAll(List<String> urls) {
      for (final u in urls) {
        if (seen.add(u)) queue.add(u);
      }
    }

    for (final (urls, cap) in sources) {
      if (await _halt()) return 0;
      try {
        addAll(await missing(urls, cap));
      } catch (_) {}
    }

    _photosTotal = queue.length;
    _photoPhase = true;
    _stepLabel = queue.isEmpty
        ? 'All photos already on this phone'
        : 'Downloading ${queue.length} photos…';
    _emitState(DownloadStatus.downloading);
    if (queue.isEmpty) return 0;

    // The 500 MB limit is what is really on the phone (lists + photos),
    // not what this run fetched. When the next photo would not fit, the
    // oldest photos this run does not need are removed to make room, so
    // the latest data always gets in. Only if nothing can be removed does
    // the download stop ("Storage limit reached").
    var onDisk = await cachedStorageBytes();
    Future<void>? freeing;
    Future<bool> ensureRoom() async {
      while (freeing != null) {
        await freeing; // one worker frees space at a time
      }
      final avg = _fallbackAvgPhoto.clamp(100 * 1024, 2 * 1024 * 1024);
      if (onDisk + avg <= maxStorageBytes) return true;
      final done = Completer<void>();
      freeing = done.future;
      try {
        // Free a chunk (≥ 25 MB) so this does not run for every photo.
        final need = onDisk + avg - maxStorageBytes + 25 * 1024 * 1024;
        _stepLabel = 'Storage full — removing oldest photos…';
        final freed =
            await OfflineSpace.freeOldestPhotos(need, keep, dir: photoDir);
        onDisk = (onDisk - freed).clamp(0, onDisk);
        _bytesEvicted += freed;
        return onDisk + avg <= maxStorageBytes;
      } finally {
        freeing = null;
        done.complete();
      }
    }

    var next = 0;
    var totalBytes = 0;
    Future<void> worker() async {
      while (true) {
        if (await _halt()) return;
        if (_spaceFull) return;
        if (next >= queue.length) return;
        if (!await ensureRoom()) {
          _spaceFull = true;
          return;
        }
        if (next >= queue.length) return;
        final url = queue[next++];
        await _slot(() => _throttle.photoParallel);
        try {
          await _throttle.beforeRequest();
          final t0 = DateTime.now();
          var info = await cacheManager.downloadFile(url);
          _throttle.after(DateTime.now().difference(t0));
          final size = await info.file.length();
          DownloadMeter.bytes += size;
          _photoBytes += size;
          var stored = size;
          // Keep a smaller copy on the phone (same quality on screen).
          try {
            final small = await PhotoCompressor.shrinkDownloaded(info.file.path);
            if (small != null) {
              final f = await cacheManager.putFile(url, Uint8List.fromList(small),
                  fileExtension: 'jpg');
              info = FileInfo(f, info.source, info.validTill, url);
              stored = small.length;
            }
          } catch (_) {}
          keep.add(info.file.path);
          photoDir ??= Directory(info.file.parent.path);
          onDisk += stored;
          totalBytes += stored;
          _photosFetched++;
        } catch (e) {
          // Missing/unreachable file — try again next run. A busy server
          // (429/503) makes the rest of the run back off.
          if (e is HttpExceptionWithStatus) {
            _throttle.after(Duration.zero, status: e.statusCode);
          }
        } finally {
          _release();
        }
        _photosDone++;
        _stepLabel = 'Photos $_photosDone of $_photosTotal';
      }
    }

    // Up to 3 workers; _slot() caps how many are in flight (2 in gentle
    // mode, 1 while the server is struggling).
    await Future.wait([worker(), worker(), worker()]);
    _log.i('BackgroundDownload: photos — $_photosDone of $_photosTotal');
    return totalBytes;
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
        if (await _halt()) return totalBytes;
        _sub(rows.indexOf(projectId), rows.length);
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
        if (await _halt()) return totalBytes;
        _sub(projectIds.indexOf(projectId), projectIds.length);
        final lists = await _database.getCachedActivityLists(projectId, null);
        for (final list in lists) {
          if (await _halt()) return totalBytes;
          // Smart: one call per checklist list — skip when the list's own
          // server record (rawData, just refreshed in P2) is unchanged.
          if (_unchanged(prefs, 'qlist_${list.id}', list.rawData)) {
            _skippedUnchanged++;
            continue;
          }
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
        if (await _halt()) return totalBytes;
        _sub(projectIds.indexOf(projectId), projectIds.length);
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
        if (await _halt()) return totalBytes;
        _sub(projectIds.indexOf(projectId), projectIds.length);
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
        if (await _halt()) return totalBytes;
        _sub(projectIds.indexOf(projectId), projectIds.length);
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
        if (await _halt()) return totalBytes;
        _sub(projectIds.indexOf(projectId), projectIds.length);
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
        if (await _halt()) return totalBytes;
        _sub(projectIds.indexOf(projectId), projectIds.length);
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

  /// Download the work packages (execution-ready activities) of every leaf
  /// EPS node (floor/zone) in every cached project, so the Project
  /// Structure screen never shows "No work packages defined" offline.
  ///
  /// Preferred: ONE call per project — `execution-ready/by-node`. The
  /// response is ETag-cached by [ConditionalGetInterceptor] (URL incl. node
  /// set), so an unchanged project costs one 304, and its DB rows are not
  /// rewritten (fingerprint on `generatedAt`).
  ///
  /// Fallback for servers without that endpoint (404): one call per leaf,
  /// [_workPackageParallel] at a time.
  ///
  /// Activities are stored per (activity, project, floor) — the same
  /// activity can sit under several floors with different plans. A floor
  /// the server no longer lists is cleared. Unsynced user entries live in
  /// other tables and are never touched.
  static const _workPackageParallel = 6;

  Future<int> _downloadEpsNodeActivities(int alreadyUsedBytes) async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final projectIds = await _database.selectOnlyDistinctProjectIds();
      var totalBytes = 0;
      final fallbackJobs = <(int, int)>[];

      for (var pi = 0; pi < projectIds.length; pi++) {
        if (await _halt()) return totalBytes;
        if (alreadyUsedBytes + totalBytes >= maxStorageBytes) return totalBytes;
        final projectId = projectIds[pi];
        _sub(pi, projectIds.length);
        _stepLabel = projectIds.length > 1
            ? 'Checking work packages… project ${pi + 1} of ${projectIds.length}'
            : 'Checking work packages…';

        // EPS nodes are cached by ProjectBloc when the user opens a project.
        final cachedNodes = await _database.getEpsNodesForProject(projectId);
        final leaves = _workPackageEntryNodes(cachedNodes);

        final Map<String, dynamic> body;
        try {
          body = await _fetchWorkPackagesByNode(projectId);
        } catch (e) {
          if (_statusOf(e) == 404) {
            // Older server — per-leaf calls below.
            fallbackJobs.addAll(leaves.map((id) => (projectId, id)));
          }
          // Network / server error: keep what is cached, try next run.
          continue;
        }

        final byNode = <int, List<Map<String, dynamic>>>{};
        for (final n in (body['nodes'] as List? ?? const [])) {
          if (n is! Map) continue;
          final id = n['epsNodeId'];
          final nodeId = id is int ? id : int.tryParse('$id');
          if (nodeId == null) continue;
          byNode[nodeId] = [
            for (final a in (n['activities'] as List? ?? const []))
              if (a is Map) Map<String, dynamic>.from(a),
          ];
        }

        // A 304 hands back the saved body — same generatedAt → nothing to do.
        final fp = '${body['generatedAt']}|${byNode.length}|'
            '${byNode.values.fold<int>(0, (s, l) => s + l.length)}';
        final fpKey = 'wpn_$projectId';
        if (_unchanged(prefs, fpKey, fp, maxAge: const Duration(days: 7))) {
          _skippedUnchanged++;
          continue;
        }
        // Full download: every known leaf the server omitted becomes empty.
        await _database.replaceActivitiesForNodes(
            projectId, leaves.toSet(), byNode);
        await _remember(prefs, fpKey, fp);
        totalBytes += jsonEncode(body['nodes']).length;
      }

      if (fallbackJobs.isNotEmpty) {
        totalBytes += await _downloadWorkPackagesPerLeaf(
            prefs, fallbackJobs, alreadyUsedBytes + totalBytes);
      }
      return totalBytes;
    } catch (_) {
      return 0;
    }
  }

  /// One by-node call. If the saved copy behind an ETag vanished the
  /// interceptor forgets the ETag and fails — retry once without it.
  Future<Map<String, dynamic>> _fetchWorkPackagesByNode(int projectId) async {
    try {
      return await _apiClient.getExecutionReadyByNode(projectId);
    } on DioException catch (e) {
      if (e.message == 'Saved copy missing') {
        return _apiClient.getExecutionReadyByNode(projectId);
      }
      rethrow;
    }
  }

  /// HTTP status of an API error (errors arrive as DioException with the
  /// mapped ApiException in `.error`).
  static int? _statusOf(Object e) {
    if (e is DioException) {
      final inner = e.error;
      if (inner is ApiException && inner.statusCode != null) {
        return inner.statusCode;
      }
      return e.response?.statusCode;
    }
    if (e is ApiException) return e.statusCode;
    return null;
  }

  /// Fallback for older servers: one `execution-ready?wbsNodeId=` call per
  /// leaf, [_workPackageParallel] at a time; an unchanged leaf is skipped.
  Future<int> _downloadWorkPackagesPerLeaf(SharedPreferences prefs,
      List<(int, int)> jobs, int alreadyUsedBytes) async {
    var totalBytes = 0;
    var done = 0;
    var next = 0;
    var capped = false;

    Future<void> worker() async {
      while (true) {
        if (capped || await _halt()) return;
        if (next >= jobs.length) return;
        final (projectId, nodeId) = jobs[next++];
        await _slot(() => _throttle.parallel);
        try {
          final rawActivities =
              await _apiClient.getExecutionReadyActivities(projectId, nodeId);
          final encoded = jsonEncode(rawActivities);
          final fpKey = 'wp_${projectId}_$nodeId';
          if (_unchanged(prefs, fpKey, encoded,
              maxAge: const Duration(days: 7))) {
            _skippedUnchanged++;
          } else {
            await _database.replaceActivitiesForNodes(projectId, {nodeId}, {
              nodeId: [
                for (final a in rawActivities)
                  if (a is Map) Map<String, dynamic>.from(a),
              ],
            });
            await _remember(prefs, fpKey, encoded);
            totalBytes += encoded.length;
          }
        } catch (_) {
          // Per-node failure is non-fatal — continue with the next node.
        } finally {
          _release();
        }
        done++;
        _sub(done, jobs.length);
        _stepLabel = 'Checking work packages… $done of ${jobs.length} floors';
        if (alreadyUsedBytes + totalBytes >= maxStorageBytes) capped = true;
      }
    }

    // Up to 6 workers; _slot() caps how many are in flight (2 in gentle
    // mode, 1 while the server is struggling).
    await Future.wait(List.generate(
        _workPackageParallel.clamp(1, jobs.length), (_) => worker()));
    return totalBytes;
  }

  /// Floor/zone nodes the work-package step asks the server about.
  static List<int> _workPackageEntryNodes(List<CachedEpsNode> cachedNodes) {
    final parentIds = cachedNodes
        .where((n) => n.parentId != null)
        .map((n) => n.parentId!)
        .toSet();
    final leaves = cachedNodes.where((n) => !parentIds.contains(n.id)).toList();
    return (leaves.isNotEmpty ? leaves : cachedNodes)
        .map((n) => n.id)
        .toList();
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
        if (await _halt()) return totalBytes;
        _sub(projectIds.indexOf(projectId), projectIds.length);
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
        if (await _halt()) return totalBytes;
        _sub(projectIds.indexOf(projectId), projectIds.length);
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
        if (await _halt()) return totalBytes;
        _sub(projectIds.indexOf(projectId), projectIds.length);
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
          if (await _halt()) return totalBytes;
          if (alreadyUsedBytes + totalBytes >= maxStorageBytes) return totalBytes;
          try {
            final inspectionId = inspection['id'] as int;
            final activityId = inspection['activityId'] as int;

            // Smart: 3 API calls per inspection — skip when its list entry
            // (status, stages, updatedAt…) is unchanged and already cached.
            final summary = jsonEncode(inspection);
            if (await _blobs.exists(inspectionDetailKey(inspectionId)) &&
                _unchanged(prefs, 'insp_$inspectionId', summary)) {
              _skippedUnchanged++;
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

  /// Resolved URLs of the raised + rectification photos of every cached
  /// quality and EHS site observation.
  Future<List<String>> _observationPhotoUrls() async {
    final projectIds = await _database.selectOnlyDistinctProjectIds();
    final allRaw = <String>[];
    for (final projectId in projectIds) {
      final qualityObs = await _database.getCachedQualitySiteObs(projectId, null);
      final ehsObs = await _database.getCachedEhsSiteObs(projectId, null);
      allRaw
        ..addAll(qualityObs.map((o) => o.rawData))
        ..addAll(ehsObs.map((o) => o.rawData));
    }
    return observationPhotoUrls(allRaw);
  }
  static const maxObservationPhotosPerRun = 600;
  static const maxInspectionPhotosPerRun = 600;

  /// Checklist evidence + incident photo URLs, from what was cached in the
  /// incidents / inspection-detail steps. Read one cached file at a time —
  /// never every inspection detail in memory together.
  Future<List<String>> _inspectionAndIncidentPhotoUrls() async {
    final projectIds = await _database.selectOnlyDistinctProjectIds();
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
    return urlSet.toList();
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
      if (await _halt()) return totalBytes;
      _sub(projectIds.indexOf(projectId), projectIds.length);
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
        if (await _halt()) return totalBytes;
        final listId = u['snagListId'];
        if (listId is! int) continue; // unit not started — nothing to fetch
        final summary = jsonEncode(u);
        if (await cache.hasListDetail(listId) &&
            _unchanged(prefs, 'snag_list_$listId', summary,
                maxAge: const Duration(hours: 6))) {
          _skippedUnchanged++;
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

  /// Snag evidence photo URLs (most useful first, see [snagPhotoUrls]) of
  /// every downloaded unit — for users with snag access only.
  Future<List<String>> _snagPhotoUrls({bool openOnly = false}) async {
    if (!await _userHasSnagAccess()) return const [];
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
    if (openOnly) return tiers[0];
    return [...tiers[0], ...tiers[1], ...tiers[2]];
  }
  /// Emit a [DownloadProgress] event to all current stream listeners.
  ///
  /// The `isClosed` guard prevents a `Bad state: Cannot add event after close`
  /// error if `dispose()` is called while a download is still in progress.
  void _emit(DownloadProgress p) {
    _last = p;
    // Trail for crash reports — one line per step (not per photo).
    final label = p.stepLabel?.replaceAll(RegExp(r'\d+'), '#');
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
    _deferred?.cancel();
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
  ///
  /// Measures what is really on the phone (offline database, saved lists,
  /// saved server answers and the photo cache) — NOT what the last run
  /// fetched. A refresh only downloads changes and adds them to what is
  /// already there, so the last run's size (e.g. 123 KB) is not the
  /// storage used. Falls back to the last run's total if measuring fails.
  static Future<int> cachedStorageBytes() async {
    try {
      final docs = await getApplicationDocumentsDirectory();
      final support = await getApplicationSupportDirectory();
      final cache = await getApplicationCacheDirectory();
      var total = 0;
      for (final name in const [
        'setu_mobile.db',
        'setu_mobile.db-wal',
        'setu_mobile.db-shm',
      ]) {
        final f = File(p.join(docs.path, name));
        if (await f.exists()) total += await f.length();
      }
      total += await OfflineBlobStore.instance.sizeBytes();
      total += await _dirSize(Directory(p.join(support.path, 'offline_http')));
      total += await _dirSize(
          Directory(p.join(cache.path, 'libCachedImageData', 'setu_photos')));
      if (total > 0) return total;
    } catch (_) {}
    final prefs = await SharedPreferences.getInstance();
    return prefs.getInt(prefTotalBytes) ?? 0;
  }

  static Future<int> _dirSize(Directory dir) async {
    var total = 0;
    try {
      if (!await dir.exists()) return 0;
      await for (final e in dir.list(recursive: true, followLinks: false)) {
        if (e is File) total += await e.length();
      }
    } catch (_) {}
    return total;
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
    // …and the saved server answers used for "unchanged since last time".
    await ConditionalGetStore.instance.clear();
    await prefs.remove(prefSummary);
  }
}
