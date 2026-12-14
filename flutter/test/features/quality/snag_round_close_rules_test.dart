import 'package:flutter_test/flutter_test.dart';
import 'package:setu_mobile/features/quality/data/models/snag_desnag_models.dart';

SnagItem _item(int id, SnagItemStatus status, {int level = 1, bool pending = false}) => SnagItem(
      id: id,
      snagRoundId: 1,
      defectTitle: 'Defect $id',
      status: status,
      verifierLevelOrder: level,
      isPendingSync: pending,
    );

SnagRound _round({
  List<SnagItem> items = const [],
  List<int> levels = const [1],
  int active = 1,
  bool canCloseLevel = false,
  SnagRoundSnagPhaseStatus phase = SnagRoundSnagPhaseStatus.open,
}) {
  final verifierLevels = [
    for (final l in levels) SnagVerifierLevel(levelOrder: l, levelName: 'L$l', isActive: l == active),
  ];
  return SnagRound(
    id: 1,
    roundNumber: 1,
    snagPhaseStatus: phase,
    items: items,
    verifierLevels: verifierLevels,
    activeVerifierLevel: verifierLevels.firstWhere((l) => l.levelOrder == active),
    currentVerifierLevel: active,
    canCloseLevel: canCloseLevel,
  );
}

void main() {
  group('close without points', () {
    test('single-level round with no points can be closed and is the last level', () {
      final round = _round();
      expect(round.canCloseWithoutPoints, isTrue);
      expect(round.isActiveLevelLast, isTrue);
      expect(round.canCloseLevelNow, isFalse);
    });

    test('not offered once a point exists at the active level', () {
      expect(_round(items: [_item(5, SnagItemStatus.open)]).canCloseWithoutPoints, isFalse);
    });

    test('not offered while an offline-raised point is waiting to sync', () {
      expect(_round(items: [_item(-99, SnagItemStatus.open, pending: true)]).canCloseWithoutPoints, isFalse);
    });

    test('points at an earlier closed level do not block an empty active level', () {
      final round = _round(levels: [1, 2], active: 2, items: [_item(5, SnagItemStatus.closed, level: 1)]);
      expect(round.canCloseWithoutPoints, isTrue);
      expect(round.isActiveLevelLast, isTrue);
    });

    test('intermediate level is not the last level', () {
      expect(_round(levels: [1, 2]).isActiveLevelLast, isFalse);
    });

    test('hidden once a closure is pending sync', () {
      final round = _round().copyWith(pendingLevelClosureOrder: 1);
      expect(round.hasPendingLevelClosure, isTrue);
      expect(round.canCloseWithoutPoints, isFalse);
    });
  });

  group('close level with points', () {
    test('uses the backend flag when online', () {
      expect(_round(items: [_item(5, SnagItemStatus.closed)], canCloseLevel: true).canCloseLevelNow, isTrue);
    });

    test('allowed offline once every active-level point is locally de-snag confirmed', () {
      final round = _round(items: [
        _item(5, SnagItemStatus.closed),
        _item(6, SnagItemStatus.closed, pending: true),
      ]);
      expect(round.canCloseLevelNow, isTrue);
    });

    test('blocked while any active-level point is still open', () {
      final round = _round(items: [
        _item(5, SnagItemStatus.open),
        _item(6, SnagItemStatus.closed, pending: true),
      ]);
      expect(round.canCloseLevelNow, isFalse);
    });
  });
}
