import 'package:flutter/material.dart';
import 'package:setu_mobile/core/diagnostics/crash_reporter.dart';

/// "SETU closed unexpectedly — send report?" shown once on the launch after
/// a crash. Sending opens the share sheet with the report file.
class CrashReportPrompt {
  CrashReportPrompt._();
  static bool _shownThisSession = false;

  static Future<void> maybeShow(BuildContext context) async {
    if (_shownThisSession) return;
    if (!await CrashReporter.instance.hasUnreportedCrash()) return;
    if (!context.mounted) return;
    _shownThisSession = true;
    await showDialog<void>(
      context: context,
      builder: (ctx) => AlertDialog(
        icon: const Icon(Icons.bug_report_outlined),
        title: const Text('SETU closed unexpectedly'),
        content: const Text(
          'A crash report was saved on this phone. Please send it to the SETU '
          'app team so the problem can be fixed.\n\n'
          'It contains app and phone details and the error — no passwords '
          'or project photos.',
        ),
        actions: [
          TextButton(
            onPressed: () async {
              Navigator.of(ctx).pop();
              await CrashReporter.instance.markAllReported();
            },
            child: const Text('Not now'),
          ),
          FilledButton.icon(
            icon: const Icon(Icons.send_outlined, size: 18),
            label: const Text('Send report'),
            onPressed: () async {
              Navigator.of(ctx).pop();
              try {
                await CrashReporter.instance.shareReport();
              } catch (_) {}
            },
          ),
        ],
      ),
    );
  }
}
