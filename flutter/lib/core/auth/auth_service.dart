import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:setu_mobile/core/usage/module_usage.dart';
import 'package:setu_mobile/core/api/setu_api_client.dart';
import 'package:setu_mobile/core/auth/token_manager.dart';
import 'package:setu_mobile/features/auth/data/models/user_model.dart';

/// Thrown when the backend requires OTP verification before issuing a JWT.
/// Carry the challenge details so the bloc can emit the right state.
class OtpRequiredException implements Exception {
  final String challengeId;
  final String deliveryChannel;
  final String destinationMasked;
  final String expiresAt;
  final int expiresInSeconds;

  const OtpRequiredException({
    required this.challengeId,
    required this.deliveryChannel,
    required this.destinationMasked,
    required this.expiresAt,
    required this.expiresInSeconds,
  });
}

/// Orchestrates login, logout, and session checking for the SETU app.
///
/// This service sits between the API layer and the token storage layer:
/// it calls [SetuApiClient] to authenticate with the backend, then
/// delegates all token persistence to [TokenManager]. BLoCs and UI
/// should interact with [AuthBloc] rather than calling this service
/// directly — [AuthBloc] owns the observable auth state.
class AuthService {
  final SetuApiClient _apiClient;
  final TokenManager _tokenManager;

  AuthService(this._apiClient, this._tokenManager) {
    _tokenManager.renewer = _renewSession;
  }

  /// Seconds the stored session should be considered valid: the server's
  /// `expires_in` if sent, else the JWT's own `exp`, else 24 h (the
  /// backend's configured lifetime).
  int _ttlFor(String accessToken, int? expiresIn) =>
      expiresIn ?? TokenManager.secondsUntilJwtExpiry(accessToken) ?? 86400;

  /// Persists a login/refresh response. Returns the user if it was included.
  Future<User?> _storeSession(Map<String, dynamic> response) async {
    final accessToken = response['access_token'] as String?;
    if (accessToken == null) {
      throw Exception('Invalid login response: missing access token');
    }
    final userJson = response['user'] as Map<String, dynamic>?;
    final existingRefresh = await _tokenManager.getRefreshToken();
    await _tokenManager.saveTokens(
      accessToken: accessToken,
      // A refresh response may omit the refresh token (no rotation) — keep
      // the one we have rather than wiping it.
      refreshToken:
          response['refresh_token'] as String? ?? existingRefresh ?? '',
      expiresIn: _ttlFor(accessToken, response['expires_in'] as int?),
      userId: userJson?['id'] as int? ??
          await _tokenManager.getUserId() ??
          0,
    );
    if (userJson == null) return null;
    final user = User.fromJson(userJson);
    await _cacheUser(user);
    return user;
  }

  Future<void> _cacheUser(User user) async {
    try {
      await _tokenManager.cacheUserJson(jsonEncode(user.toJson()));
    } catch (_) {}
  }

  /// The last profile seen on this device, or null.
  Future<User?> getCachedUser() async {
    try {
      final raw = await _tokenManager.getCachedUserJson();
      if (raw == null) return null;
      return User.fromJson(jsonDecode(raw) as Map<String, dynamic>);
    } catch (_) {
      return null;
    }
  }

  /// True when the app should open straight into the home screen.
  Future<bool> hasResumableSession() => _tokenManager.hasResumableSession();

  /// Renews an expired session without user interaction:
  /// 1. refresh token (once the backend issues them), else
  /// 2. silent re-login with the "keep me logged in" credentials.
  Future<SessionRenewal> _renewSession() async {
    final refresh = await _tokenManager.getRefreshToken();
    if (refresh != null && refresh.isNotEmpty) {
      try {
        await _storeSession(await _apiClient.refreshSession(refresh));
        return SessionRenewal.renewed;
      } on DioException catch (e) {
        if (e.response == null) return SessionRenewal.offline;
        final code = e.response!.statusCode ?? 0;
        if (code >= 500) return SessionRenewal.offline;
        // 401/400/404 (endpoint not deployed yet) → fall through to re-login.
      } catch (_) {}
    }

    if (!await _tokenManager.keepLoggedIn) return SessionRenewal.rejected;
    final creds = await _tokenManager.getSavedCredentials();
    if (creds == null) return SessionRenewal.rejected;
    try {
      final response = await _apiClient.login(
        username: creds.username,
        password: creds.password,
        rememberMe: true,
      );
      // An account with OTP enabled can't be renewed silently.
      if (response['otpRequired'] == true) return SessionRenewal.rejected;
      await _storeSession(response);
      return SessionRenewal.renewed;
    } on DioException catch (e) {
      if (e.response == null) return SessionRenewal.offline;
      final code = e.response!.statusCode ?? 0;
      if (code >= 500) return SessionRenewal.offline;
      // Wrong password now (changed on web) — stop retrying it.
      await _tokenManager.forgetSavedPassword();
      return SessionRenewal.rejected;
    } catch (_) {
      return SessionRenewal.offline;
    }
  }

  /// Authenticates the user against the SETU backend.
  ///
  /// On success, tokens are persisted via [TokenManager] and the
  /// resulting [User] object is returned so [AuthBloc] can emit
  /// [AuthAuthenticated].  The user data may arrive inline in the
  /// login response (fast path) or require a second `/profile` call
  /// if the backend omits it (fallback path).
  ///
  /// [keepLoggedIn] keeps the session across app restarts and token expiry.
  ///
  /// Throws on network error, bad credentials, or a response that
  /// is missing the access token.
  Future<User> login({
    required String username,
    required String password,
    bool keepLoggedIn = true,
  }) async {
    try {
      if (kDebugMode) debugPrint('[AuthService] Starting login for: $username');

      final response = await _apiClient.login(
        username: username,
        password: password,
        rememberMe: keepLoggedIn,
      );

      // Credentials were accepted (token issued, or OTP requested) — save the
      // "keep me logged in" choice. Done before the OTP throw so an OTP
      // login finished in [verifyOtp] keeps it too.
      await _tokenManager.setKeepLoggedIn(
        keep: keepLoggedIn,
        username: username,
        password: password,
      );
      // Note: never log the raw response here — it carries the plaintext
      // access/refresh tokens, which must not end up in device logs even
      // in debug builds (logcat capture, bug-report attachments, etc.).

      // Parse the response
      // OTP challenge — server wants a second factor before issuing a token.
      if (response['otpRequired'] == true) {
        throw OtpRequiredException(
          challengeId: response['challengeId'] as String? ?? '',
          deliveryChannel: response['deliveryChannel'] as String? ?? 'EMAIL',
          destinationMasked: response['destinationMasked'] as String? ?? '',
          expiresAt: response['expiresAt'] as String? ?? '',
          expiresInSeconds: response['expiresInSeconds'] as int? ?? 300,
        );
      }

      // Saves tokens (expiry from the JWT itself) and caches the user.
      final user = await _storeSession(response);
      await _afterLoginSaveChoice(response);
      if (kDebugMode) debugPrint('[AuthService] Tokens saved successfully');

      // Fast path: user data came inline. Fallback: dedicated profile call.
      return user ?? await getProfile();
    } catch (e) {
      if (kDebugMode) debugPrint('[AuthService] Login error: $e');
      rethrow;
    }
  }

  /// Completes an OTP challenge and returns the authenticated [User].
  /// Saves tokens exactly like a successful password login.
  Future<User> verifyOtp({
    required String challengeId,
    required String otp,
  }) async {
    final response = await _apiClient.verifyOtp(
      challengeId: challengeId,
      otp: otp,
    );

    if (response['access_token'] == null) {
      throw Exception('OTP verification failed: missing access token');
    }
    final user = await _storeSession(response);
    await _afterLoginSaveChoice(response);
    return user ?? await getProfile();
  }

  /// Once the backend issues refresh tokens, the saved password is no
  /// longer needed for "keep me logged in" — drop it from the device.
  Future<void> _afterLoginSaveChoice(Map<String, dynamic> response) async {
    final refresh = response['refresh_token'] as String?;
    if (refresh != null && refresh.isNotEmpty) {
      await _tokenManager.forgetSavedPassword();
    }
  }

  /// Fetches the profile of the currently authenticated user.
  ///
  /// Used as a fallback during login and on app resume to refresh
  /// user data (e.g. updated permissions). The result is cached so the
  /// next app start can open offline.
  Future<User> getProfile() async {
    final response = await _apiClient.getProfile();
    final user = User.fromJson(response);
    await _cacheUser(user);
    return user;
  }

  /// Returns true if a non-expired access token exists in secure storage.
  ///
  /// Does NOT validate the token against the server — it only checks
  /// the locally stored expiry timestamp.  Used by [AuthBloc] on startup
  /// to decide whether to show [LoginPage] or [ProjectsListPage].
  Future<bool> isLoggedIn() async {
    return await _tokenManager.isLoggedIn();
  }

  /// Clears all stored tokens, effectively logging the user out locally.
  ///
  /// Does not call a server-side logout endpoint (no such endpoint exists
  /// in the current API).  After this call, [isLoggedIn] will return false
  /// and [SetuApiClient] will have no token to attach to requests.
  Future<void> logout() async {
    // Explicit logout also forgets "keep me logged in" and the saved login.
    await _tokenManager.clearTokens(includeSavedLogin: true);
    // Home "Quick access" tiles are personal — the next user starts fresh.
    await ModuleUsage.instance.clear();
  }

  /// Username to prefill on the login screen.
  Future<String?> getSavedUsername() => _tokenManager.getSavedUsername();

  /// Fires when the session can no longer be renewed (credentials rejected).
  Stream<void> get onSessionExpired => _tokenManager.onSessionExpired;

  /// Returns the numeric user ID stored at login time, or null if not set.
  ///
  /// Useful for feature blocs that need to scope data to the current user
  /// without going through the full [AuthBloc] state.
  Future<int?> getCurrentUserId() async {
    return await _tokenManager.getUserId();
  }

  /// Checks whether the current session is still valid and attempts a
  /// silent token refresh if it has expired.
  ///
  /// Returns true if the user remains authenticated after this call.
  /// Returns false if both the access token is expired AND the refresh
  /// attempt fails — callers should trigger a re-login in that case.
  ///
  /// Note: [TokenManager.refreshToken] is currently stubbed and always
  /// returns false, so any expired session will require re-login.
  Future<bool> refreshAuthState() async {
    final isLoggedIn = await _tokenManager.isLoggedIn();
    if (!isLoggedIn) {
      // Token is expired or missing — attempt a silent refresh before
      // forcing the user back to the login screen.
      final refreshed = await _tokenManager.refreshToken();
      return refreshed;
    }
    return true;
  }
}
