import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:setu_mobile/features/quality/data/models/snag_desnag_models.dart';
import 'package:setu_mobile/features/quality/presentation/pages/snag_status_units_page.dart';
import 'package:setu_mobile/features/quality/presentation/pages/snag_unit_explorer_page.dart';

SnagUnitSummary unit(int id, String tower, int towerId, String floor, int floorId,
        {int round = 1, String status = 'snagging', String? block}) =>
    SnagUnitSummary.fromJson({
      'qualityUnitId': id,
      'unitLabel': 'F$id',
      'floorId': floorId,
      'floorLabel': floor,
      'towerId': towerId,
      'towerLabel': tower,
      if (block != null) 'blockId': 1,
      if (block != null) 'blockLabel': block,
      'snagListId': id,
      'currentRound': round,
      'overallStatus': status,
    });

void main() {
  testWidgets('expanding a tower shows its floors and flats', (tester) async {
    final units = [
      for (var t = 1; t <= 3; t++)
        for (var f = 1; f <= 3; f++)
          for (var n = 1; n <= 4; n++)
            unit(t * 100 + f * 10 + n, 'Tower $t', t, 'Floor $f', t * 10 + f,
                block: 'Block A', round: 3, status: 'ready_for_snag'),
    ];
    await tester.pumpWidget(MaterialApp(
      home: SnagStatusUnitsPage(
        projectId: 1,
        title: 'In Snagging',
        color: Colors.orange,
        units: units,
        filter: (_) => true,
      ),
    ));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Tower 1'));
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    expect(find.text('Floor 3'), findsWidgets);
    expect(find.text('F111'), findsOneWidget);
    expect(find.textContaining('Snag 3'), findsWidgets);
  });

  testWidgets('Unit Explorer shows each flat\'s real round by default', (tester) async {
    final units = [
      unit(1, 'Tower 1', 1, 'Floor 1', 11, round: 3, status: 'ready_for_snag'),
      unit(2, 'Tower 1', 1, 'Floor 1', 11, round: 2, status: 'desnagging'),
      unit(3, 'Tower 1', 1, 'Floor 1', 11, round: 1, status: 'snagging'),
    ];
    await tester.pumpWidget(MaterialApp(
      home: SnagUnitExplorerPage(projectId: 1, processSteps: const [], units: units),
    ));
    await tester.tap(find.text('Tower 1'));
    await tester.pumpAndSettle();
    expect(tester.takeException(), isNull);
    expect(find.text('Ready for Snag 3'), findsOneWidget);
    expect(find.text('De-snag 2'), findsOneWidget);
    expect(find.text('Snag 1 open'), findsOneWidget);
    expect(find.textContaining('Completed'), findsNothing);
    // Colour key lists each status once.
    expect(find.text('Ready for Snag 3 · 1'), findsOneWidget);
  });
}
