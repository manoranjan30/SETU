import 'package:flutter/material.dart';
import 'package:setu_mobile/core/theme/app_colors.dart';
import 'package:setu_mobile/features/progress/data/boq_rate_book.dart';
import 'package:setu_mobile/features/projects/data/models/project_model.dart';

/// How much of an activity's work has been entered in progress entry.
///
/// **By value** (when BOQ rates are known, see [BoqRateBook]): each BOQ line
/// is worth planned qty × rate, so
/// - [approved]: approved value ÷ total value
/// - [updated]:  (approved + pending approval) value ÷ total value
///
/// Without rates each BOQ line counts equally (lines can have different
/// units, so quantities are never added across lines). Activities without
/// BOQ lines use the activity's own % complete. All values are fractions 0–1.
class ActivityUpdateStats {
  final double approved;
  final double updated;

  /// Total / approved / updated value (₹). 0 when rates are unknown.
  final double totalValue;
  final double approvedValue;
  final double updatedValue;

  const ActivityUpdateStats({
    required this.approved,
    required this.updated,
    this.totalValue = 0,
    this.approvedValue = 0,
    this.updatedValue = 0,
  });

  /// True when the % is weighted by value (rates known).
  bool get byValue => totalValue > 0;

  double get pending => (updated - approved).clamp(0.0, 1.0);
  double get remaining => (1 - updated).clamp(0.0, 1.0);
  bool get isFullyUpdated => updated >= 0.999;

  /// [rateOf] defaults to the loaded project's [BoqRateBook].
  factory ActivityUpdateStats.of(Activity a,
      {double? Function(int boqItemId)? rateOf}) {
    final rate = rateOf ?? BoqRateBook.instance.rateFor;
    final lines = a.plans.where((p) => p.plannedQuantity > 0).toList();
    if (lines.isEmpty) {
      final p = a.progress.clamp(0.0, 1.0);
      return ActivityUpdateStats(approved: p, updated: p);
    }

    // Value-weighted when every line has a rate.
    final rates = [for (final p in lines) rate(p.boqItemId)];
    if (rates.every((r) => r != null && r > 0)) {
      var total = 0.0, appr = 0.0, upd = 0.0;
      for (var i = 0; i < lines.length; i++) {
        final p = lines[i];
        final r = rates[i]!;
        total += p.plannedQuantity * r;
        appr += p.approvedQty.clamp(0.0, p.plannedQuantity) * r;
        upd += (p.approvedQty + p.pendingQty).clamp(0.0, p.plannedQuantity) * r;
      }
      if (total > 0) {
        return ActivityUpdateStats(
          approved: (appr / total).clamp(0.0, 1.0),
          updated: (upd / total).clamp(0.0, 1.0),
          totalValue: total,
          approvedValue: appr,
          updatedValue: upd,
        );
      }
    }

    var approved = 0.0;
    var updated = 0.0;
    for (final p in lines) {
      approved += (p.approvedQty / p.plannedQuantity).clamp(0.0, 1.0);
      updated += ((p.approvedQty + p.pendingQty) / p.plannedQuantity)
          .clamp(0.0, 1.0);
    }
    return ActivityUpdateStats(
      approved: approved / lines.length,
      updated: updated / lines.length,
    );
  }

  /// Rolled up over several activities (block / tower / floor / WBS group).
  ///
  /// When any activity has a value, % = completed value ÷ total value over
  /// the activities that have one (so a big-ticket activity weighs more).
  /// Otherwise each activity counts equally.
  /// Returns the stats plus how many activities are not fully updated yet.
  static (ActivityUpdateStats, int pendingCount) rollUp(
      Iterable<Activity> activities,
      {double? Function(int boqItemId)? rateOf}) {
    var n = 0;
    var approved = 0.0;
    var updated = 0.0;
    var pending = 0;
    var total = 0.0, apprV = 0.0, updV = 0.0;
    for (final a in activities) {
      final s = ActivityUpdateStats.of(a, rateOf: rateOf);
      n++;
      approved += s.approved;
      updated += s.updated;
      if (!s.isFullyUpdated) pending++;
      if (s.byValue) {
        total += s.totalValue;
        apprV += s.approvedValue;
        updV += s.updatedValue;
      }
    }
    if (n == 0) {
      return (const ActivityUpdateStats(approved: 0, updated: 0), 0);
    }
    if (total > 0) {
      return (
        ActivityUpdateStats(
          approved: (apprV / total).clamp(0.0, 1.0),
          updated: (updV / total).clamp(0.0, 1.0),
          totalValue: total,
          approvedValue: apprV,
          updatedValue: updV,
        ),
        pending,
      );
    }
    return (
      ActivityUpdateStats(approved: approved / n, updated: updated / n),
      pending,
    );
  }

  static String pct(double f) => '${(f * 100).round()}%';

  /// Compact Indian-style money: ₹950, ₹12.4K, ₹3.2L, ₹1.05Cr.
  static String money(double v) {
    final a = v.abs();
    String f(double x) =>
        x >= 100 ? x.toStringAsFixed(0) : x >= 10 ? x.toStringAsFixed(1) : x.toStringAsFixed(2);
    if (a >= 1e7) return '₹${f(v / 1e7)}Cr';
    if (a >= 1e5) return '₹${f(v / 1e5)}L';
    if (a >= 1e3) return '₹${f(v / 1e3)}K';
    return '₹${v.toStringAsFixed(0)}';
  }
}

/// Block / tower / floor progress line: bar + "45% complete · ₹1.2Cr of
/// ₹2.6Cr". Shows nothing when there is no data for the node yet.
class NodeProgressLine extends StatelessWidget {
  final ActivityUpdateStats stats;
  final int activityCount;
  const NodeProgressLine(
      {super.key, required this.stats, required this.activityCount});

  @override
  Widget build(BuildContext context) {
    final p = ActivityUpdateStats.pct;
    final done = stats.isFullyUpdated;
    final color = done ? AppColors.success : AppColors.primary;
    final text = stats.byValue
        ? '${p(stats.updated)} complete · ${ActivityUpdateStats.money(stats.updatedValue)}'
            ' of ${ActivityUpdateStats.money(stats.totalValue)}'
        : '${p(stats.updated)} complete';
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      const SizedBox(height: 5),
      UpdateProgressBar(stats: stats, height: 5),
      const SizedBox(height: 3),
      Text(text,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: TextStyle(fontSize: 11, color: color, fontWeight: FontWeight.w700)),
    ]);
  }
}

/// Approved (solid) + pending approval (light) + still to update (grey).
class UpdateProgressBar extends StatelessWidget {
  final ActivityUpdateStats stats;
  final double height;
  const UpdateProgressBar({super.key, required this.stats, this.height = 5});

  @override
  Widget build(BuildContext context) {
    final done = stats.isFullyUpdated && stats.pending == 0;
    final main = done ? AppColors.success : AppColors.primary;
    return ClipRRect(
      borderRadius: BorderRadius.circular(3),
      child: SizedBox(
        height: height,
        child: LayoutBuilder(builder: (_, c) {
          final w = c.maxWidth;
          return Stack(children: [
            Container(color: AppColors.divider),
            Container(width: w * stats.updated, color: AppColors.warning.withValues(alpha: 0.55)),
            Container(width: w * stats.approved, color: main),
          ]);
        }),
      ),
    );
  }
}

/// "Updated 65% · 35% left" (green "Fully updated" at 100%), with the
/// share awaiting approval when there is any.
class UpdatePercentLabel extends StatelessWidget {
  final ActivityUpdateStats stats;
  const UpdatePercentLabel({super.key, required this.stats});

  @override
  Widget build(BuildContext context) {
    const base = TextStyle(fontSize: 11, color: AppColors.textSecondary);
    final p = ActivityUpdateStats.pct;
    return Text.rich(
      TextSpan(style: base, children: [
        if (stats.isFullyUpdated)
          const TextSpan(
              text: 'Fully updated',
              style: TextStyle(color: AppColors.success, fontWeight: FontWeight.w700))
        else ...[
          TextSpan(
              text: 'Updated ${p(stats.updated)}',
              style: const TextStyle(color: AppColors.primary, fontWeight: FontWeight.w700)),
          TextSpan(
              text: ' · ${p(stats.remaining)} left',
              style: const TextStyle(color: AppColors.warning, fontWeight: FontWeight.w600)),
        ],
        if (stats.pending > 0.005)
          TextSpan(text: ' · ${p(stats.pending)} awaiting approval'),
        if (stats.byValue)
          TextSpan(
              text: ' · ${ActivityUpdateStats.money(stats.updatedValue)}'
                  ' of ${ActivityUpdateStats.money(stats.totalValue)}'),
      ]),
    );
  }
}
