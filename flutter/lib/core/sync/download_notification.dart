import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';

/// Progress notification for the offline download, shown as an Android
/// *foreground service* while it runs.
///
/// The foreground service is what keeps the download going after the user
/// leaves the screen or switches to another app — without it Android
/// freezes a backgrounded app within seconds and the download stalls.
///
/// Every call is best effort: notifications being off (or the plugin not
/// initialised yet) must never break the download itself.
class DownloadNotification {
  DownloadNotification._();
  static final DownloadNotification instance = DownloadNotification._();

  static const _id = 7701;
  static const _channelId = 'setu_offline_download';
  static const _channelName = 'Offline data download';

  final FlutterLocalNotificationsPlugin _plugin = FlutterLocalNotificationsPlugin();
  bool _channelReady = false;
  bool _serviceRunning = false;
  DateTime _lastUpdate = DateTime.fromMillisecondsSinceEpoch(0);

  AndroidFlutterLocalNotificationsPlugin? get _android => Platform.isAndroid
      ? _plugin.resolvePlatformSpecificImplementation<
          AndroidFlutterLocalNotificationsPlugin>()
      : null;

  Future<void> _ensureChannel() async {
    if (_channelReady) return;
    await _android?.createNotificationChannel(const AndroidNotificationChannel(
      _channelId,
      _channelName,
      description: 'Progress of the offline data download',
      importance: Importance.low, // silent, no heads-up
      playSound: false,
      enableVibration: false,
      showBadge: false,
    ));
    _channelReady = true;
  }

  AndroidNotificationDetails _details({
    int? percent,
    bool ongoing = true,
    bool indeterminate = false,
  }) =>
      AndroidNotificationDetails(
        _channelId,
        _channelName,
        importance: Importance.low,
        priority: Priority.low,
        ongoing: ongoing,
        autoCancel: !ongoing,
        onlyAlertOnce: true,
        playSound: false,
        enableVibration: false,
        showProgress: ongoing,
        maxProgress: 100,
        progress: percent ?? 0,
        indeterminate: ongoing && (indeterminate || percent == null),
        icon: '@mipmap/ic_launcher',
        category: AndroidNotificationCategory.progress,
      );

  /// Starts the foreground service with an initial notification.
  Future<void> start(String text) async {
    try {
      await _ensureChannel();
      await _android?.startForegroundService(
        _id,
        'Downloading offline data',
        text,
        notificationDetails: _details(indeterminate: true),
        startType: AndroidServiceStartType.startNotSticky,
        foregroundServiceTypes: {
          AndroidServiceForegroundType.foregroundServiceTypeDataSync,
        },
      );
      _serviceRunning = true;
    } catch (e) {
      debugPrint('DownloadNotification.start failed: $e');
    }
  }

  /// Updates the progress line (throttled to once a second).
  Future<void> update(String title, String text, {int? percent}) async {
    final now = DateTime.now();
    if (now.difference(_lastUpdate) < const Duration(seconds: 1)) return;
    _lastUpdate = now;
    try {
      await _ensureChannel();
      await _plugin.show(_id, title, text,
          NotificationDetails(android: _details(percent: percent)));
    } catch (_) {}
  }

  /// Stops the service and leaves a dismissible summary ([text] null =
  /// remove the notification entirely).
  Future<void> finish(String title, String? text) async {
    try {
      if (_serviceRunning) {
        await _android?.stopForegroundService();
        _serviceRunning = false;
      }
      if (text == null) {
        await _plugin.cancel(_id);
      } else {
        await _ensureChannel();
        await _plugin.show(_id, title, text,
            NotificationDetails(android: _details(ongoing: false)));
      }
    } catch (_) {}
  }
}
