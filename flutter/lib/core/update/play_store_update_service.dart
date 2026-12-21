import 'dart:async';

import 'package:flutter/material.dart';
import 'package:in_app_update/in_app_update.dart';
import 'package:setu_mobile/core/sync/sync_service.dart';
import 'package:setu_mobile/injection_container.dart';

/// Google Play in-app updates for the `playstore` flavor.
///
/// Whenever a newer build is live on the user's Play track (production or the
/// closed-testing track they are enrolled in), the app shows a blocking
/// "Update Required" dialog on launch and on every resume. The user cannot
/// continue on the old version; "Update Now" opens Play's own full-screen
/// update flow, and backing out of it brings the dialog straight back.
///
/// Offline data is safe across the update: Drift/SharedPreferences/app files
/// survive an in-place Play update, so queued items sync after relaunch.
///
/// Notes:
/// - Works only when the app was installed from Google Play. Sideloaded or
///   `flutter run` builds get an error from Play Core, which is ignored.
/// - When there is no connectivity the Play check fails and the user is not
///   blocked — field work offline is never stopped by this gate.
/// - Play caches update availability; after publishing it can take a while
///   (or a visit to the Play Store app) before a device sees the new build.
class PlayStoreUpdateService {
  PlayStoreUpdateService._();

  static bool _running = false;

  /// Checks Play for an update and enforces it.
  ///
  /// [silent] = true for the automatic launch/resume check (no UI unless an
  /// update exists); false for the manual "Check for Update" button.
  static Future<void> checkAndPrompt(BuildContext context,
      {bool silent = true}) async {
    if (_running) return;
    _running = true;
    try {
      await _checkAndPrompt(context, silent: silent);
    } finally {
      _running = false;
    }
  }

  static Future<void> _checkAndPrompt(BuildContext context,
      {required bool silent}) async {
    AppUpdateInfo info;
    try {
      // Timeout: Play Core can hang (Play Store signed out / updating
      // itself). Without it `_running` stayed true forever and no later
      // launch, resume or manual tap could ever check again.
      info = await InAppUpdate.checkForUpdate()
          .timeout(const Duration(seconds: 25));
    } catch (e) {
      debugPrint('[PlayStoreUpdate] check failed (non-fatal): $e');
      if (!silent && context.mounted) {
        final s = e.toString();
        final why = s.contains('APP_NOT_OWNED') || s.contains('(-10)')
            ? 'This copy was not installed from Google Play, so Play cannot update it. Install SETU from the Play Store (testing link) once.'
            : s.contains('API_NOT_AVAILABLE') || s.contains('(-3)')
                ? 'Google Play Store is not available or not signed in on this phone.'
                : e is TimeoutException
                    ? 'Google Play did not respond. Check the internet and try again.'
                    : 'Could not check Google Play for updates. Make sure you are online and the app was installed from Play Store.';
        _snack(context, why);
      }
      return;
    }

    // A flexible update finished downloading earlier — install it now.
    if (info.installStatus == InstallStatus.downloaded) {
      await _safe(InAppUpdate.completeFlexibleUpdate);
      return;
    }

    // An immediate update was started and the app was interrupted — resume it.
    if (info.updateAvailability ==
        UpdateAvailability.developerTriggeredUpdateInProgress) {
      await _safe(InAppUpdate.performImmediateUpdate);
      return;
    }

    if (info.updateAvailability != UpdateAvailability.updateAvailable) {
      if (!silent && context.mounted) {
        _snack(context, "You're on the latest version");
      }
      return;
    }

    if (!context.mounted) return;
    if (!info.immediateUpdateAllowed && !info.flexibleUpdateAllowed) {
      // Play won't run an in-app flow (rare) — inform instead of blocking.
      _snack(context,
          'A new SETU version is available. Please update it from the Google Play Store.');
      return;
    }
    await _enforceUpdate(context, info);
  }

  /// Shows the blocking dialog until the user starts the update.
  static Future<void> _enforceUpdate(
      BuildContext context, AppUpdateInfo info) async {
    int pending = 0;
    try {
      pending = await sl<SyncService>().getPendingSyncCount();
    } catch (_) {}

    while (true) {
      if (!context.mounted) return;
      final proceed = await showDialog<bool>(
        context: context,
        barrierDismissible: false,
        builder: (ctx) => PopScope(
          canPop: false,
          child: AlertDialog(
            shape:
                RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
            title: const Row(
              children: [
                Icon(Icons.system_update_outlined, color: Colors.blue, size: 22),
                SizedBox(width: 8),
                Text('Update Required', style: TextStyle(fontSize: 17)),
              ],
            ),
            content: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'A new version of SETU'
                  '${info.availableVersionCode != null ? ' (build ${info.availableVersionCode})' : ''}'
                  ' is available on Google Play with new features and fixes. '
                  'Please update to continue.',
                  style: const TextStyle(fontSize: 14),
                ),
                if (pending > 0) ...[
                  const SizedBox(height: 10),
                  Text(
                    'Your $pending unsynced item${pending == 1 ? '' : 's'} '
                    'stay safe on this phone and will sync after the update.',
                    style: TextStyle(fontSize: 12, color: Colors.grey.shade700),
                  ),
                ],
              ],
            ),
            actions: [
              ElevatedButton.icon(
                icon: const Icon(Icons.download_outlined, size: 18),
                label: const Text('Update Now'),
                onPressed: () => Navigator.of(ctx).pop(true),
              ),
            ],
          ),
        ),
      );
      if (proceed != true) continue;

      final started = await _startUpdate(info);
      if (started) return;
      // User backed out of Play's screen or it failed — ask again.
    }
  }

  /// Returns true when Play accepted the update (it then restarts the app).
  static Future<bool> _startUpdate(AppUpdateInfo info) async {
    try {
      if (info.immediateUpdateAllowed) {
        final r = await InAppUpdate.performImmediateUpdate();
        return r == AppUpdateResult.success;
      }
      if (info.flexibleUpdateAllowed) {
        final r = await InAppUpdate.startFlexibleUpdate();
        if (r != AppUpdateResult.success) return false;
        await InAppUpdate.completeFlexibleUpdate();
        return true;
      }
    } catch (e) {
      debugPrint('[PlayStoreUpdate] update flow failed: $e');
    }
    return false;
  }

  static Future<void> _safe(Future<dynamic> Function() fn) async {
    try {
      await fn();
    } catch (e) {
      debugPrint('[PlayStoreUpdate] $e');
    }
  }

  static void _snack(BuildContext context, String msg) {
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg)));
  }
}
