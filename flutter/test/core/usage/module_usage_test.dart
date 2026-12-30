import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:setu_mobile/core/usage/module_usage.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final u = ModuleUsage.instance;
  var now = DateTime(2026, 12, 1).millisecondsSinceEpoch;
  const day = Duration.millisecondsPerDay;

  Future<void> use(String title, {int project = 1, int times = 1}) async {
    for (var i = 0; i < times; i++) {
      await u.record(
          hub: 'quality', title: title, projectId: project,
          projectName: 'P$project', color: Colors.teal);
    }
  }

  setUp(() {
    SharedPreferences.setMockInitialValues({});
    u.resetForTest();
    now = DateTime(2026, 12, 1).millisecondsSinceEpoch;
    u.nowMs = () => now;
  });

  test('top 4 = most used, per project', () async {
    await use('Snag / Desnag', times: 5);
    await use('Quality Request', times: 3);
    await use('Snag / Desnag', project: 2, times: 2);
    await use('Materials Testing');
    await use('Card Approvals', times: 4);
    final top = await u.top(4);
    expect(top.map((e) => '${e.projectId}:${e.title}'), [
      '1:Snag / Desnag', '1:Card Approvals', '1:Quality Request', '2:Snag / Desnag',
    ]);
  });

  test('recent use outweighs old habits', () async {
    await use('Quality Request', times: 6); // a month ago
    now += 30 * day;
    await use('Snag / Desnag', times: 3); // this week
    expect((await u.top(1)).single.title, 'Snag / Desnag');
  });

  test('kept across restarts; cleared on logout', () async {
    await use('Snag / Desnag');
    u.resetForTest();
    expect((await u.top()).single.title, 'Snag / Desnag');
    await u.clear();
    u.resetForTest();
    expect(await u.top(), isEmpty);
  });
}
