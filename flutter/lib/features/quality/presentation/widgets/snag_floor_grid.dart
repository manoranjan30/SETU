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
            final cols = (c.maxWidth / 84).floor().clamp(3, 8);
            return GridView.count(
              shrinkWrap: true,
              physics: const NeverScrollableScrollPhysics(),
              crossAxisCount: cols,
              mainAxisSpacing: 6,
              crossAxisSpacing: 6,
              childAspectRatio: 1.25,
              children: [for (final u in units) _FlatTile(unit: u, look: look(u), onOpen: onOpen)],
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
        color: color.withValues(alpha: 0.10),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(8),
          side: BorderSide(color: color.withValues(alpha: 0.45)),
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
                const SizedBox(height: 2),
                Text(
                  look.status,
                  maxLines: 2,
                  textAlign: TextAlign.center,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 9, height: 1.1, fontWeight: FontWeight.w600, color: color),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Colour + short label for a flat's overall snag status (dashboard tiles).
SnagTileLook snagOverallLook(SnagUnitSummary u) => switch (u.overallStatus) {
  SnagListStatus.unready => (status: 'Not Started', color: Colors.grey.shade600, enabled: true),
  SnagListStatus.readyForSnag => (status: 'Ready · Snag ${u.currentRound}', color: Colors.purple, enabled: true),
  SnagListStatus.snagging => (status: 'Snag ${u.currentRound}', color: Colors.deepOrange, enabled: true),
  SnagListStatus.desnagging => (status: 'De-snag ${u.currentRound}', color: Colors.blue, enabled: true),
  SnagListStatus.released => (status: 'Snag ${u.currentRound} closed', color: Colors.teal, enabled: true),
  SnagListStatus.handoverReady => (status: 'Customer ready', color: Colors.green.shade700, enabled: true),
};
