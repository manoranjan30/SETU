import 'package:flutter/material.dart';
import 'package:setu_mobile/core/usage/module_usage.dart';
import 'package:setu_mobile/features/design/presentation/pages/design_hub_page.dart';
import 'package:setu_mobile/features/ehs/presentation/pages/ehs_main_hub_page.dart';
import 'package:setu_mobile/features/planning/presentation/pages/planning_hub_page.dart';
import 'package:setu_mobile/features/progress/presentation/pages/progress_hub_page.dart';
import 'package:setu_mobile/features/projects/data/models/project_model.dart';
import 'package:setu_mobile/features/quality/presentation/pages/quality_hub_page.dart';

/// Project dashboard "Quick access": the 4 modules this user opens most in
/// THIS project (learned from their own taps, recent use counting more).
/// One tap opens the module directly. Hidden until something has been used.
class QuickAccessModules extends StatelessWidget {
  final Project project;
  const QuickAccessModules({super.key, required this.project});

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<int>(
      valueListenable: ModuleUsage.instance.changes,
      builder: (context, _, __) => FutureBuilder<List<ModuleUse>>(
        future: ModuleUsage.instance.top(4, project.id),
        builder: (context, snap) {
          final uses = snap.data ?? const <ModuleUse>[];
          if (uses.isEmpty) return const SizedBox.shrink();
          return Padding(
            padding: const EdgeInsets.only(bottom: 16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Padding(
                  padding: const EdgeInsets.only(left: 2, bottom: 8),
                  child: Text('QUICK ACCESS',
                      style: TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.w800,
                          color: Colors.grey.shade700,
                          letterSpacing: 0.8)),
                ),
                Row(
                  children: [
                    for (var i = 0; i < 4; i++) ...[
                      if (i > 0) const SizedBox(width: 8),
                      Expanded(
                        child: i < uses.length
                            ? _QuickTile(
                                use: uses[i],
                                onTap: () => _open(context, uses[i]),
                              )
                            : const SizedBox.shrink(),
                      ),
                    ],
                  ],
                ),
              ],
            ),
          );
        },
      ),
    );
  }

  void _open(BuildContext context, ModuleUse u) {
    final Widget hub = switch (u.hub) {
      'quality' => QualityHubPage(projectId: project.id, projectName: project.name),
      'ehs' => EhsMainHubPage(projectId: project.id, projectName: project.name),
      'design' => DesignHubPage(projectId: project.id, projectName: project.name),
      'planning' => PlanningHubPage(project: project),
      _ => ProgressHubPage(project: project),
    };
    ModuleHubScope.openNext(u);
    Navigator.of(context).push(MaterialPageRoute(builder: (_) => hub));
  }
}

class _QuickTile extends StatelessWidget {
  final ModuleUse use;
  final VoidCallback onTap;
  const _QuickTile({required this.use, required this.onTap});

  @override
  Widget build(BuildContext context) {
    final color = Color(use.color);
    return Material(
      color: Colors.white,
      borderRadius: BorderRadius.circular(12),
      child: InkWell(
        borderRadius: BorderRadius.circular(12),
        onTap: onTap,
        child: Container(
          height: 84,
          padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 8),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(12),
            border: Border.all(color: color.withValues(alpha: 0.3)),
          ),
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Icon(quickModuleIcon(use.hub, use.title), color: color, size: 24),
              const SizedBox(height: 6),
              Text(use.title,
                  textAlign: TextAlign.center,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w700, height: 1.15)),
            ],
          ),
        ),
      ),
    );
  }
}

/// Icon for a hub tile (constant icons only — keeps icon tree-shaking).
IconData quickModuleIcon(String hub, String title) => switch (title) {
      'Quality Request' => Icons.task_alt_rounded,
      'Quality Approvals' => Icons.verified_rounded,
      'Checklist Progress' => Icons.dashboard_rounded,
      'Quality Observations' => Icons.remove_red_eye_outlined,
      'Materials Testing' => Icons.science_outlined,
      'Card Approvals' => Icons.fact_check_outlined,
      'Snag / Desnag' => Icons.checklist_rtl_rounded,
      'Progress Reporting' => Icons.timeline_rounded,
      'Progress Approvals' => Icons.fact_check_outlined,
      'Planning' => Icons.calendar_month_outlined,
      '3D Tower Progress' => Icons.apartment_rounded,
      'Labor Register' => Icons.groups_outlined,
      'EHS Observations' => Icons.health_and_safety_outlined,
      'EHS Incidents' => Icons.report_gmailerrorred_outlined,
      'EHS Hub' => Icons.shield_outlined,
      'Design Drawings' => Icons.architecture_outlined,
      'Schedule Viewer' => Icons.view_timeline_outlined,
      'Issue Tracker' => Icons.bug_report_outlined,
      'Task Manager' => Icons.task_outlined,
      'Site Journal' => Icons.menu_book_outlined,
      _ => switch (hub) {
          'quality' => Icons.verified_rounded,
          'ehs' => Icons.health_and_safety_outlined,
          'design' => Icons.architecture_outlined,
          'planning' => Icons.calendar_month_outlined,
          _ => Icons.timeline_rounded,
        },
    };
