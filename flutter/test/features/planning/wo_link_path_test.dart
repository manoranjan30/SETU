import 'package:flutter_test/flutter_test.dart';
import 'package:setu_mobile/features/planning/presentation/pages/wo_schedule_page.dart';

void main() {
  test('web/AI-linked activity resolves to the full WBS path', () {
    final wbs = [
      {'id': 1, 'wbsName': 'Tower Equinox 3E', 'parentId': null},
      {'id': 2, 'wbsName': 'Internal Finishing', 'parentId': 1},
      {'id': 3, 'wbsName': 'Ledge wall Blockwork & Plastering', 'parentId': 2},
    ];
    final acts = [
      {'id': 55, 'activityName': '2nd floor', 'wbsNode': {'id': 3}},
      {'id': 56, 'activityName': 'Orphan'},
    ];
    final paths = buildWbsActivityPaths(wbs, acts, projectName: 'Equinox 5');
    expect(paths[55],
        'Equinox 5 > Tower Equinox 3E > Internal Finishing > Ledge wall Blockwork & Plastering > 2nd floor');
    expect(paths[56], 'Orphan');
  });
}
