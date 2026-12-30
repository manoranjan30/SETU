import 'package:flutter_test/flutter_test.dart';
import 'package:setu_mobile/features/progress/data/boq_rate_book.dart';
import 'package:setu_mobile/features/projects/data/models/project_model.dart';
import 'package:setu_mobile/features/projects/presentation/widgets/activity_update_stats.dart';

ActivityPlan line(int boq, double planned, double approved, [double pending = 0]) =>
    ActivityPlan(
      planId: boq,
      boqItemId: boq,
      description: 'x',
      plannedQuantity: planned,
      approvedQty: approved,
      pendingQty: pending,
      consumedQty: approved + pending,
    );

Activity act(int id, List<ActivityPlan> plans) =>
    Activity(id: id, name: 'A$id', projectId: 1, plans: plans);

void main() {
  final rates = {1: 1000.0, 2: 10.0};
  double? rateOf(int id) => rates[id];

  test('activity % is completed value ÷ total value', () {
    // line 1: 10 × 1000 = 10,000, 5 done → 5,000
    // line 2: 100 × 10 = 1,000, 100 done → 1,000
    final s = ActivityUpdateStats.of(
        act(1, [line(1, 10, 5), line(2, 100, 100)]), rateOf: rateOf);
    expect(s.byValue, isTrue);
    expect(s.totalValue, 11000);
    expect(s.updated, closeTo(6000 / 11000, 1e-9));
    // Quantity-equal weighting would have said 75%.
    expect(s.updated, isNot(closeTo(0.75, 0.01)));
  });

  test('falls back to equal lines when a rate is missing', () {
    final s = ActivityUpdateStats.of(
        act(1, [line(1, 10, 5), line(3, 100, 100)]), rateOf: rateOf);
    expect(s.byValue, isFalse);
    expect(s.updated, closeTo(0.75, 1e-9));
  });

  test('roll-up weighs big-value activities more', () {
    final (s, toUpdate) = ActivityUpdateStats.rollUp([
      act(1, [line(1, 10, 10)]), // 10,000 of 10,000
      act(2, [line(2, 100, 0)]), //      0 of  1,000
    ], rateOf: rateOf);
    expect(s.updated, closeTo(10000 / 11000, 1e-9));
    expect(toUpdate, 1);
    expect(ActivityUpdateStats.money(s.totalValue), '₹11.0K');
  });

  test('rates parsed from the WO items tree (qty-weighted)', () {
    final tree = [
      {
        'vendorId': 1,
        'workOrders': [
          {
            'boqItems': [
              {
                'boqItemId': 7,
                'directWoItems': [
                  {'rate': 100, 'qty': 10},
                ],
                'subItems': [
                  {
                    'woItem': null,
                    'measurements': [
                      {'rate': '200', 'qty': 30},
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ];
    final r = BoqRateBook.parseWoTreeRates(tree);
    expect(r[7], closeTo((100 * 10 + 200 * 30) / 40, 1e-9));
  });

  test('money formatting', () {
    expect(ActivityUpdateStats.money(950), '₹950');
    expect(ActivityUpdateStats.money(320000), '₹3.20L');
    expect(ActivityUpdateStats.money(10500000), '₹1.05Cr');
  });
}
