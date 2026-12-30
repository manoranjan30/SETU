import 'package:flutter_test/flutter_test.dart';
import 'package:setu_mobile/features/settings/offline_data_page.dart';

void main() {
  final now = DateTime(2026, 12, 30, 11, 2);
  test('clock time + how long ago', () {
    expect(offlineWhen(DateTime(2026, 12, 30, 10, 52), now: now), 'Today, 10:52 AM (10 min ago)');
    expect(offlineWhen(DateTime(2026, 12, 29, 18, 5), now: now), 'Yesterday, 6:05 PM (16 h ago)');
    expect(offlineWhen(DateTime(2026, 12, 27, 9, 10), now: now), '27 Dec, 9:10 AM (3 d ago)');
    expect(offlineWhen(null, now: now), 'Never');
  });
}
