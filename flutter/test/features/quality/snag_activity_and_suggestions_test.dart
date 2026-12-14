import 'package:flutter_test/flutter_test.dart';
import 'package:setu_mobile/features/quality/data/models/snag_desnag_models.dart';
import 'package:setu_mobile/features/quality/data/snag_point_suggestions.dart';

void main() {
  group('SnagProcessActivity name', () {
    test('custom activity (no linked checklist activity) shows its own name', () {
      final a = SnagProcessActivity.fromJson(
          {'id': 1, 'activityId': null, 'activity': null, 'customActivityName': 'Flooring'});
      expect(a.activityName, 'Flooring');
    });

    test('linked checklist activity uses activity.activityName', () {
      final a = SnagProcessActivity.fromJson({
        'id': 2,
        'activityId': 9,
        'customActivityName': null,
        'activity': {'id': 9, 'activityName': 'Wall Tiling'},
      });
      expect(a.activityName, 'Wall Tiling');
    });

    test('falls back to "Activity" only when no name exists anywhere', () {
      expect(SnagProcessActivity.fromJson({'id': 3, 'customActivityName': '  '}).activityName,
          'Activity');
    });
  });

  group('SnagPointSuggestions.search', () {
    final s = SnagPointSuggestions.of(const [
      SnagPointSuggestion(title: 'Tile hollow sound', uses: 2),
      SnagPointSuggestion(title: 'Tile crack', uses: 9),
      SnagPointSuggestion(title: 'Cracked skirting tile', uses: 1),
      SnagPointSuggestion(title: 'Paint patch on ceiling', isCommonPoint: true),
    ]);

    test('prefix matches first, then by usage', () {
      expect(s.search('tile').map((e) => e.title),
          ['Tile crack', 'Tile hollow sound', 'Cracked skirting tile']);
    });

    test('every typed word must match, case-insensitive', () {
      expect(s.search('CRACK tile').map((e) => e.title),
          containsAll(['Tile crack', 'Cracked skirting tile']));
      expect(s.search('paint tile'), isEmpty);
    });

    test('empty query shows nothing; exact title is not re-suggested', () {
      expect(s.search('  '), isEmpty);
      expect(s.search('tile crack').map((e) => e.title), isNot(contains('Tile crack')));
    });
  });
}
