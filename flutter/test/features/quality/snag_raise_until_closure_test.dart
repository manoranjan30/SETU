import 'package:flutter_test/flutter_test.dart';
import 'package:setu_mobile/features/quality/data/models/snag_desnag_models.dart';

SnagRound round(Map<String, dynamic> extra) =>
    SnagRound.fromJson({'id': 1, 'roundNumber': 1, ...extra});

void main() {
  group('canRaiseSnagNow', () {
    test('open snag phase uses backend flag', () {
      expect(round({'snagPhaseStatus': 'open', 'canRaiseSnag': true}).canRaiseSnagNow, isTrue);
    });

    test('after rectification (submitted, de-snag open) raise stays available', () {
      final r = round({
        'snagPhaseStatus': 'submitted',
        'desnagPhaseStatus': 'open',
        'canRaiseSnag': false,
      });
      expect(r.canRaiseSnagNow, isTrue);
    });

    test('approval pending / approved / rejected still allow raising', () {
      for (final s in ['approval_pending', 'approved', 'rejected']) {
        expect(
          round({'snagPhaseStatus': 'submitted', 'desnagPhaseStatus': s}).canRaiseSnagNow,
          isTrue,
          reason: s,
        );
      }
    });

    test('hidden after final closure, for skipped rounds, and when de-snag locked', () {
      expect(
        round({
          'snagPhaseStatus': 'submitted',
          'desnagPhaseStatus': 'approved',
          'finalClosureSignedAt': '2026-12-15T10:00:00Z',
        }).canRaiseSnagNow,
        isFalse,
      );
      expect(
        round({'snagPhaseStatus': 'submitted', 'desnagPhaseStatus': 'open', 'isSkipped': true})
            .canRaiseSnagNow,
        isFalse,
      );
      expect(
        round({'snagPhaseStatus': 'submitted', 'desnagPhaseStatus': 'locked'}).canRaiseSnagNow,
        isFalse,
      );
    });
  });

  test('SnagItem parses who/when audit fields and embedded user names', () {
    final i = SnagItem.fromJson({
      'id': 5,
      'snagRoundId': 1,
      'defectTitle': 'Tile crack',
      'raisedById': 10,
      'raisedAt': '2026-12-10T05:00:00Z',
      'rectifiedById': 11,
      'rectifiedAt': '2026-12-11T05:00:00Z',
      'rectifiedBy': {'id': 11, 'displayName': 'Ravi K'},
      'closedById': 12,
      'closedAt': '2026-12-12T05:00:00Z',
      'closedByName': 'Asha P',
    });
    expect(i.raisedById, 10);
    expect(i.raisedByName, isNull);
    expect(i.rectifiedByName, 'Ravi K');
    expect(i.closedByName, 'Asha P');
    expect(i.closedAt, DateTime.utc(2026, 12, 12, 5));
  });
}
