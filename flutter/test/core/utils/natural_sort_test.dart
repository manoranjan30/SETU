import 'package:flutter_test/flutter_test.dart';
import 'package:setu_mobile/core/utils/natural_sort.dart';

void main() {
  test('floors sort in building order, 10th after 9th', () {
    final floors = [
      '10th Floor', 'Terrace', '2nd Floor', 'Ground Floor', '1st Floor',
      'Basement 1', '9th Floor', 'Basement 2', '11th Floor', 'Stilt',
    ]..sort(compareFloorLabels);
    expect(floors, [
      'Basement 2', 'Basement 1', 'Ground Floor', 'Stilt', '1st Floor',
      '2nd Floor', '9th Floor', '10th Floor', '11th Floor', 'Terrace',
    ]);
  });

  test('short floor codes', () {
    final floors = ['F10', 'GF', 'F2', 'B1', 'F1', 'LG']..sort(compareFloorLabels);
    expect(floors, ['B1', 'LG', 'GF', 'F1', 'F2', 'F10']);
  });

  test('natural compare for units and towers', () {
    final units = ['A-1001', 'A-201', 'A-101', 'A-1002']..sort(naturalCompare);
    expect(units, ['A-101', 'A-201', 'A-1001', 'A-1002']);
    final towers = ['Tower 10', 'Tower 2', 'tower 1']..sort(naturalCompare);
    expect(towers, ['tower 1', 'Tower 2', 'Tower 10']);
  });
}
