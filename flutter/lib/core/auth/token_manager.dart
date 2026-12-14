import 'dart:async';
import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// Outcome of a session renewal attempt.
enum SessionRenewal {
  /// A fresh access token was stored.
  renewed,

  /// Could not reach the server — keep the session, try again later.
  offline,

  /// The server refused (password changed, account disabled, OTP needed,
  /// or no way to renew) — the user must log in again.
  rejected,
}

/// Manages JWT tokens using platform-secure storage (Android Keystore /
/// iOS Keychain via [FlutterSecureStorage]).
///
/// Responsibilities:
/// - Persist access token, refresh token, expiry time, and user ID after login.
/// - Provide a single source of truth for whether the current session is valid.
/// - Expose [updateAccessToken] so that a future token-refresh flow can update
///   only the access token without touching the refresh token.
///
/// The [refreshToken] method is intentionally stubbed — it currently always
/// returns false, causing [AuthService.refreshAuthState] to report an expired
/// session and driving the user back to [LoginPage].  When a real refresh
/// endpoint is implemented, only this method needs to be updated.
class TokenManager {
  final FlutterSecureStorage _secureStorage;

  // Namespaced keys prevent collisions if multiple apps share the keychain.
  static const String _accessTokenKey = 'setu_access_token';
  static const String _refreshTokenKey = 'setu_refresh_token';
  static const String _tokenExpiryKey = 'setu_token_expiry';
  static const String _userIdKey = 'setu_user_id';

  TokenManager(this._secureStorage);

  /// Persists all four token-related values after a successful login.
  ///
  /// [expiresIn] is the server-provided TTL in **seconds**.  The absolute
  /// expiry timestamp is calculated and stored so that expiry checks remain
  /// accurate even if the device clock drifts between app launches.
  Future<void> saveTokens({
    required String accessToken,
    required String refreshToken,
    required int expiresIn, // Token expiry in seconds
    required int userId,
  }) async {
    await _secureStorage.write(key: _accessTokenKey, value: accessToken);
    await _secureStorage.write(key: _refreshTokenKey, value: refreshToken);
    await _secureStorage.write(key: _userIdKey, value: userId.toString());

    // Convert the relative TTL to an absolute ISO-8601 timestamp.
    // Storing as ISO string rather than epoch millis makes it human-readable
    // during debugging and avoids integer overflow on 32-bit platforms.
    final expiryTime = DateTime.now().add(Duration(seconds: expiresIn));
    await _secureStorage.write(key: _tokenExpiryKey, value: expiryTime.toIso8601String());
  }

  /// Retrieves the stored JWT access token, or null if none exists.
  ///
  /// [SetuApiClient] calls this before every request to attach the
  /// Authorization header.
  Future<String?> getAccessToken() async {
    return await _safeRead(_accessTokenKey);
  }

  /// Retrieves the stored JWT refresh token, or null if none exists.
  ///
  /// Currently unused in production — kept for when token refresh is
  /// implemented in [refreshToken].
  Future<String?> getRefreshToken() async {
    return await _safeRead(_refreshTokenKey);
  }

  /// Returns the numeric user ID that was stored at login time.
  ///
  /// Returns null if no user ID has been saved (e.g. before first login).
  /// Stored as a string because [FlutterSecureStorage] only accepts strings;
  /// [int.tryParse] is used here for safe conversion.
  Future<int?> getUserId() async {
    final userIdStr = await _secureStorage.read(key: _userIdKey);
    return userIdStr != null ? int.tryParse(userIdStr) : null;
  }

  /// Returns true if the stored access token has expired (or is missing).
  ///
  /// A 5-minute buffer is applied so that tokens nearing expiry are treated
  /// as expired before the server would actually reject them — this avoids
  /// in-flight requests failing mid-operation when the clock is tight.
  Future<bool> isTokenExpired() async {
    final expiryStr = await _safeRead(_tokenExpiryKey);
    if (expiryStr == null) return true; // No expiry stored → treat as expired

    try {
      final expiry = DateTime.parse(expiryStr);
      // Consider token expired 5 minutes before actual expiry
      return DateTime.now().isAfter(expiry.subtract(const Duration(minutes: 5)));
    } catch (e) {
      // Malformed timestamp — safest to treat as expired and force re-login.
      return true;
    }
  }

  /// Returns true if the user has a valid, non-expired access token.
  ///
  /// This is a purely local check (no network call).  Used on cold start
  /// by [AuthService.isLoggedIn] to decide initial route.
  Future<bool> isLoggedIn() async {
    final accessToken = await getAccessToken();
    if (accessToken == null) return false; // Never logged in, or already cleared

    final isExpired = await isTokenExpired();
    return !isExpired;
  }

  // ── Keep me logged in ─────────────────────────────────────────────────────

  static const String _keepLoggedInKey = 'setu_keep_logged_in';
  static const String _savedUsernameKey = 'setu_saved_username';
  static const String _savedPasswordKey = 'setu_saved_password';
  static const String _cachedUserKey = 'setu_cached_user';

  /// Renews the session (refresh token, or silent re-login with the saved
  /// credentials). Installed by [AuthService], which owns the API client.
  Future<SessionRenewal> Function()? renewer;

  Future<SessionRenewal>? _renewing;

  /// Fires when the session is definitively over (credentials rejected) so
  /// the app can return to the login screen.
  final StreamController<void> _expiredCtrl = StreamController<void>.broadcast();
  Stream<void> get onSessionExpired => _expiredCtrl.stream;

  void notifySessionExpired() {
    if (!_expiredCtrl.isClosed) _expiredCtrl.add(null);
  }

  Future<bool> get keepLoggedIn async =>
      (await _safeRead(_keepLoggedInKey)) == 'true';

  /// Saves the "keep me logged in" choice. The password is only stored
  /// (Android Keystore–encrypted) while the backend issues no refresh token —
  /// see [storePasswordForRenewal].
  Future<void> setKeepLoggedIn({
    required bool keep,
    required String username,
    String? password,
  }) async {
    await _secureStorage.write(key: _keepLoggedInKey, value: keep.toString());
    await _secureStorage.write(key: _savedUsernameKey, value: username);
    if (keep && password != null && password.isNotEmpty) {
      await _secureStorage.write(key: _savedPasswordKey, value: password);
    } else {
      await _secureStorage.delete(key: _savedPasswordKey);
    }
  }

  Future<void> forgetSavedPassword() =>
      _secureStorage.delete(key: _savedPasswordKey);

  Future<String?> getSavedUsername() => _safeRead(_savedUsernameKey);

  Future<({String username, String password})?> getSavedCredentials() async {
    final u = await _safeRead(_savedUsernameKey);
    final p = await _safeRead(_savedPasswordKey);
    if (u == null || u.isEmpty || p == null || p.isEmpty) return null;
    return (username: u, password: p);
  }

  /// Last known user profile — lets the app open straight into the home
  /// screen (even offline) instead of waiting on `/auth/profile`.
  Future<void> cacheUserJson(String json) =>
      _secureStorage.write(key: _cachedUserKey, value: json);

  Future<String?> getCachedUserJson() => _safeRead(_cachedUserKey);

  /// True when a session exists that should be resumed on app start: a
  /// valid token, or an expired one with "keep me logged in" on (it is
  /// renewed silently on the first request that needs it).
  Future<bool> hasResumableSession() async {
    if (await getAccessToken() == null) return false;
    if (!await isTokenExpired()) return true;
    return keepLoggedIn;
  }

  /// Obtains a new access token. Concurrent callers (several requests
  /// hitting 401 together) share one renewal instead of logging in N times.
  Future<SessionRenewal> renewSession() {
    final running = _renewing;
    if (running != null) return running;
    final fn = renewer;
    if (fn == null) return Future.value(SessionRenewal.rejected);
    final f = fn().whenComplete(() => _renewing = null);
    _renewing = f;
    return f;
  }

  /// Backwards-compatible wrapper: true only when a new token was obtained.
  Future<bool> refreshToken() async =>
      (await renewSession()) == SessionRenewal.renewed;

  Future<String?> _safeRead(String key) async {
    try {
      return await _secureStorage.read(key: key);
    } catch (_) {
      return null;
    }
  }

  /// Deletes the session tokens. "Keep me logged in" credentials are kept
  /// unless [includeSavedLogin] — an explicit logout passes true.
  Future<void> clearTokens({bool includeSavedLogin = false}) async {
    await _secureStorage.delete(key: _accessTokenKey);
    await _secureStorage.delete(key: _refreshTokenKey);
    await _secureStorage.delete(key: _tokenExpiryKey);
    await _secureStorage.delete(key: _userIdKey);
    if (includeSavedLogin) {
      await _secureStorage.delete(key: _savedPasswordKey);
      await _secureStorage.delete(key: _keepLoggedInKey);
      await _secureStorage.delete(key: _cachedUserKey);
    }
  }

  /// Seconds until the JWT's own `exp` claim, or null if it can't be read.
  /// The backend sends no `expires_in`, so this is the only accurate source
  /// (the old 8 h fallback logged users out while the token had 16 h left).
  static int? secondsUntilJwtExpiry(String jwt) {
    try {
      final parts = jwt.split('.');
      if (parts.length != 3) return null;
      final payload = jsonDecode(
              utf8.decode(base64Url.decode(base64Url.normalize(parts[1]))))
          as Map<String, dynamic>;
      final exp = payload['exp'];
      if (exp is! num) return null;
      final expiry =
          DateTime.fromMillisecondsSinceEpoch(exp.toInt() * 1000);
      return expiry.difference(DateTime.now()).inSeconds;
    } catch (_) {
      return null;
    }
  }

  /// Replaces the access token and its expiry after a successful token refresh.
  ///
  /// Does NOT overwrite the refresh token — that should only change if the
  /// server issues a rotating refresh token as part of the refresh response.
  Future<void> updateAccessToken({
    required String accessToken,
    required int expiresIn,
  }) async {
    await _secureStorage.write(key: _accessTokenKey, value: accessToken);

    // Recalculate and persist the new absolute expiry timestamp.
    final expiryTime = DateTime.now().add(Duration(seconds: expiresIn));
    await _secureStorage.write(key: _tokenExpiryKey, value: expiryTime.toIso8601String());
  }
}
