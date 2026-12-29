import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:setu_mobile/features/quality/data/models/snag_desnag_models.dart';
import 'package:setu_mobile/features/quality/presentation/pages/snag_unit_workspace_page.dart';
import 'package:setu_mobile/features/quality/presentation/widgets/snag_floor_grid.dart';

SnagUnitSummary _flat(int id, String label, int floorId, String floor) => SnagUnitSummary(
      qualityUnitId: id,
      unitLabel: label,
      floorId: floorId,
      floorLabel: floor,
      towerId: 1,
      towerLabel: 'Tower A',
      snagListId: id,
    );

void main() {
  group('snagFloorGridRows', () {
    final units = [
      _flat(1, '101', 1, 'Floor 1'),
      _flat(2, '102', 1, 'Floor 1'),
      _flat(3, '1001', 10, 'Floor 10'),
      _flat(4, 'G01', 0, 'Ground Floor'),
      _flat(5, '201', 2, 'Floor 2'),
    ];

    Future<List<SnagUnitSummary>> pump(WidgetTester tester, {Set<int> locked = const {}}) async {
      final opened = <SnagUnitSummary>[];
      await tester.pumpWidget(MaterialApp(
        home: Scaffold(
          body: ListView(
            children: snagFloorGridRows(
              units: units,
              look: (u) => (status: 'x', color: Colors.blue, enabled: !locked.contains(u.qualityUnitId)),
              onOpen: opened.add,
            ),
          ),
        ),
      ));
      return opened;
    }

    testWidgets('one row per floor, top floor first', (tester) async {
      await pump(tester);
      final floors = ['Floor 10', 'Floor 2', 'Floor 1', 'Ground Floor'];
      final ys = [for (final f in floors) tester.getTopLeft(find.text(f)).dy];
      expect(ys, [...ys]..sort());
      expect(find.text('2 flats'), findsOneWidget);
    });

    testWidgets('tapping a flat opens it; a locked flat does not', (tester) async {
      final opened = await pump(tester, locked: {2});
      await tester.tap(find.text('101'));
      await tester.tap(find.text('102'));
      await tester.pump();
      expect(opened.map((u) => u.unitLabel), ['101']);
    });
  });

  group('snagClosingLabel', () {
    const round = SnagRound(
      id: 9,
      roundNumber: 2,
      verifierLevels: [
        SnagVerifierLevel(levelOrder: 1, levelName: 'Site Engineer'),
        SnagVerifierLevel(levelOrder: 2, levelName: 'QA Manager'),
      ],
    );

    test('names the snag stage, step and level', () {
      expect(snagClosingLabel(round, 2, 'Painting'), 'Snag 2 · Painting — Level 2 of 2: QA Manager');
    });

    test('works without levels or step', () {
      expect(snagClosingLabel(null, 1, null), 'Snag — Level 1');
    });
  });
}
