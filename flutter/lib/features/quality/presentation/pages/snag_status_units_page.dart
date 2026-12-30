import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:setu_mobile/core/api/setu_api_client.dart';
import 'package:setu_mobile/core/utils/natural_sort.dart';
import 'package:setu_mobile/features/quality/data/models/snag_desnag_models.dart';
import 'package:setu_mobile/features/quality/presentation/bloc/snag_desnag_bloc.dart';
import 'package:setu_mobile/features/quality/presentation/pages/snag_unit_workspace_page.dart';
import 'package:setu_mobile/features/quality/presentation/widgets/snag_floor_grid.dart';
import 'package:setu_mobile/injection_container.dart';

/// Opened from a status tile on the Snag / Desnag dashboard ("In Snagging",
/// "Ready for Snagging", …): the flats in that status, arranged Block →
/// Tower → floor-wise grid. Tapping a flat opens its snag list directly.
class SnagStatusUnitsPage extends StatefulWidget {
  final int projectId;
  final String title;
  final Color color;
  final List<SnagUnitSummary> units;

  /// Which flats belong on this page; re-applied after a refresh, so a flat
  /// that moved to another status drops off the list.
  final bool Function(SnagUnitSummary unit) filter;

  const SnagStatusUnitsPage({
    super.key,
    required this.projectId,
    required this.title,
    required this.color,
    required this.units,
    required this.filter,
  });

  @override
  State<SnagStatusUnitsPage> createState() => _SnagStatusUnitsPageState();
}

class _SnagStatusUnitsPageState extends State<SnagStatusUnitsPage> {
  late List<SnagUnitSummary> _units = widget.units.where(widget.filter).toList();

  @override
  Widget build(BuildContext context) {
    // Block → Tower → flats.
    final blocks = <String, Map<String, List<SnagUnitSummary>>>{};
    for (final u in _units) {
      final block = u.blockLabel ?? '';
      blocks.putIfAbsent(block, () => {}).putIfAbsent(u.towerLabel, () => []).add(u);
    }
    final blockNames = blocks.keys.toList()..sort(naturalCompare);
    final expandAll = blockNames.length <= 2;
    final towerCount = blocks.values.fold<int>(0, (a, t) => a + t.length);

    return Scaffold(
      appBar: AppBar(
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(widget.title, style: const TextStyle(fontSize: 15, fontWeight: FontWeight.bold)),
            Text('${_units.length} ${_units.length == 1 ? 'flat' : 'flats'}',
                style: const TextStyle(fontSize: 11, fontWeight: FontWeight.normal)),
          ],
        ),
      ),
      body: _units.isEmpty
          ? const Center(child: Text('No flats in this status.', style: TextStyle(color: Colors.grey)))
          : RefreshIndicator(
              onRefresh: _refresh,
              child: ListView(
                padding: const EdgeInsets.all(12),
                children: [
                  for (final block in blockNames)
                    Card(
                      elevation: 0,
                      margin: const EdgeInsets.only(bottom: 10),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(10),
                        side: BorderSide(color: Colors.grey.shade200),
                      ),
                      clipBehavior: Clip.antiAlias,
                      child: ExpansionTile(
                        // Keys keep each block/tower open or closed across
                        // a pull-to-refresh or coming back from a flat.
                        key: PageStorageKey('snag-block-$block'),
                        initiallyExpanded: expandAll,
                        leading: Icon(Icons.apartment_outlined, color: widget.color),
                        title: Text(block.isEmpty ? 'Towers' : block,
                            style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w700)),
                        subtitle: Text(_countLabel(blocks[block]!),
                            style: TextStyle(fontSize: 11, color: Colors.grey.shade600)),
                        childrenPadding: const EdgeInsets.fromLTRB(8, 0, 8, 6),
                        expandedCrossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          for (final tower in (blocks[block]!.keys.toList()..sort(naturalCompare)))
                            _towerTile(block, tower, blocks[block]![tower]!,
                                expand: towerCount <= 2),
                        ],
                      ),
                    ),
                ],
              ),
            ),
    );
  }

  /// One tower, collapsible on its own: header shows flats/floors and a
  /// colour summary of the flats' status, so towers can be compared
  /// without opening them.
  Widget _towerTile(String block, String tower, List<SnagUnitSummary> units,
      {required bool expand}) {
    final floors = units.map((u) => u.floorId).toSet().length;
    final byStatus = <String, (Color, int)>{};
    for (final u in units) {
      final look = snagOverallLook(u);
      final prev = byStatus[look.status];
      byStatus[look.status] = (look.color, (prev?.$2 ?? 0) + 1);
    }
    return Container(
      margin: const EdgeInsets.only(bottom: 8),
      decoration: BoxDecoration(
        color: Colors.indigo.shade50.withValues(alpha: 0.35),
        borderRadius: BorderRadius.circular(8),
        border: Border.all(color: Colors.indigo.shade100),
      ),
      clipBehavior: Clip.antiAlias,
      child: ExpansionTile(
        key: PageStorageKey('snag-tower-$block-$tower'),
        initiallyExpanded: expand,
        dense: true,
        tilePadding: const EdgeInsets.symmetric(horizontal: 10),
        shape: const Border(),
        collapsedShape: const Border(),
        leading: Icon(Icons.location_city_outlined, size: 20, color: Colors.indigo.shade400),
        title: Text(tower,
            style: TextStyle(fontSize: 13, fontWeight: FontWeight.w700, color: Colors.indigo.shade700)),
        subtitle: Padding(
          padding: const EdgeInsets.only(top: 4),
          child: Wrap(
            spacing: 6,
            runSpacing: 4,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              Text('${units.length} ${units.length == 1 ? 'flat' : 'flats'} · $floors ${floors == 1 ? 'floor' : 'floors'}',
                  style: TextStyle(fontSize: 11, color: Colors.grey.shade700)),
              for (final e in byStatus.entries)
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
                  decoration: BoxDecoration(
                    color: e.value.$1.withValues(alpha: 0.12),
                    borderRadius: BorderRadius.circular(10),
                  ),
                  child: Text('${e.key} ${e.value.$2}',
                      style: TextStyle(fontSize: 10, fontWeight: FontWeight.w600, color: e.value.$1)),
                ),
            ],
          ),
        ),
        childrenPadding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
        expandedCrossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SnagStatusLegend(looks: units.map(snagOverallLook).toList()),
          ...snagFloorGridRows(units: units, look: snagOverallLook, onOpen: _openUnit),
        ],
      ),
    );
  }

  String _countLabel(Map<String, List<SnagUnitSummary>> towers) {
    final flats = towers.values.fold<int>(0, (a, l) => a + l.length);
    return '${towers.length} ${towers.length == 1 ? 'tower' : 'towers'} · $flats ${flats == 1 ? 'flat' : 'flats'}';
  }

  Future<void> _openUnit(SnagUnitSummary unit) async {
    await Navigator.of(context).push(MaterialPageRoute(
      builder: (_) => SnagUnitWorkspacePage(
        projectId: widget.projectId,
        qualityUnitId: unit.qualityUnitId,
        unitLabel: unit.unitLabel,
        towerLabel: unit.towerLabel,
        floorLabel: unit.floorLabel,
        blockLabel: unit.blockLabel,
        snagListId: unit.snagListId,
      ),
    ));
    if (mounted) await _refresh();
  }

  /// Re-reads the flats after a flat was opened (its status may have
  /// changed) and refreshes the dashboard counts behind this page.
  Future<void> _refresh() async {
    try {
      final raw = await sl<SetuApiClient>().getSnagUnits(widget.projectId);
      final fresh = raw.whereType<Map<String, dynamic>>().map(SnagUnitSummary.fromJson).where(widget.filter).toList();
      if (mounted) setState(() => _units = fresh);
    } catch (_) {
      // Offline or slow: keep the list we have.
    }
    if (mounted) {
      try {
        context.read<SnagDesnagBloc>().add(LoadSnagOverview(widget.projectId));
      } catch (_) {}
    }
  }
}
