import 'package:flutter/material.dart';
import 'package:setu_mobile/core/network/network_status.dart';
import 'package:setu_mobile/core/network/offline_mode.dart';
import 'package:setu_mobile/core/sync/connectivity_sync_service.dart';
import 'package:setu_mobile/injection_container.dart';

/// Turns [OfflineMode] on/off with a short confirmation for the user.
/// Going back online sends everything saved while offline.
Future<void> setOfflineMode(BuildContext context, bool on) async {
  await OfflineMode.instance.set(on);
  NetworkStatus.instance.clearNotice();
  if (!context.mounted) return;
  ScaffoldMessenger.maybeOf(context)
    ?..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(
      duration: const Duration(seconds: 3),
      content: Text(on
          ? 'Offline mode — using data saved on this phone. Your entries are kept and sent when you go online.'
          : 'Online — sending anything saved while offline…'),
    ));
  if (!on) {
    try {
      await sl<ConnectivitySyncService>().syncNow();
    } catch (_) {}
  }
}

/// Small "Online / Offline" pill for an app bar. Tap to switch.
class OfflineModeSwitch extends StatelessWidget {
  const OfflineModeSwitch({super.key});

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<bool>(
      valueListenable: OfflineMode.instance.enabled,
      builder: (context, offline, _) {
        final color = offline ? const Color(0xFFB45309) : const Color(0xFF0D8050);
        return Semantics(
          button: true,
          toggled: !offline,
          label: offline ? 'Offline mode. Tap to go online' : 'Online. Tap to use offline mode',
          child: InkWell(
            borderRadius: BorderRadius.circular(20),
            onTap: () => setOfflineMode(context, !offline),
            child: Container(
              padding: const EdgeInsets.fromLTRB(8, 4, 4, 4),
              decoration: BoxDecoration(
                color: color.withValues(alpha: 0.10),
                borderRadius: BorderRadius.circular(20),
                border: Border.all(color: color.withValues(alpha: 0.5)),
              ),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                Icon(offline ? Icons.cloud_off_rounded : Icons.cloud_done_rounded,
                    size: 15, color: color),
                const SizedBox(width: 4),
                Text(offline ? 'Offline' : 'Online',
                    style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: color)),
                const SizedBox(width: 2),
                SizedBox(
                  height: 22,
                  child: FittedBox(
                    child: Switch(
                      value: !offline,
                      activeThumbColor: Colors.white,
                      activeTrackColor: const Color(0xFF0D8050),
                      inactiveThumbColor: Colors.white,
                      inactiveTrackColor: const Color(0xFFB45309),
                      materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                      onChanged: (v) => setOfflineMode(context, !v),
                    ),
                  ),
                ),
              ]),
            ),
          ),
        );
      },
    );
  }
}
