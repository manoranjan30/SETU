import 'package:flutter_test/flutter_test.dart';
import 'package:setu_mobile/features/tower_lens/data/models/site_model.dart';

void main() {
  test('parses mm JSON pairs, {x,y} objects and loose text', () {
    final a = SiteModel.parseCoordinates('[[0,0],[20000,0],[20000,10000]]', 'mm')!;
    expect(a[1].x, 20);
    final b = SiteModel.parseCoordinates('[{"x":0,"y":0},{"x":5,"y":0},{"x":5,"y":5}]', 'm')!;
    expect(b.length, 3);
    final c = SiteModel.parseCoordinates('0,0 ; 10,0 ; 10,10 ; 0,10', 'm')!;
    expect(c.length, 4);
    expect(SiteModel.parseCoordinates('1,2', 'm'), isNull);
  });

  Map<String, dynamic> tree() => {
        'id': 1,
        'type': 'PROJECT',
        'name': 'P',
        'coordinatesText': null,
        'children': [
          {
            'id': 2,
            'type': 'BLOCK',
            'name': 'B',
            'children': [
              {
                'id': 10,
                'type': 'TOWER',
                'name': 'T-A',
                'coordinatesText': '[[0,0],[20,0],[20,30],[0,30]]',
                'coordinateUom': 'm',
                'heightMeters': 9,
                'children': [
                  {'id': 102, 'type': 'FLOOR', 'name': '2nd Floor', 'children': []},
                  {'id': 100, 'type': 'FLOOR', 'name': 'Ground Floor', 'children': []},
                  {
                    'id': 101,
                    'type': 'FLOOR',
                    'name': '1st Floor',
                    'coordinatesText': '[[0,0],[10,0],[10,10],[0,10]]',
                    'coordinateUom': 'm',
                    'children': []
                  },
                ],
              },
              {
                'id': 11,
                'type': 'TOWER',
                'name': 'T-B',
                'coordinatesText': '[[100,0],[120,0],[120,30],[100,30]]',
                'coordinateUom': 'm',
                'children': [
                  {'id': 110, 'type': 'FLOOR', 'name': 'GF', 'children': []},
                ],
              },
            ],
          },
        ],
      };

  Map<String, dynamic> progress() => {
        'towers': [
          {
            'epsNodeId': 10,
            'towerName': 'T-A',
            'floors': [
              {
                'epsNodeId': 100,
                'floorName': 'Ground Floor',
                'progressPct': 10,
                'totalActivities': 2,
                'activities': [
                  {'budgetedValue': 100, 'actualValue': 100, 'progressPct': 0},
                  {'budgetedValue': 0, 'progressPct': 50},
                ],
              },
            ],
          },
        ],
      };

  test('builds floors like the web: sorted, fallback polygons, heights', () {
    final site = SiteModel.build(coordTree: tree(), towerProgress: progress());
    expect(site.hasRealCoordinates, isTrue);
    final a = site.towers.firstWhere((t) => t.towerName == 'T-A');
    expect(a.slabs.map((s) => s.floorName), ['Ground Floor', '1st Floor', '2nd Floor']);
    expect(a.slabs.map((s) => s.geometrySource), ['TOWER', 'FLOOR', 'TOWER']);
    // tower height 9 m shared by 3 floors without their own height
    expect(a.slabs[1].z, closeTo(3, 1e-9));
    expect(a.topZ, closeTo(9, 1e-9));
    // floor % = mean of activity achieved % (100 and 50)
    expect(a.slabs.first.progressPct, closeTo(75, 1e-9));
    expect(a.slabs[1].progressPct, 0);

    // Real positions kept: T-B is ~100 m to the right of T-A.
    final b = site.towers.firstWhere((t) => t.towerName == 'T-B');
    final ax = a.slabs.first.polygon.map((p) => p.x).reduce((x, y) => x + y) / 4;
    final bx = b.slabs.first.polygon.map((p) => p.x).reduce((x, y) => x + y) / 4;
    expect(bx - ax, closeTo(100, 1e-6));
  });

  test('no coordinates: towers laid out side by side from tower progress', () {
    final site = SiteModel.build(coordTree: null, towerProgress: progress());
    expect(site.hasRealCoordinates, isFalse);
    expect(site.towers.single.slabs.single.geometrySource, 'SYNTHETIC');
  });

  test('progress colours match the web', () {
    expect(SiteModel.progressColor(0), 0xFF94A3B8);
    expect(SiteModel.progressColor(20), 0xFFF97316);
    expect(SiteModel.progressColor(50), 0xFFF59E0B);
    expect(SiteModel.progressColor(70), 0xFF0EA5E9);
    expect(SiteModel.progressColor(96), 0xFF16A34A);
  });
}
