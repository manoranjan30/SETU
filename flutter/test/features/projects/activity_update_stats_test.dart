import 'package:flutter_test/flutter_test.dart';
import 'package:setu_mobile/features/projects/data/models/project_model.dart';
import 'package:setu_mobile/features/projects/presentation/widgets/activity_update_stats.dart';

ActivityPlan plan(double planned, double approved, double pending) => ActivityPlan(
      planId: 1,
      boqItemId: 1,
      description: 'x',
      plannedQuantity: planned,
      approvedQty: approved,
      pendingQty: pending,
      consumedQty: approved + pending,
    );

Activity act(List<ActivityPlan> plans, {double? progress}) => Activity(
      id: 1,
      name: 'A',
      projectId: 1,
      actualProgress: progress,
      plans: plans,
    );

void main() {
  test('BOQ lines count equally whatever their unit', () {
    // 50 of 100 m3 approved, 10 of 10 nos pending.
    final s = ActivityUpdateStats.of(act([plan(100, 50, 0), plan(10, 0, 10)]));
    expect(s.approved, closeTo(0.25, 1e-9));
    expect(s.updated, closeTo(0.75, 1e-9));
    expect(s.pending, closeTo(0.5, 1e-9));
    expect(s.remaining, closeTo(0.25, 1e-9));
    expect(s.isFullyUpdated, isFalse);
  });

  test('over-entry is capped at 100%', () {
    final s = ActivityUpdateStats.of(act([plan(10, 12, 0)]));
    expect(s.updated, 1.0);
    expect(s.isFullyUpdated, isTrue);
  });

  test('no BOQ lines → activity % complete', () {
    final s = ActivityUpdateStats.of(act([], progress: 0.4));
    expect(s.updated, closeTo(0.4, 1e-9));
  });

  test('roll-up averages activities and counts those still to update', () {
    final (s, toUpdate) = ActivityUpdateStats.rollUp([
      act([plan(10, 10, 0)]),
      act([plan(10, 0, 0)]),
    ]);
    expect(s.updated, closeTo(0.5, 1e-9));
    expect(toUpdate, 1);
  });
}
