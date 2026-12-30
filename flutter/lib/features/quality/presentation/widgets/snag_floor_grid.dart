import 'package:flutter/material.dart';
import 'package:setu_mobile/core/utils/natural_sort.dart';
import 'package:setu_mobile/features/quality/data/models/snag_desnag_models.dart';

/// How one flat tile looks: a short status text, its colour, and whether it
/// can be opened (a flat that is locked for the selected step cannot).
typedef SnagTileLook = ({String status, Color color, bool enabled});

/// Floor-wise grid of flats: one row per floor (top floor first, like the
/// building elevation) with the flats of that floor as tappable tiles.
/// Returned as a list of widgets so callers can put it inside their own
/// ListView, together with block / tower headings.
List<Widget> snagFloorGridRows({
  required List<SnagUnitSummary> units,
  required SnagTileLook Function(SnagUnitSummary unit) look,
  required void Function(SnagUnitSummary unit) onOpen,
}) {
  final byFloor = <int, List<SnagUnitSummary>>{};
  final floorLabels = <int, String>{};
  for (final u in units) {
    byFloor.putIfAbsent(u.floorId, () => []).add(u);
    floorLabels[u.floorId] = u.floorLabel;
  }
  final floorIds = byFloor.keys.toList()
    ..sort((a, b) => compareFloorLabels(floorLabels[b]!, floorLabels[a]!));

  return [
    for (final id in floorIds)
      _FloorRow(
        floorLabel: floorLabels[id]!,
        units: byFloor[id]!..sort((a, b) => naturalCompare(a.unitLabel, b.unitLabel)),
        look: look,
        onOpen: onOpen,
      ),
  ];
}

class _FloorRow extends StatelessWidget {
  final String floorLabel;
  final List<SnagUnitSummary> units;
  final SnagTileLook Function(SnagUnitSummary) look;
  final void Function(SnagUnitSummary) onOpen;

  const _FloorRow({required this.floorLabel, required this.units, required this.look, required this.onOpen});

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(Icons.layers_outlined, size: 14, color: Colors.grey.shade600),
              const SizedBox(width: 4),
              Text(floorLabel,
                  style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: Colors.grey.shade800)),
              const SizedBox(width: 6),
              Text('${units.length} ${units.length == 1 ? 'flat' : 'flats'}',
                  style: TextStyle(fontSize: 11, color: Colors.grey.shade500)),
            ],
          ),
          const SizedBox(height: 6),
          LayoutBuilder(builder: (context, c) {
            // ~84 px per tile: 4 columns on a typical phone, more on tablets.
            // A plain Wrap, not a GridView: a GridView inside a collapsible
            // tower (ExpansionTile with a PageStorageKey) read the tower's
            // saved open/closed flag as its scroll offset and crashed —
            // the blank screen when a tower was expanded.
            const gap = 6.0;
            final cols = (c.maxWidth / 84).floor().clamp(3, 8);
            final w = ((c.maxWidth - gap * (cols - 1)) / cols).floorToDouble();
            return Wrap(
              spacing: gap,
              runSpacing: gap,
              children: [
                for (final u in units)
                  SizedBox(
                    width: w,
                    // Room for the flat number + a 2-line status pill.
                    height: (w / 1.2).clamp(80, 120).toDouble(),
                    child: _FlatTile(unit: u, look: look(u), onOpen: onOpen),
                  ),
              ],
            );
          }),
        ],
      ),
    );
  }
}

class _FlatTile extends StatelessWidget {
  final SnagUnitSummary unit;
  final SnagTileLook look;
  final void Function(SnagUnitSummary) onOpen;

  const _FlatTile({required this.unit, required this.look, required this.onOpen});

  @override
  Widget build(BuildContext context) {
    final color = look.color;
    return Opacity(
      opacity: look.enabled ? 1 : 0.5,
      child: Material(
        color: color.withValues(alpha: 0.13),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(8),
          side: BorderSide(color: color.withValues(alpha: 0.75), width: 1.3),
        ),
        child: InkWell(
          borderRadius: BorderRadius.circular(8),
          onTap: look.enabled
              ? () => onOpen(unit)
              : () => ScaffoldMessenger.of(context)
                ..hideCurrentSnackBar()
                ..showSnackBar(SnackBar(content: Text('${unit.unitLabel}: ${look.status}'))),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 4),
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Text(
                  unit.unitLabel,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 13, fontWeight: FontWeight.w800, color: Colors.grey.shade900),
                ),
                const SizedBox(height: 3),
                // Solid status pill — each status its own colour.
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 2),
                  decoration: BoxDecoration(
                    color: color,
                    borderRadius: BorderRadius.circular(5),
                  ),
                  child: Text(
                    look.status,
                    maxLines: 2,
                    textAlign: TextAlign.center,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                        fontSize: 8.5, height: 1.1, fontWeight: FontWeight.w700, color: Colors.white),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Status colours — one clearly different colour per flat status.
abstract final class SnagStatusColors {
  static const notStarted = Color(0xFF6B7280); // grey
  static const ready = Color(0xFF7C3AED); // purple
  static const snagOpen = Color(0xFFEA580C); // orange
  static const desnag = Color(0xFF2563EB); // blue
  static const roundClosed = Color(0xFF0D9488); // teal
  static const customerReady = Color(0xFF15803D); // green
  static const waiting = Color(0xFFB45309); // amber
  static const stepDone = Color(0xFF4F46E5); // indigo
  static const locked = Color(0xFF9CA3AF); // light grey
}

/// Colour + short label for a flat's actual current status (its real
/// round, e.g. "Ready for Snag 3" — never relative to another step).
SnagTileLook snagOverallLook(SnagUnitSummary u) {
  final r = u.currentRound;
  if (u.isNotStarted) {
    return (status: 'Not started', color: SnagStatusColors.notStarted, enabled: true);
  }
  return switch (u.overallStatus) {
    SnagListStatus.unready => (status: 'Not started', color: SnagStatusColors.notStarted, enabled: true),
    SnagListStatus.readyForSnag => (status: 'Ready for Snag $r', color: SnagStatusColors.ready, enabled: true),
    SnagListStatus.snagging => (status: 'Snag $r open', color: SnagStatusColors.snagOpen, enabled: true),
    SnagListStatus.desnagging => (status: 'De-snag $r', color: SnagStatusColors.desnag, enabled: true),
    SnagListStatus.released => (status: 'Snag $r closed', color: SnagStatusColors.roundClosed, enabled: true),
    SnagListStatus.handoverReady => (status: 'Customer ready', color: SnagStatusColors.customerReady, enabled: true),
  };
}

/// Colour key for the statuses on screen, with how many flats have each.
class SnagStatusLegend extends StatelessWidget {
  final List<SnagTileLook> looks;
  const SnagStatusLegend({super.key, required this.looks});

  @override
  Widget build(BuildContext context) {
    final counts = <String, (Color, int)>{};
    for (final l in looks) {
      final prev = counts[l.status];
      counts[l.status] = (l.color, (prev?.$2 ?? 0) + 1);
    }
    if (counts.isEmpty) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Wrap(
        spacing: 6,
        runSpacing: 6,
        children: [
          for (final e in counts.entries)
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
              decoration: BoxDecoration(
                color: e.value.$1.withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: e.value.$1.withValues(alpha: 0.6)),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Container(
                    width: 9,
                    height: 9,
                    decoration: BoxDecoration(color: e.value.$1, shape: BoxShape.circle),
                  ),
                  const SizedBox(width: 5),
                  Text('${e.key} · ${e.value.$2}',
                      style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: e.value.$1)),
                ],
              ),
            ),
        ],
      ),
    );
  }
}
