import 'package:flutter_test/flutter_test.dart';
import 'package:setu_mobile/features/projects/data/models/project_model.dart';

void main() {
  test('activity with plans from execution-ready is BOQ linked', () {
    final a = Activity.fromJson({
      'id': 1,
      'activityName': 'Slab casting',
      'plans': [
        {'planId': 5, 'boqItemId': 9, 'description': 'RCC M25', 'plannedQuantity': '10'},
      ],
    });
    expect(a.isBoqLinked, isTrue);
  });

  test('activity with empty plans is not BOQ linked, and survives the cache round-trip', () {
    final a = Activity.fromJson({'id': 2, 'activityName': 'Shuttering', 'plans': []});
    expect(a.isBoqLinked, isFalse);
    final linked = Activity.fromJson({
      'id': 3,
      'activityName': 'Steel',
      'plans': [
        {'planId': 1, 'boqItemId': 2, 'description': 'TMT'},
      ],
    });
    expect(Activity.fromJson(linked.toJson()).isBoqLinked, isTrue);
  });
}
