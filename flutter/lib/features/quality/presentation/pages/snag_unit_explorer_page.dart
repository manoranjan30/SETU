import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:setu_mobile/core/api/setu_api_client.dart';
import 'package:setu_mobile/core/utils/natural_sort.dart';
import 'package:setu_mobile/features/quality/data/models/snag_desnag_models.dart';
import 'package:setu_mobile/features/quality/presentation/bloc/snag_desnag_bloc.dart';
import 'package:setu_mobile/features/quality/presentation/pages/snag_unit_workspace_page.dart';
import 'package:setu_mobile/features/quality/presentation/widgets/snag_floor_grid.dart';
import 'package:setu_mobile/injection_container.dart';

/// Process-step-first Block > Tower > floor-wise grid of flats over the flat
/// unit list from `GET /snag/:projectId/units`. After a tower is picked,
/// every floor is shown at once as a row of flat tiles (top floor first),
/// so a flat is one tap away instead of floor list → flat list.
///
/// Per the mobile handoff's "Required Mobile Workflow Hierarchy": the
/// configured process steps are the *primary* navigation, not an optional
/// filter layered on top of a unit-first drilldown. Selecting a step never
/// hides units that aren't on that step — every unit still appears at
/// every level, but its status label/color and whether it's tappable are
/// computed *relative to the selected step* via [computeSnagStepUnitStatus].
///
/// Unit cards intentionally show only what [SnagUnitSummary] actually
/// carries (status, current round/step, room count) — not open/rectified/
/// closed item counts, since the bulk units endpoint doesn't return
/// item-level data (see [SnagDesnagDashboardPage]'s doc comment for why).
/// Tapping a unit fetches that one unit's real detail on demand instead.
class SnagUnitExplorerPage extends StatefulWidget {
  final int projectId;
  final List<SnagProcessStep> processSteps;
  final List<SnagUnitSummary> units;

  const SnagUnitExplorerPage({
    super.key,
    required this.projectId,
    required this.processSteps,
    required this.units,
  });

  @override
  State<SnagUnitExplorerPage> createState() => _SnagUnitExplorerPageState();
}

enum _Level { block, tower, floorGrid }

class _SnagUnitExplorerPageState extends State<SnagUnitExplorerPage> {
  /// 0 = "Current status": each flat's real round and status (default —
  /// a flat ready for Snag 3 says so). A step number shows the flats
  /// relative to that step instead.
  static const _current = 0;
  int? _selectedStepSerial = _current;
  int? _selectedBlockId;
  String? _selectedBlockLabel;
  int? _selectedTowerId;
  String? _selectedTowerLabel;

  // A local, refreshable copy of widget.units rather than reading
  // widget.units directly — the dashboard only fetches the units list once
  // (when it first loads), so without this, opening a unit, marking it
  // ready / raising a point / advancing its cycle, then coming back here
  // would keep showing the *stale* pre-action snagListId/overallStatus for
  // that unit — e.g. tapping "Mark Ready" still doing something server-side
  // but the card and the next re-open of that unit both looking exactly
  // like nothing happened. Refetched after every unit visit in _openUnit.
  late List<SnagUnitSummary> _units = widget.units;

  bool get _hasBlocks => _units.any((u) => u.blockId != null);

  _Level get _level {
    if (_hasBlocks && _selectedBlockId == null) return _Level.block;
    if (_selectedTowerId == null) return _Level.tower;
    return _Level.floorGrid;
  }

  void _reset() {
    setState(() {
      _selectedBlockId = null;
      _selectedTowerId = null;
    });
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('Unit Explorer', style: TextStyle(fontSize: 15, fontWeight: FontWeight.bold)),
      ),
      body: Column(
        children: [
          _StepFilterBar(
            steps: widget.processSteps,
            units: _units,
            selectedSerial: _selectedStepSerial,
            onSelected: (serial) => setState(() => _selectedStepSerial = serial),
          ),
          _Breadcrumb(
            blockLabel: _selectedBlockId == null ? null : _selectedBlockLabel,
            towerLabel: _selectedTowerId == null ? null : _selectedTowerLabel,
            onHome: _reset,
            onBlock: () => setState(() => _selectedTowerId = null),
          ),
          const Divider(height: 1),
          Expanded(child: _selectedStepSerial == null ? _buildNoSteps() : _buildLevel(context, _selectedStepSerial!)),
        ],
      ),
    );
  }

  Widget _buildNoSteps() {
    return const Center(
      child: Text('No process steps are configured for this project.', style: TextStyle(color: Colors.grey)),
    );
  }

  Widget _buildLevel(BuildContext context, int selectedStep) {
    switch (_level) {
      case _Level.block:
        final blocks = <int, String>{};
        for (final u in _units) {
          if (u.blockId != null) blocks[u.blockId!] = u.blockLabel ?? 'Block ${u.blockId}';
        }
        return _EntryList(
          entries: blocks.entries.map((e) => (id: e.key, label: e.value)).toList(),
          icon: Icons.apartment_outlined,
          emptyMessage: 'No blocks found.',
          onTap: (id, label) => setState(() {
            _selectedBlockId = id;
            _selectedBlockLabel = label;
          }),
        );

      case _Level.tower:
        final scoped = _units.where((u) => _selectedBlockId == null || u.blockId == _selectedBlockId);
        final towers = <int, String>{};
        for (final u in scoped) {
          towers[u.towerId] = u.towerLabel;
        }
        return _EntryList(
          entries: towers.entries.map((e) => (id: e.key, label: e.value)).toList(),
          icon: Icons.location_city_outlined,
          emptyMessage: 'No towers found.',
          onTap: (id, label) => setState(() {
            _selectedTowerId = id;
            _selectedTowerLabel = label;
          }),
        );

      case _Level.floorGrid:
        // Every floor of the tower at once, each a row of flat tiles —
        // one tap to open a flat instead of floor list → flat list.
        final scoped = _units.where((u) => u.towerId == _selectedTowerId).toList();
        if (scoped.isEmpty) {
          return const Center(child: Text('No units in this tower.', style: TextStyle(color: Colors.grey)));
        }
        SnagTileLook look(SnagUnitSummary u) {
          if (selectedStep == _current) return snagOverallLook(u);
          final status = computeSnagStepUnitStatus(u, selectedStep);
          // A flat that moved past this step: also say where it is now.
          final label = status == SnagStepUnitStatus.stepCompleted
              ? 'Snag $selectedStep done · ${snagOverallLook(u).status}'
              : status.label(selectedStep);
          return (status: label, color: _statusColor(status), enabled: !status.isLocked);
        }
        return ListView(
          padding: const EdgeInsets.all(12),
          children: [
            SnagStatusLegend(looks: scoped.map(look).toList()),
            ...snagFloorGridRows(
              units: scoped,
              look: look,
              onOpen: (u) => _openUnit(context, u),
            ),
          ],
        );
    }
  }

  static Color _statusColor(SnagStepUnitStatus status) => switch (status) {
    SnagStepUnitStatus.notReady => SnagStatusColors.notStarted,
    SnagStepUnitStatus.locked => SnagStatusColors.locked,
    SnagStepUnitStatus.readyForStep => SnagStatusColors.ready,
    SnagStepUnitStatus.open => SnagStatusColors.snagOpen,
    SnagStepUnitStatus.desnagActive => SnagStatusColors.desnag,
    SnagStepUnitStatus.closedNextPending => SnagStatusColors.roundClosed,
    SnagStepUnitStatus.readyRequestPending => SnagStatusColors.waiting,
    SnagStepUnitStatus.stepCompleted => SnagStatusColors.stepDone,
    SnagStepUnitStatus.customerInspectionReady => SnagStatusColors.customerReady,
  };

  Future<void> _openUnit(BuildContext context, SnagUnitSummary unit) async {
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
    // Always refetch on return, whether or not something changed — the
    // workspace may have created a list, raised a point, advanced a cycle,
    // or the unit may have moved on via the web app, none of which this
    // page would otherwise ever find out about. See _units' doc comment.
    if (mounted) await _refreshUnits();
  }

  Future<void> _refreshUnits() async {
    try {
      final raw = await sl<SetuApiClient>().getSnagUnits(widget.projectId);
      final fresh = raw.whereType<Map<String, dynamic>>().map(SnagUnitSummary.fromJson).toList();
      if (mounted) setState(() => _units = fresh);
    } catch (_) {
      // Keep showing the last-known list rather than blocking on a failed
      // background refresh — the user can still act on stale data and will
      // get a fresh view next time they leave and return to a unit.
    }
    // The dashboard this page was pushed from shares this SnagDesnagBloc
    // instance (see snag_desnag_dashboard_page.dart) — re-dispatching here
    // means its stat cards/step chips are also fresh by the time the user
    // navigates back to it, not just this page.
    if (mounted) {
      try {
        context.read<SnagDesnagBloc>().add(LoadSnagOverview(widget.projectId));
      } catch (_) {
        // No SnagDesnagBloc in the ancestor tree — fine, this page's own
        // _units refresh above still stands on its own.
      }
    }
  }
}

class _StepFilterBar extends StatelessWidget {
  final List<SnagProcessStep> steps;
  final List<SnagUnitSummary> units;
  final int? selectedSerial;
  final ValueChanged<int?> onSelected;

  const _StepFilterBar({
    required this.steps,
    required this.units,
    required this.selectedSerial,
    required this.onSelected,
  });

  @override
  Widget build(BuildContext context) {
    final sorted = [...steps]..sort((a, b) => a.workflowSerialNo.compareTo(b.workflowSerialNo));
    final theme = Theme.of(context);
    final currentSelected = selectedSerial == 0;
    return SizedBox(
      height: 62,
      child: ListView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
        children: [
          // Real status of every flat (default view).
          Padding(
            padding: const EdgeInsets.only(right: 8),
            child: InkWell(
              onTap: () => onSelected(0),
              borderRadius: BorderRadius.circular(10),
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                decoration: BoxDecoration(
                  color: currentSelected ? theme.colorScheme.primary.withValues(alpha: 0.1) : Colors.grey.shade100,
                  borderRadius: BorderRadius.circular(10),
                  border: Border.all(color: currentSelected ? theme.colorScheme.primary : Colors.grey.shade300),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text('Current status',
                        style: TextStyle(
                            fontSize: 12,
                            fontWeight: FontWeight.w700,
                            color: currentSelected ? theme.colorScheme.primary : Colors.grey.shade800)),
                    const SizedBox(height: 2),
                    Text('${units.length} flats · actual round',
                        style: TextStyle(fontSize: 9, color: Colors.grey.shade600)),
                  ],
                ),
              ),
            ),
          ),
          for (final s in sorted)
            Padding(
              padding: const EdgeInsets.only(right: 8),
              child: _StepChip(
                step: s,
                units: units,
                selected: selectedSerial == s.workflowSerialNo,
                onTap: () => onSelected(s.workflowSerialNo),
              ),
            ),
        ],
      ),
    );
  }
}

class _StepChip extends StatelessWidget {
  final SnagProcessStep step;
  final List<SnagUnitSummary> units;
  final bool selected;
  final VoidCallback onTap;

  const _StepChip({required this.step, required this.units, required this.selected, required this.onTap});

  @override
  Widget build(BuildContext context) {
    var active = 0, waiting = 0, done = 0;
    for (final u in units) {
      switch (computeSnagStepUnitStatus(u, step.workflowSerialNo).bucket) {
        case SnagStepCounterBucket.active:
          active++;
        case SnagStepCounterBucket.waiting:
          waiting++;
        case SnagStepCounterBucket.done:
          done++;
        case SnagStepCounterBucket.locked:
          break;
      }
    }
    final theme = Theme.of(context);
    return InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(10),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
        decoration: BoxDecoration(
          color: selected ? theme.colorScheme.primary.withValues(alpha: 0.1) : Colors.grey.shade100,
          borderRadius: BorderRadius.circular(10),
          border: Border.all(color: selected ? theme.colorScheme.primary : Colors.grey.shade300),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              step.name,
              style: TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.w700,
                color: selected ? theme.colorScheme.primary : Colors.grey.shade800,
              ),
            ),
            const SizedBox(height: 2),
            Text(
              '$active active • $waiting waiting • $done done',
              style: TextStyle(fontSize: 9, color: Colors.grey.shade600),
            ),
          ],
        ),
      ),
    );
  }
}

class _Breadcrumb extends StatelessWidget {
  final String? blockLabel;
  final String? towerLabel;
  final VoidCallback onHome;
  final VoidCallback onBlock;

  const _Breadcrumb({
    required this.blockLabel,
    required this.towerLabel,
    required this.onHome,
    required this.onBlock,
  });

  @override
  Widget build(BuildContext context) {
    if (blockLabel == null && towerLabel == null) return const SizedBox.shrink();
    final crumbs = <Widget>[
      InkWell(onTap: onHome, child: const Icon(Icons.home_outlined, size: 16)),
    ];
    if (blockLabel != null) {
      crumbs.add(const Icon(Icons.chevron_right, size: 14, color: Colors.grey));
      crumbs.add(InkWell(onTap: onBlock, child: Text(blockLabel!, style: const TextStyle(fontSize: 12))));
    }
    if (towerLabel != null) {
      crumbs.add(const Icon(Icons.chevron_right, size: 14, color: Colors.grey));
      crumbs.add(Text(towerLabel!, style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600)));
    }
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
      child: Wrap(spacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: crumbs),
    );
  }
}

class _EntryList extends StatelessWidget {
  final List<({int id, String label})> entries;
  final IconData icon;
  final String emptyMessage;
  final void Function(int id, String label) onTap;

  const _EntryList({
    required this.entries,
    required this.icon,
    required this.emptyMessage,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    if (entries.isEmpty) {
      return Center(child: Text(emptyMessage, style: const TextStyle(color: Colors.grey)));
    }
    // Natural order: "Tower 2" before "Tower 10".
    final sorted = [...entries]..sort((a, b) => naturalCompare(a.label, b.label));
    return ListView.separated(
      padding: const EdgeInsets.all(12),
      itemCount: sorted.length,
      separatorBuilder: (_, __) => const SizedBox(height: 6),
      itemBuilder: (_, i) => Card(
        elevation: 0,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(8), side: BorderSide(color: Colors.grey.shade200)),
        child: ListTile(
          leading: Icon(icon, color: Colors.indigo),
          title: Text(sorted[i].label, style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600)),
          trailing: const Icon(Icons.chevron_right, size: 18),
          onTap: () => onTap(sorted[i].id, sorted[i].label),
        ),
      ),
    );
  }
}
