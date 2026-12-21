import 'package:flutter/material.dart';
import 'package:package_info_plus/package_info_plus.dart';

/// "v1.0.7 (46)" — the installed version and build number, read from the
/// platform at runtime (never hard-coded). Renders nothing until loaded.
class AppVersionText extends StatelessWidget {
  final TextStyle? style;
  final String prefix;

  const AppVersionText({super.key, this.style, this.prefix = 'v'});

  static Future<PackageInfo>? _info;

  /// Cached for the whole process — the version can't change while running.
  static Future<PackageInfo> load() => _info ??= PackageInfo.fromPlatform();

  static String format(PackageInfo i) => '${i.version} (${i.buildNumber})';

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<PackageInfo>(
      future: load(),
      builder: (context, snap) {
        final i = snap.data;
        if (i == null) return const SizedBox.shrink();
        return Text(
          '$prefix${format(i)}',
          style: style ??
              Theme.of(context).textTheme.bodySmall?.copyWith(
                    color: Theme.of(context)
                        .colorScheme
                        .onSurface
                        .withValues(alpha: 0.55),
                  ),
        );
      },
    );
  }
}
