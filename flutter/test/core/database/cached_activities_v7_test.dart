import 'dart:io';

import 'package:drift/drift.dart' hide isNull;
import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:setu_mobile/core/database/app_database.dart';

/// v7: cached_activities keyed by (activity, project, floor). Existing
/// phones (v6, keyed by activity id) must upgrade without losing rows.
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  driftRuntimeOptions.dontWarnAboutMultipleDatabases = true;

  late Directory tmp;
  setUp(() => tmp = Directory.systemTemp.createTempSync('setu_db_'));
  tearDown(() => tmp.deleteSync(recursive: true));

  test('v6 → v7 upgrade keeps cached work packages', () async {
    final file = File('${tmp.path}/t.db');
    // Build a current DB, then turn cached_activities back into v6.
    var db = AppDatabase.forTesting(NativeDatabase(file));
    await db.customSelect('SELECT 1').get();
    await db.customStatement('DROP TABLE cached_activities');
    await db.customStatement('''
      CREATE TABLE cached_activities (
        id INTEGER NOT NULL, project_id INTEGER NOT NULL,
        eps_node_id INTEGER NULL, name TEXT NOT NULL, status TEXT NULL,
        start_date TEXT NULL, end_date TEXT NULL,
        progress REAL NOT NULL DEFAULT 0, raw_data TEXT NOT NULL,
        cached_at INTEGER NOT NULL DEFAULT (strftime('%s', CURRENT_TIMESTAMP)),
        PRIMARY KEY (id))''');
    await db.customStatement(
        "INSERT INTO cached_activities (id, project_id, eps_node_id, name, raw_data) "
        "VALUES (1, 5, 11, 'A', '{}'), (2, 5, NULL, 'B', '{}')");
    await db.customStatement('PRAGMA user_version = 6');
    await db.close();

    db = AppDatabase.forTesting(NativeDatabase(file));
    final rows = await db.getActivitiesForProject(5);
    expect(rows.map((r) => (r.id, r.epsNodeId)).toSet(), {(1, 11), (2, 0)});

    // Same activity can now live under two floors.
    await db.replaceActivitiesForNodes(5, {11, 12}, {
      11: [{'id': 1, 'activityName': 'A', 'plans': []}],
      12: [{'id': 1, 'activityName': 'A', 'plans': [{'id': 9}]}],
    });
    expect((await db.getActivitiesByEpsNode(11)).single.name, 'A');
    expect((await db.getActivitiesByEpsNode(12)).single.rawData,
        contains('"epsNodeId":12'));
    await db.close();
  });

  test('full refresh clears a floor the server no longer lists', () async {
    final db = AppDatabase.forTesting(NativeDatabase.memory());
    await db.replaceActivitiesForNodes(5, {11, 12}, {
      11: [{'id': 1, 'activityName': 'A'}],
      12: [{'id': 2, 'activityName': 'B'}],
    });
    await db.replaceActivitiesForNodes(5, {11, 12}, {
      11: [{'id': 1, 'activityName': 'A2'}],
    });
    expect((await db.getActivitiesByEpsNode(11)).single.name, 'A2');
    expect(await db.getActivitiesByEpsNode(12), isEmpty);
    await db.close();
  });
}
