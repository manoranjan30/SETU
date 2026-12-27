import 'package:flutter_test/flutter_test.dart';
import 'package:setu_mobile/features/ehs/data/models/ehs_models.dart';

void main() {
  group('EhsObsStatus', () {
    test('fromString parses RECTIFIED', () {
      expect(EhsObsStatus.fromString('RECTIFIED'), EhsObsStatus.rectified);
    });

    test('fromString parses CLOSED', () {
      expect(EhsObsStatus.fromString('CLOSED'), EhsObsStatus.closed);
    });

    test('fromString defaults to open for unknown values', () {
      expect(EhsObsStatus.fromString('UNKNOWN'), EhsObsStatus.open);
    });

    test('fromString is case-insensitive', () {
      // fromString uses toUpperCase() internally
      expect(EhsObsStatus.fromString('closed'), EhsObsStatus.closed);
    });

    test('every status has a label and color', () {
      for (final s in EhsObsStatus.values) {
        expect(s.label, isNotEmpty);
        expect(s.color, isNotNull);
      }
    });

    test('HELD is parsed as on hold, not open', () {
      expect(EhsObsStatus.fromString('HELD'), EhsObsStatus.held);
    });
  });

  test('site observation reads the server field names', () {
    final o = EhsSiteObservation.fromJson({
      'id': 'a1',
      'projectId': 3,
      'description': 'No harness',
      'severity': 'MAJOR',
      'status': 'HELD',
      'rectificationText': 'Harness provided',
      'closureRemarks': 'Verified',
      'holdReason': 'Awaiting PPE delivery',
      'rectificationRejectedRemarks': 'Photo unclear',
      'createdAt': '2026-12-20T10:00:00Z',
    });
    expect(o.isHeld, isTrue);
    expect(o.rectificationNotes, 'Harness provided');
    expect(o.closureNotes, 'Verified');
    expect(o.holdReason, 'Awaiting PPE delivery');
    expect(o.rejectionRemarks, 'Photo unclear');
  });
}
