import 'package:flutter/material.dart';
import 'package:setu_mobile/core/network/network_status.dart';

/// App-wide strip at the top of the screen that tells the site user why
/// things are slow:
///   - "Network is slow — still loading…" while a screen waits > 4 s;
///   - "Slow network — showing offline data" when a screen gave up after
///     10 s and showed the copy saved on the phone.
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
    return ValueListenableBuilder<NetworkHealth>(
      valueListenable: NetworkStatus.instance.health,
      child: child,
      builder: (context, health, page) {
        final mq = MediaQuery.of(context);
        final visible = health != NetworkHealth.ok;
        final offline = health == NetworkHealth.showingOffline;
        return Column(
          children: [
            AnimatedSize(
              duration: const Duration(milliseconds: 200),
              child: !visible
                  ? const SizedBox(width: double.infinity, height: 0)
                  : Material(
                      color: offline ? const Color(0xFF8D4E00) : const Color(0xFF5D4037),
                      child: Padding(
                        padding: EdgeInsets.fromLTRB(12, mq.padding.top + 4, 12, 6),
                        child: Row(
                          children: [
                            Icon(
                              offline ? Icons.cloud_off_outlined : Icons.network_check,
                              size: 16,
                              color: Colors.white,
                            ),
                            const SizedBox(width: 8),
                            Expanded(
                              child: Text(
                                offline
                                    ? 'Slow network — showing offline data saved on this phone'
                                    : 'Network is slow — still loading…',
                                style: const TextStyle(
                                    color: Colors.white,
                                    fontSize: 12.5,
                                    fontWeight: FontWeight.w500),
                              ),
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
    );
  }
}
