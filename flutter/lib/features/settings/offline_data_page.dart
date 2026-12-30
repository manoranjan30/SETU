import 'package:intl/intl.dart';
import 'dart:async';
import 'package:flutter/material.dart';
import 'package:setu_mobile/core/diagnostics/crash_reporter.dart';
import 'package:setu_mobile/core/sync/background_download_service.dart';
import 'package:setu_mobile/injection_container.dart';

/// Settings page for offline data management.
///
/// Shows live download progress (percent, MB of ~MB, speed, time left) with
/// Pause / Resume / Stop / Restart, storage usage, the last run's summary
/// and the auto-download toggle. The download itself runs in
/// [BackgroundDownloadService] (a foreground service) — leaving this page
/// does not stop it; coming back shows where it is.
class OfflineDataPage extends StatefulWidget {
  const OfflineDataPage({super.key});

  @override
  State<OfflineDataPage> createState() => _OfflineDataPageState();
}

class _OfflineDataPageState extends State<OfflineDataPage> {
  late final BackgroundDownloadService _svc;
  StreamSubscription<DownloadProgress>? _progressSub;

  bool _autoEnabled = true;
  int _bytesUsed = 0;
  DateTime? _lastSync;
  DownloadSummary? _summary;
  DownloadProgress? _p;
  bool _busy = false; // a button action in progress

  static const _maxBytes = BackgroundDownloadService.maxStorageBytes;

  @override
  void initState() {
    super.initState();
    _svc = sl<BackgroundDownloadService>();
    // Show the run in progress immediately (page reopened mid-download).
    _p = _svc.lastProgress;
    _load();
    _progressSub = _svc.progress.listen((p) {
      if (!mounted) return;
      final finished = !p.isActive && (_p?.isActive ?? false);
      setState(() => _p = p);
      if (finished) _load();
    });
  }

  Future<void> _load() async {
    final auto = await BackgroundDownloadService.isAutoDownloadEnabled();
    final bytes = await BackgroundDownloadService.cachedStorageBytes();
    final last = await BackgroundDownloadService.lastSyncTime();
    final summary = await BackgroundDownloadService.lastSummary();
    if (mounted) {
      setState(() {
        _autoEnabled = auto;
        _bytesUsed = bytes;
        _lastSync = last;
        _summary = summary;
      });
    }
  }

  @override
  void dispose() {
    _progressSub?.cancel();
    super.dispose();
  }

  String _fmt(int bytes) => BackgroundDownloadService.formatBytes(bytes);

  String _ago(DateTime? t) => offlineWhen(t);

  Future<void> _act(Future<void> Function() action) async {
    if (_busy) return;
    setState(() => _busy = true);
    try {
      // Don't await a whole download here — start it and return.
      unawaited(action().catchError((Object e) {
        if (mounted) {
          ScaffoldMessenger.of(context)
              .showSnackBar(SnackBar(content: Text('Download problem: $e')));
        }
      }));
      await Future<void>.delayed(const Duration(milliseconds: 400));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _toggleAuto(bool val) async {
    await BackgroundDownloadService.setAutoDownload(val);
    if (mounted) setState(() => _autoEnabled = val);
  }

  Future<void> _confirmStop() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Stop the download?'),
        content: const Text(
            'Everything downloaded so far stays on the phone. '
            'Download again later to continue from there.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Keep going')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Stop')),
        ],
      ),
    );
    if (ok == true) await _act(_svc.stop);
  }

  Future<void> _clearCache() async {
    final confirm = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Clear offline data?'),
        content: const Text(
            'This removes the saved offline data on this phone. The next download '
            'will fetch everything again.'),
        actions: [
          TextButton(
              onPressed: () => Navigator.pop(ctx, false),
              child: const Text('Cancel')),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, true),
            style: FilledButton.styleFrom(
                backgroundColor: Colors.red.shade700),
            child: const Text('Clear'),
          ),
        ],
      ),
    );
    if (confirm == true) {
      await BackgroundDownloadService.clearStorageCounter();
      await _load();
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final pct = (_bytesUsed / _maxBytes).clamp(0.0, 1.0);
    final p = _p;
    final active = p?.isActive ?? false;

    return Scaffold(
      appBar: AppBar(title: const Text('Offline Data')),
      body: RefreshIndicator(
        onRefresh: _load,
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            if (active)
              _ProgressCard(
                p: p!,
                busy: _busy,
                onPause: () => _act(_svc.pause),
                onResume: () => _act(_svc.resume),
                onStop: _confirmStop,
                onRestart: () => _act(_svc.restart),
              )
            else
              _ResultCard(p: p, summary: _summary, ago: _ago),

            const SizedBox(height: 12),

            if (!active) ...[
              FilledButton.icon(
                onPressed: _busy ? null : () => _act(_svc.downloadNow),
                icon: const Icon(Icons.download_outlined),
                label: Text(p?.status == DownloadStatus.stopped ||
                        p?.status == DownloadStatus.error
                    ? 'Continue Download'
                    : 'Download Now'),
                style: FilledButton.styleFrom(
                  minimumSize: const Size(double.infinity, 48),
                ),
              ),
              const SizedBox(height: 4),
              Text(
                'Only new or changed data is downloaded — anything already on the phone is skipped.',
                textAlign: TextAlign.center,
                style: theme.textTheme.bodySmall?.copyWith(
                    color: theme.colorScheme.onSurface.withValues(alpha: 0.6)),
              ),
              const SizedBox(height: 12),
            ],

            // ---- Storage card ----
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('Storage Used on this phone',
                        style: theme.textTheme.titleSmall
                            ?.copyWith(fontWeight: FontWeight.bold)),
                    const SizedBox(height: 12),
                    Row(
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Text(_fmt(_bytesUsed),
                            style: theme.textTheme.headlineSmall
                                ?.copyWith(fontWeight: FontWeight.bold)),
                        Text('of ${_fmt(_maxBytes)}',
                            style: theme.textTheme.bodySmall?.copyWith(
                                color: theme.colorScheme.onSurface
                                    .withValues(alpha: 0.6))),
                      ],
                    ),
                    const SizedBox(height: 8),
                    ClipRRect(
                      borderRadius: BorderRadius.circular(4),
                      child: LinearProgressIndicator(
                        value: pct,
                        minHeight: 8,
                        backgroundColor:
                            theme.colorScheme.onSurface.withValues(alpha: 0.1),
                        valueColor: AlwaysStoppedAnimation<Color>(
                          pct > 0.8
                              ? Colors.orange.shade700
                              : theme.colorScheme.primary,
                        ),
                      ),
                    ),
                    const SizedBox(height: 8),
                    Text(
                      'Last full download: ${_ago(_lastSync)}',
                      style: theme.textTheme.bodySmall?.copyWith(
                          color: theme.colorScheme.onSurface
                              .withValues(alpha: 0.6)),
                    ),
                  ],
                ),
              ),
            ),

            const SizedBox(height: 8),

            // ---- Auto download toggle ----
            Card(
              child: SwitchListTile(
                title: const Text('Auto-download on WiFi'),
                subtitle: const Text(
                    'Refresh offline data automatically every 6 hours when connected to WiFi'),
                value: _autoEnabled,
                onChanged: active ? null : _toggleAuto,
              ),
            ),

            const SizedBox(height: 8),

            // ---- Clear cache ----
            OutlinedButton.icon(
              onPressed: active ? null : _clearCache,
              icon: Icon(Icons.delete_outline, color: Colors.red.shade700),
              label: Text('Clear Offline Data',
                  style: TextStyle(color: Colors.red.shade700)),
              style: OutlinedButton.styleFrom(
                side: BorderSide(color: Colors.red.shade300),
                minimumSize: const Size(double.infinity, 48),
              ),
            ),

            const SizedBox(height: 8),

            // ---- Crash / diagnostic report ----
            OutlinedButton.icon(
              onPressed: () async {
                try {
                  await CrashReporter.instance.shareReport();
                } catch (e) {
                  if (context.mounted) {
                    ScaffoldMessenger.of(context).showSnackBar(
                      SnackBar(content: Text('Could not create report: $e')),
                    );
                  }
                }
              },
              icon: const Icon(Icons.bug_report_outlined),
              label: const Text('Send Crash / Diagnostic Report'),
              style: OutlinedButton.styleFrom(
                minimumSize: const Size(double.infinity, 48),
              ),
            ),

            const SizedBox(height: 24),

            // ---- Info section ----
            Text('How offline data works',
                style: theme.textTheme.titleSmall
                    ?.copyWith(fontWeight: FontWeight.bold)),
            const SizedBox(height: 8),
            const _InfoRow(
              icon: Icons.notifications_active_outlined,
              text:
                  'The download keeps running when you leave this screen or switch apps — '
                  'its progress is shown in the notification bar.',
            ),
            const _InfoRow(
              icon: Icons.published_with_changes_outlined,
              text:
                  'Only new or changed data is downloaded. Lists that have not changed '
                  'on the server are skipped.',
            ),
            const _InfoRow(
              icon: Icons.photo_size_select_large_outlined,
              text:
                  'Photos are compressed on the phone to save space; they stay clear on screen.',
            ),
            const _InfoRow(
              icon: Icons.schedule_outlined,
              text: 'Automatic downloads run outside busy hours (8:30–11 AM and 2–6 PM) and on Wi-Fi, '
                  'so the server stays fast for everyone. During the day only open snag photos are fetched; '
                  'the rest follow in the evening. "Download Now" works any time.',
            ),
            const _InfoRow(
              icon: Icons.storage_outlined,
              text: 'Up to 500 MB is kept on your phone. When it is full, the oldest photos are removed to make room for the latest — lists and your unsynced work are never removed.',
            ),
            const _InfoRow(
              icon: Icons.wifi_outlined,
              text:
                  'Data downloads automatically on WiFi every 6 hours. Use "Download Now" for an immediate refresh.',
            ),
          ],
        ),
      ),
    );
  }
}

/// Live progress of a running (or paused) download.
class _ProgressCard extends StatelessWidget {
  final DownloadProgress p;
  final bool busy;
  final VoidCallback onPause;
  final VoidCallback onResume;
  final VoidCallback onStop;
  final VoidCallback onRestart;

  const _ProgressCard({
    required this.p,
    required this.busy,
    required this.onPause,
    required this.onResume,
    required this.onStop,
    required this.onRestart,
  });

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final paused = p.status == DownloadStatus.paused;
    final percent = p.percent;
    final muted = theme.textTheme.bodySmall
        ?.copyWith(color: theme.colorScheme.onSurface.withValues(alpha: 0.65));

    final sizeLine = p.totalBytesEstimate != null
        ? '${BackgroundDownloadService.formatBytes(p.bytesUsed)} of '
            '~${BackgroundDownloadService.formatBytes(p.totalBytesEstimate!)}'
        : '${BackgroundDownloadService.formatBytes(p.bytesUsed)} downloaded';
    final speedLine = [
      if (!paused && p.bytesPerSecond > 0)
        '${BackgroundDownloadService.formatBytes(p.bytesPerSecond.round())}/s',
      if (!paused && p.eta != null && p.eta! > Duration.zero)
        '${BackgroundDownloadService.formatDuration(p.eta!)} left',
    ].join(' · ');

    return Card(
      color: theme.colorScheme.primaryContainer,
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(paused ? Icons.pause_circle_outline : Icons.downloading_outlined),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    paused ? 'Download paused' : 'Downloading offline data',
                    style: theme.textTheme.titleSmall
                        ?.copyWith(fontWeight: FontWeight.bold),
                  ),
                ),
                Text(
                  percent == null ? '' : '${(percent * 100).floor()}%',
                  style: theme.textTheme.headlineSmall
                      ?.copyWith(fontWeight: FontWeight.bold),
                ),
              ],
            ),
            const SizedBox(height: 10),
            ClipRRect(
              borderRadius: BorderRadius.circular(4),
              child: LinearProgressIndicator(value: percent, minHeight: 8),
            ),
            const SizedBox(height: 10),
            Text(sizeLine, style: theme.textTheme.bodyMedium),
            if (speedLine.isNotEmpty) ...[
              const SizedBox(height: 2),
              Text(speedLine, style: theme.textTheme.bodyMedium),
            ],
            const SizedBox(height: 6),
            Text(p.stepLabel ?? 'Checking for updates…', style: muted),
            if (p.unchangedCount > 0)
              Text('${p.unchangedCount} unchanged lists skipped', style: muted),
            if (!paused) ...[
              const SizedBox(height: 4),
              Text('You can leave this screen — the download continues.', style: muted),
            ],
            const SizedBox(height: 12),
            Row(
              children: [
                Expanded(
                  child: paused
                      ? FilledButton.icon(
                          onPressed: busy ? null : onResume,
                          icon: const Icon(Icons.play_arrow),
                          label: const Text('Resume'),
                        )
                      : FilledButton.tonalIcon(
                          onPressed: busy || p.status == DownloadStatus.starting
                              ? null
                              : onPause,
                          icon: const Icon(Icons.pause),
                          label: const Text('Pause'),
                        ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed: busy ? null : onStop,
                    icon: const Icon(Icons.stop),
                    label: const Text('Stop'),
                  ),
                ),
              ],
            ),
            Align(
              alignment: Alignment.centerRight,
              child: TextButton.icon(
                onPressed: busy ? null : onRestart,
                icon: const Icon(Icons.restart_alt, size: 18),
                label: const Text('Restart download'),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// Result of the last run (or nothing yet).
class _ResultCard extends StatelessWidget {
  final DownloadProgress? p;
  final DownloadSummary? summary;
  final String Function(DateTime?) ago;

  const _ResultCard({required this.p, required this.summary, required this.ago});

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final s = summary;
    final status = p?.status;
    final (IconData icon, Color color, String title) = switch (status) {
      DownloadStatus.error => (Icons.error_outline, Colors.red.shade700, 'Download failed'),
      DownloadStatus.stopped => (Icons.stop_circle_outlined, Colors.orange.shade800, 'Download stopped'),
      DownloadStatus.capReached => (Icons.storage, Colors.orange.shade800, 'Storage full'),
      _ when s?.stopped == true => (Icons.stop_circle_outlined, Colors.orange.shade800, 'Last download was stopped'),
      _ when s != null => (Icons.check_circle_outline, Colors.green.shade700, 'Offline data is ready'),
      _ => (Icons.cloud_download_outlined, theme.colorScheme.primary, 'No offline data downloaded yet'),
    };
    final lines = <String>[
      if (status == DownloadStatus.error && p?.errorMessage != null) p!.errorMessage!,
      if (status == DownloadStatus.done && p?.stepLabel != null) p!.stepLabel!,
      if (s != null)
        'Downloaded ${ago(s.finishedAt)} · ${BackgroundDownloadService.formatBytes(s.bytes)} new'
            '${s.photos > 0 ? ' · ${s.photos} photos' : ''}'
            '${s.seconds > 0 ? ' · ${BackgroundDownloadService.formatDuration(Duration(seconds: s.seconds))}' : ''}',
      if (s != null && s.unchanged > 0) '${s.unchanged} unchanged lists were skipped',
      if (status == DownloadStatus.stopped || status == DownloadStatus.error || s?.stopped == true)
        'What was downloaded is saved. Continue to fetch the rest.',
    ];
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Icon(icon, color: color),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(title,
                      style: theme.textTheme.titleSmall
                          ?.copyWith(fontWeight: FontWeight.bold)),
                  for (final l in lines) ...[
                    const SizedBox(height: 4),
                    Text(l,
                        style: theme.textTheme.bodySmall?.copyWith(
                            color: theme.colorScheme.onSurface.withValues(alpha: 0.7))),
                  ],
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _InfoRow extends StatelessWidget {
  final IconData icon;
  final String text;
  const _InfoRow({required this.icon, required this.text});

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon,
              size: 18,
              color: theme.colorScheme.onSurface.withValues(alpha: 0.5)),
          const SizedBox(width: 10),
          Expanded(
            child: Text(text,
                style: theme.textTheme.bodySmall?.copyWith(
                    color:
                        theme.colorScheme.onSurface.withValues(alpha: 0.7))),
          ),
        ],
      ),
    );
  }
}

/// When offline data was downloaded: the clock time plus how long ago,
/// e.g. "Today, 10:52 AM (3 min ago)", "Yesterday, 6:05 PM (16 h ago)",
/// "28 Dec, 9:10 AM (2 d ago)".
String offlineWhen(DateTime? t, {DateTime? now}) {
  if (t == null) return 'Never';
  now ??= DateTime.now();
  final diff = now.difference(t);
  final rel = diff.inMinutes < 1
      ? 'just now'
      : diff.inHours < 1
          ? '${diff.inMinutes} min ago'
          : diff.inDays < 1
              ? '${diff.inHours} h ago'
              : '${diff.inDays} d ago';
  final today = DateTime(now.year, now.month, now.day);
  final day = DateTime(t.year, t.month, t.day);
  final days = today.difference(day).inDays;
  final time = DateFormat('h:mm a').format(t);
  final date = days == 0
      ? 'Today'
      : days == 1
          ? 'Yesterday'
          : DateFormat(t.year == now.year ? 'd MMM' : 'd MMM yyyy').format(t);
  return '$date, $time ($rel)';
}
