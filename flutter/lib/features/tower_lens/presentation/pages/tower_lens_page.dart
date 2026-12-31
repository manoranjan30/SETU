import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:setu_mobile/core/api/setu_api_client.dart';
import 'package:setu_mobile/core/widgets/offline_banner.dart';
import 'package:setu_mobile/injection_container.dart';
import 'package:setu_mobile/features/tower_lens/data/models/site_model.dart';
import 'package:setu_mobile/features/tower_lens/data/models/tower_view_mode.dart';
import 'package:setu_mobile/features/tower_lens/data/repositories/tower_progress_repository.dart';
import 'package:setu_mobile/features/tower_lens/presentation/bloc/tower_lens_bloc.dart';
import 'package:setu_mobile/features/tower_lens/presentation/widgets/floor_detail_sheet.dart';
import 'package:setu_mobile/features/tower_lens/presentation/widgets/site_3d_view.dart';
import 'package:setu_mobile/features/tower_lens/presentation/widgets/view_mode_switcher.dart';

/// 3D Tower Progress — the site drawn from Building Line Coordinates, with
/// each floor coloured by progress (same model and colours as the web
/// "Building Progress 3D").
class TowerLensPage extends StatefulWidget {
  final int projectId;
  final String projectName;

  const TowerLensPage({
    super.key,
    required this.projectId,
    required this.projectName,
  });

  @override
  State<TowerLensPage> createState() => _TowerLensPageState();
}

class _TowerLensPageState extends State<TowerLensPage> {
  static const _bg = Color(0xFFEEF6FB);

  /// Tower shown alone; null = whole site.
  int? _towerId;
  SiteSlab? _selected;

  void _openFloor(BuildContext context, SiteSlab slab) {
    setState(() => _selected = slab);
    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
      builder: (sheetCtx) => FloorDetailSheet(
        floor: slab.floor,
        towerName: slab.towerName,
        onDismiss: () => Navigator.pop(sheetCtx),
      ),
    ).whenComplete(() {
      if (mounted) setState(() => _selected = null);
    });
  }

  @override
  Widget build(BuildContext context) {
    return BlocProvider<TowerLensBloc>(
      create: (_) => TowerLensBloc(
        repository: TowerProgressRepository(sl<SetuApiClient>()),
      )..add(LoadTowerLens(widget.projectId)),
      child: BlocBuilder<TowerLensBloc, TowerLensState>(
        builder: (context, state) {
          final loaded = state is TowerLensLoaded ? state : null;
          return Scaffold(
            backgroundColor: _bg,
            appBar: AppBar(
              backgroundColor: const Color(0xFF1E293B),
              foregroundColor: Colors.white,
              elevation: 0,
              title: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Text('3D Tower Progress',
                      style:
                          TextStyle(fontSize: 16, fontWeight: FontWeight.w700)),
                  Text(widget.projectName,
                      style:
                          const TextStyle(fontSize: 12, color: Colors.white70)),
                ],
              ),
              actions: [
                if (loaded?.isFromCache == true)
                  const Padding(
                    padding: EdgeInsets.symmetric(vertical: 12, horizontal: 4),
                    child: OfflineChip(),
                  ),
                if (loaded != null)
                  ViewModeSwitcher(
                    activeMode: loaded.activeMode,
                    onChanged: (m) => context
                        .read<TowerLensBloc>()
                        .add(ChangeTowerViewMode(m)),
                  ),
                IconButton(
                  tooltip: 'Refresh',
                  icon: const Icon(Icons.refresh),
                  onPressed: () => context
                      .read<TowerLensBloc>()
                      .add(RefreshTowerLens(widget.projectId)),
                ),
              ],
            ),
            body: switch (state) {
              final TowerLensLoaded s => _buildLoaded(context, s),
              final TowerLensError s => _buildError(context, s.message),
              _ => const Center(child: CircularProgressIndicator()),
            },
          );
        },
      ),
    );
  }

  Widget _buildError(BuildContext context, String message) => Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            const Icon(Icons.apartment_outlined,
                size: 48, color: Color(0xFF94A3B8)),
            const SizedBox(height: 12),
            Text(message,
                textAlign: TextAlign.center,
                style: const TextStyle(color: Color(0xFF475569))),
            const SizedBox(height: 16),
            FilledButton.icon(
              onPressed: () => context
                  .read<TowerLensBloc>()
                  .add(LoadTowerLens(widget.projectId)),
              icon: const Icon(Icons.refresh),
              label: const Text('Retry'),
            ),
          ]),
        ),
      );

  Widget _buildLoaded(BuildContext context, TowerLensLoaded state) {
    final site = state.site;
    if (site == null || site.isEmpty) {
      return _buildError(context,
          'No towers with floors found for this project.\nSet up towers in Building Line Coordinates on the web.');
    }
    final towers = site.towers.where((t) => t.slabs.isNotEmpty).toList();
    final towerId = towers.any((t) => t.towerId == _towerId) ? _towerId : null;

    return Column(children: [
      // Tower filter: All + each tower with its %.
      SizedBox(
        height: 48,
        child: ListView(
          scrollDirection: Axis.horizontal,
          padding: const EdgeInsets.fromLTRB(12, 8, 12, 4),
          children: [
            _chip('All towers', towerId == null,
                () => setState(() => _towerId = null)),
            for (final t in towers)
              _chip(
                  '${t.towerName} · ${t.progressPct.round()}%',
                  towerId == t.towerId,
                  () => setState(() => _towerId = t.towerId)),
          ],
        ),
      ),
      if (!site.hasRealCoordinates)
        Container(
          width: double.infinity,
          margin: const EdgeInsets.fromLTRB(12, 0, 12, 4),
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
          decoration: BoxDecoration(
            color: const Color(0xFFFFF7ED),
            borderRadius: BorderRadius.circular(8),
            border: Border.all(color: const Color(0xFFFED7AA)),
          ),
          child: const Text(
            'No building coordinates drawn yet — towers are shown as standard blocks. '
            'Draw them in Planning › Building Line Coordinates on the web.',
            style: TextStyle(fontSize: 11, color: Color(0xFF9A3412)),
          ),
        ),
      Expanded(
        child: Site3DView(
          site: site,
          towerId: towerId,
          mode: state.activeMode,
          selected: _selected,
          onSlabTap: (s) {
            if (s != null) _openFloor(context, s);
          },
        ),
      ),
      _Legend(mode: state.activeMode),
    ]);
  }

  Widget _chip(String label, bool active, VoidCallback onTap) => Padding(
        padding: const EdgeInsets.only(right: 8),
        child: ChoiceChip(
          label: Text(label, style: const TextStyle(fontSize: 12)),
          selected: active,
          onSelected: (_) => onTap(),
          visualDensity: VisualDensity.compact,
        ),
      );
}

class _Legend extends StatelessWidget {
  final TowerViewMode mode;
  const _Legend({required this.mode});

  @override
  Widget build(BuildContext context) {
    final items = switch (mode) {
      TowerViewMode.progress => SiteModel.legend,
      TowerViewMode.quality => const [
          ('No data', 0xFFCBD5E1),
          ('Clean', 0xFF22C55E),
          ('Open obs.', 0xFFF59E0B),
          ('Critical', 0xFFEF4444),
        ],
      TowerViewMode.ehs => const [
          ('No data', 0xFFCBD5E1),
          ('Safe', 0xFF22C55E),
          ('Open obs.', 0xFFF97316),
          ('4+ open', 0xFFEF4444),
        ],
    };
    return Container(
      color: Colors.white,
      padding: const EdgeInsets.fromLTRB(12, 8, 12, 10),
      child: SafeArea(
        top: false,
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Wrap(
            spacing: 10,
            runSpacing: 4,
            alignment: WrapAlignment.center,
            children: [
              for (final (label, color) in items)
                Row(mainAxisSize: MainAxisSize.min, children: [
                  Container(
                      width: 12,
                      height: 12,
                      decoration: BoxDecoration(
                          color: Color(color),
                          borderRadius: BorderRadius.circular(3))),
                  const SizedBox(width: 4),
                  Text(label, style: const TextStyle(fontSize: 11)),
                ]),
            ],
          ),
          const SizedBox(height: 4),
          const Text('Drag to rotate · pinch to zoom · tap a floor for details',
              style: TextStyle(fontSize: 10, color: Color(0xFF64748B))),
        ]),
      ),
    );
  }
}
