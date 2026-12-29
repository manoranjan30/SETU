import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:setu_mobile/core/api/setu_api_client.dart';
import 'package:setu_mobile/core/auth/permission_service.dart';
import 'package:setu_mobile/features/ehs/data/ehs_registers.dart';
import 'package:setu_mobile/features/ehs/data/models/ehs_dashboard_models.dart';
import 'package:setu_mobile/features/ehs/presentation/bloc/ehs_dashboard_bloc.dart';
import 'package:setu_mobile/features/ehs/presentation/pages/ehs_register_view.dart';
import 'package:setu_mobile/injection_container.dart';
import 'package:setu_mobile/shared/widgets/empty_state_view.dart';
import 'package:setu_mobile/shared/widgets/loading_view.dart';

/// EHS Hub: Overview KPIs plus the registers (Performance, Manhours,
/// Inspections, Training, Legal, Machinery, Incident Register, Vehicles,
/// Competency). Each tab is shown only when the user may view it; Add /
/// Edit / Delete follow the user's create / update / delete permissions —
/// the same codes the backend checks.
class EhsHubPage extends StatelessWidget {
  final int projectId;
  final String projectName;

  /// Open on this register (e.g. 'manhours') instead of the first tab.
  final String? initialRegister;

  const EhsHubPage({
    super.key,
    required this.projectId,
    required this.projectName,
    this.initialRegister,
  });

  /// Registers this user may view, with their access.
  static List<(EhsRegister, EhsAccess)> visibleRegisters(PermissionService ps) => [
        for (final r in ehsRegisters)
          if (r.access(ps.can).canRead) (r, r.access(ps.can)),
      ];

  @override
  Widget build(BuildContext context) {
    final ps = PermissionService.of(context);
    final showOverview = ps.canReadEhsDashboard;
    final registers = visibleRegisters(ps);

    final tabs = <Tab>[
      if (showOverview) const Tab(text: 'Overview'),
      for (final (r, _) in registers) Tab(text: r.title),
    ];
    final views = <Widget>[
      if (showOverview)
        BlocProvider(
          create: (_) => EhsDashboardBloc(apiClient: sl<SetuApiClient>())
            ..add(LoadEhsDashboard(projectId)),
          child: _OverviewTab(projectId: projectId),
        ),
      for (final (r, a) in registers)
        EhsRegisterView(projectId: projectId, register: r, access: a),
    ];

    final initial = initialRegister == null
        ? 0
        : (registers.indexWhere((e) => e.$1.id == initialRegister) +
                (showOverview ? 1 : 0))
            .clamp(0, tabs.isEmpty ? 0 : tabs.length - 1);

    final title = Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const Text('EHS Hub', style: TextStyle(fontSize: 15, fontWeight: FontWeight.bold)),
        Text(projectName, style: const TextStyle(fontSize: 11, fontWeight: FontWeight.normal)),
      ],
    );

    if (tabs.isEmpty) {
      return Scaffold(appBar: AppBar(title: title), body: EmptyStateView.noAccess());
    }

    return DefaultTabController(
      length: tabs.length,
      initialIndex: initial,
      child: Scaffold(
        appBar: AppBar(
          title: title,
          bottom: TabBar(isScrollable: true, tabAlignment: TabAlignment.start, tabs: tabs),
        ),
        body: TabBarView(children: views),
      ),
    );
  }
}

// ============================================================
// Tab: Overview (read-only KPI summary)
// ============================================================

class _OverviewTab extends StatelessWidget {
  final int projectId;
  const _OverviewTab({required this.projectId});

  @override
  Widget build(BuildContext context) {
    return BlocBuilder<EhsDashboardBloc, EhsDashboardState>(
      builder: (context, state) {
        void reload() => context.read<EhsDashboardBloc>().add(LoadEhsDashboard(projectId));
        if (state is EhsDashboardLoading || state is EhsDashboardInitial) {
          return const LoadingView();
        }
        final s = state is EhsDashboardLoaded ? state.summary : null;
        if (s == null) {
          return _Message(
            text: state is EhsDashboardError ? state.message : 'No summary data',
            onRetry: reload,
          );
        }
        // Derive a 0-100% compliance figure from the {total, expired,
        // expiringSoon, valid} blocks the backend returns.
        double pct(EhsComplianceStats c) => c.total == 0 ? 100 : (c.valid / c.total) * 100;

        return RefreshIndicator(
          onRefresh: () async => reload(),
          child: ListView(
            padding: const EdgeInsets.all(16),
            children: [
              const _SectionTitle('Safety KPIs'),
              const SizedBox(height: 8),
              _grid([
                _KpiCard(label: 'Total Incidents', value: '${s.incidents.total}',
                    color: s.incidents.total > 0 ? Colors.red.shade700 : Colors.green.shade700,
                    icon: Icons.warning_amber_outlined),
                _KpiCard(label: 'Near Misses', value: '${s.incidents.nearMiss}',
                    color: Colors.orange.shade700, icon: Icons.remove_circle_outline),
                _KpiCard(label: 'Pending Inspections', value: '${s.inspections.pending}',
                    color: Colors.blue.shade700, icon: Icons.fact_check_outlined),
                _KpiCard(label: 'Cumulative Manpower', value: s.cumulativeManpower.toStringAsFixed(0),
                    color: Colors.indigo.shade700, icon: Icons.groups_outlined),
              ]),
              const SizedBox(height: 16),
              const _SectionTitle('Compliance'),
              const SizedBox(height: 8),
              _ComplianceBar(label: 'Legal (${s.legal.valid}/${s.legal.total} valid)', percent: pct(s.legal)),
              const SizedBox(height: 8),
              _ComplianceBar(
                  label: 'Machinery (${s.machinery.valid}/${s.machinery.total} valid)', percent: pct(s.machinery)),
              const SizedBox(height: 8),
              _ComplianceBar(
                  label: 'Vehicles (${s.vehicle.valid}/${s.vehicle.total} valid)', percent: pct(s.vehicle)),
              const SizedBox(height: 8),
              _ComplianceBar(
                  label: 'Competency (${s.competency.valid}/${s.competency.total} valid)',
                  percent: pct(s.competency)),
              const SizedBox(height: 16),
              const _SectionTitle('Manhours & Training'),
              const SizedBox(height: 8),
              _grid([
                _KpiCard(label: 'Cumulative Safe Manhours', value: s.cumulativeSafeManhours.toStringAsFixed(0),
                    color: Colors.teal.shade700, icon: Icons.access_time_outlined),
                _KpiCard(label: 'Training Sessions', value: '${s.training.total}',
                    color: Colors.purple.shade700, icon: Icons.school_outlined),
              ]),
            ],
          ),
        );
      },
    );
  }

  Widget _grid(List<Widget> children) => GridView.count(
        crossAxisCount: 2,
        shrinkWrap: true,
        physics: const NeverScrollableScrollPhysics(),
        mainAxisSpacing: 8,
        crossAxisSpacing: 8,
        childAspectRatio: 1.6,
        children: children,
      );
}

class _Message extends StatelessWidget {
  final String text;
  final VoidCallback onRetry;
  const _Message({required this.text, required this.onRetry});

  @override
  Widget build(BuildContext context) => Center(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Icon(Icons.cloud_off_outlined, size: 48, color: Colors.grey.shade400),
          const SizedBox(height: 12),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 32),
            child: Text(text, textAlign: TextAlign.center, style: TextStyle(color: Colors.grey.shade700)),
          ),
          const SizedBox(height: 12),
          TextButton.icon(onPressed: onRetry, icon: const Icon(Icons.refresh, size: 16), label: const Text('Retry')),
        ]),
      );
}

class _SectionTitle extends StatelessWidget {
  final String text;
  const _SectionTitle(this.text);

  @override
  Widget build(BuildContext context) =>
      Text(text, style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w700));
}

class _KpiCard extends StatelessWidget {
  final String label;
  final String value;
  final Color color;
  final IconData icon;

  const _KpiCard({required this.label, required this.value, required this.color, required this.icon});

  @override
  Widget build(BuildContext context) {
    return Card(
      elevation: 0,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(8),
        side: BorderSide(color: Colors.grey.shade200),
      ),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Row(children: [
              Icon(icon, size: 16, color: color),
              const SizedBox(width: 6),
              Expanded(
                child: Text(label,
                    style: TextStyle(fontSize: 11, color: Colors.grey.shade600),
                    maxLines: 1, overflow: TextOverflow.ellipsis),
              ),
            ]),
            Text(value, style: TextStyle(fontSize: 22, fontWeight: FontWeight.w800, color: color)),
          ],
        ),
      ),
    );
  }
}

class _ComplianceBar extends StatelessWidget {
  final String label;
  final double percent;
  const _ComplianceBar({required this.label, required this.percent});

  @override
  Widget build(BuildContext context) {
    final p = percent.clamp(0.0, 100.0);
    final color = p >= 80 ? Colors.green.shade600 : p >= 50 ? Colors.orange.shade600 : Colors.red.shade600;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Text(label, style: const TextStyle(fontSize: 12)),
            Text('${p.toStringAsFixed(0)}%',
                style: TextStyle(fontSize: 12, fontWeight: FontWeight.w700, color: color)),
          ],
        ),
        const SizedBox(height: 4),
        ClipRRect(
          borderRadius: BorderRadius.circular(4),
          child: LinearProgressIndicator(
            value: p / 100,
            minHeight: 8,
            backgroundColor: Colors.grey.shade200,
            valueColor: AlwaysStoppedAnimation<Color>(color),
          ),
        ),
      ],
    );
  }
}
