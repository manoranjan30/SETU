import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// The user's "Offline mode" switch.
///
/// On weak site signal every request can hang for 5–15 s before the app
/// falls back to the copy saved on the phone. With offline mode ON the app
/// does not try the network at all: screens open instantly from the
/// offline data, and everything saved goes into the sync queue exactly as
/// it does with no signal. Switching back to online sends the queue.
///
/// Kept across app restarts.
class OfflineMode {
  OfflineMode._();
  static final OfflineMode instance = OfflineMode._();

  static const prefKey = 'setu_offline_mode';

  final ValueNotifier<bool> enabled = ValueNotifier(false);

  bool get isOn => enabled.value;

  /// Read the saved switch (call once at startup).
  Future<void> load() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      enabled.value = prefs.getBool(prefKey) ?? false;
    } catch (_) {}
  }

  Future<void> set(bool on) async {
    enabled.value = on;
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setBool(prefKey, on);
    } catch (_) {}
  }
}

/// Fails every server request immediately while [OfflineMode] is on, as a
/// connection error — so each screen's existing "no signal" path runs at
/// once (offline data, save to sync queue) instead of waiting for timeouts.
///
/// Signing in is still allowed: it is an explicit tap and cannot work
/// offline anyway.
class OfflineModeInterceptor extends Interceptor {
  OfflineModeInterceptor({OfflineMode? mode})
      : _mode = mode ?? OfflineMode.instance;
  final OfflineMode _mode;

  static const message = 'Offline mode is on';

  static bool _allowed(RequestOptions o) => o.path.contains('/auth/login');

  @override
  void onRequest(RequestOptions options, RequestInterceptorHandler handler) {
    if (!_mode.isOn || _allowed(options)) return handler.next(options);
    handler.reject(
      DioException(
        requestOptions: options,
        type: DioExceptionType.connectionError,
        message: message,
      ),
      true, // run the error interceptors → mapped to NetworkException
    );
  }
}
