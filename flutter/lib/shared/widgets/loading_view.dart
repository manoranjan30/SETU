import 'package:flutter/material.dart';
import 'package:setu_mobile/core/theme/app_colors.dart';
import 'package:setu_mobile/shared/widgets/shimmer_list.dart';

/// Shared loading state.
///
/// Where there is room (a page body) it shows a **skeleton** — grey
/// placeholder cards shimmering where the content will appear — so a slow
/// site network feels like "content is coming" rather than a frozen
/// spinner. In small spaces (a card, a sheet header, unbounded height) it
/// falls back to a compact branded spinner with an optional [message].
class LoadingView extends StatelessWidget {
  final String? message;

  /// Force the compact spinner even when there is room.
  final bool spinner;

  const LoadingView({super.key, this.message, this.spinner = false});

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(builder: (context, c) {
      final roomy = !spinner &&
          c.hasBoundedHeight &&
          c.maxHeight >= 240 &&
          c.hasBoundedWidth &&
          c.maxWidth >= 240;
      if (roomy) {
        final count = (c.maxHeight / 112).floor().clamp(2, 8);
        return Stack(
          children: [
            ShimmerList(itemCount: count),
            if (message != null)
              Positioned(
                left: 0,
                right: 0,
                bottom: 16,
                child: Center(
                  child: Text(message!,
                      style: TextStyle(color: Colors.grey.shade600, fontSize: 12)),
                ),
              ),
          ],
        );
      }
      return Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const SizedBox(
              width: 32,
              height: 32,
              child: CircularProgressIndicator(strokeWidth: 3, color: AppColors.primary),
            ),
            if (message != null) ...[
              const SizedBox(height: 12),
              Text(message!, style: TextStyle(color: Colors.grey.shade600, fontSize: 12)),
            ],
          ],
        ),
      );
    });
  }
}
