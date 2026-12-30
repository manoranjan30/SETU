import 'package:flutter/material.dart';
import 'package:setu_mobile/core/network/network_status.dart';
import 'package:setu_mobile/core/network/offline_mode.dart';
import 'package:setu_mobile/shared/widgets/offline_mode_switch.dart';

/// App-wide strip at the top of the screen that tells the site user why
/// things are slow, and lets them switch to offline mode:
///   - "Offline mode — using data saved on this phone  [Go online]" while
///     the user's Offline switch is on (always shown, so it is never
///     forgotten);
///   - "Network is slow — still loading…  [Use offline]" while a screen
///     waits > 4 s;
///   - "Slow network — showing offline data  [Use offline]" when a screen
///     gave up after 10 s and showed the copy saved on the phone.
///
/// Wraps the whole app (MaterialApp.builder). The widget tree has the same
/// shape whether the strip is shown or not, so showing it never rebuilds
/// (or resets) the screens below; when visible it takes the status-bar
/// inset itself so the page is pushed down, not covered.
class NetworkHealthBanner extends StatelessWidget {
  final Widget child;
  const NetworkHealthBanner({super.key, required this.child});

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<bool>(
      valueListenable: OfflineMode.instance.enabled,
      child: child,
      builder: (context, offlineMode, page) => ValueListenableBuilder<NetworkHealth>(
        valueListenable: NetworkStatus.instance.health,
        child: page,
        builder: (context, health, page) {
          final mq = MediaQuery.of(context);
          final visible = offlineMode || health != NetworkHealth.ok;
          final showingOffline = health == NetworkHealth.showingOffline;
          final (Color bg, IconData icon, String text, String action) = offlineMode
              ? (
                  const Color(0xFFB45309),
                  Icons.cloud_off_rounded,
                  'Offline mode — using data saved on this phone',
                  'Go online',
                )
              : showingOffline
                  ? (
                      const Color(0xFF8D4E00),
                      Icons.cloud_off_outlined,
                      'Slow network — showing offline data',
                      'Use offline',
                    )
                  : (
                      const Color(0xFF5D4037),
                      Icons.network_check,
                      'Network is slow — still loading…',
                      'Use offline',
                    );
          return Column(
            children: [
              AnimatedSize(
                duration: const Duration(milliseconds: 200),
                child: !visible
                    ? const SizedBox(width: double.infinity, height: 0)
                    : Material(
                        color: bg,
                        child: Padding(
                          padding: EdgeInsets.fromLTRB(12, mq.padding.top + 2, 4, 2),
                          child: Row(
                            children: [
                              Icon(icon, size: 16, color: Colors.white),
                              const SizedBox(width: 8),
                              Expanded(
                                child: Text(
                                  text,
                                  style: const TextStyle(
                                      color: Colors.white,
                                      fontSize: 12.5,
                                      fontWeight: FontWeight.w500),
                                ),
                              ),
                              TextButton(
                                style: TextButton.styleFrom(
                                  foregroundColor: Colors.white,
                                  backgroundColor: Colors.white.withValues(alpha: 0.18),
                                  visualDensity: VisualDensity.compact,
                                  padding: const EdgeInsets.symmetric(horizontal: 10),
                                  textStyle: const TextStyle(
                                      fontSize: 12, fontWeight: FontWeight.w700),
                                ),
                                onPressed: () => setOfflineMode(context, !offlineMode),
                                child: Text(action),
                              ),
                            ],
                          ),
                        ),
                      ),
              ),
              Expanded(
                child: MediaQuery(
                  data: visible ? mq.copyWith(padding: mq.padding.copyWith(top: 0)) : mq,
                  child: page!,
                ),
              ),
            ],
          );
        },
      ),
    );
  }
}
