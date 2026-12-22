import 'package:flutter_test/flutter_test.dart';
import 'package:setu_mobile/core/sync/offline_window.dart';

void main() {
  final now = DateTime(2026, 12, 22);
  String ago(int d) => now.subtract(Duration(days: d)).toIso8601String();

  test('RFIs: open ones always, finished ones only from the last 30 days, newest first', () {
    final picked = OfflineWindow.selectRfis([
      {'id': 1, 'status': 'APPROVED', 'requestDate': ago(90)}, // old + done → out
      {'id': 2, 'status': 'PENDING', 'requestDate': ago(120)}, // open → in
      {'id': 3, 'status': 'APPROVED', 'requestDate': ago(60), 'updatedAt': ago(5)}, // touched recently → in
      {'id': 4, 'status': 'REJECTED', 'requestDate': ago(10)}, // recent → in
      {'id': 5, 'status': 'PARTIALLY_APPROVED', 'requestDate': ago(200)}, // open → in
    ], now: now);
    expect(picked.map((e) => e['id']), [3, 4, 2, 5]);
  });

  test('snag photos: pending current-round points always; others only if recent', () {
    bool keep(Map<String, dynamic> i, {bool current = true}) =>
        OfflineWindow.keepSnagItemPhotos(i, currentRound: current, now: now);

    expect(keep({'status': 'open', 'raisedAt': ago(100)}), isTrue);
    expect(keep({'status': 'closed', 'closedAt': ago(100)}), isFalse);
    expect(keep({'status': 'closed', 'closedAt': ago(3)}), isTrue);
    expect(keep({'status': 'open', 'raisedAt': ago(100)}, current: false), isFalse);
    expect(keep({'status': 'closed', 'photos': [{'createdAt': ago(2)}]}, current: false), isTrue);
    // No dates (older server): current round kept, older rounds dropped.
    expect(keep({'status': 'closed'}), isTrue);
    expect(keep({'status': 'closed'}, current: false), isFalse);
  });
}
