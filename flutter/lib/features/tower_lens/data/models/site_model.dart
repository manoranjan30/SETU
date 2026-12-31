import 'dart:convert';
import 'dart:math' as math;

import 'package:setu_mobile/features/tower_lens/data/models/floor_progress.dart';

/// A 2D plan point in metres.
typedef PlanPoint = ({double x, double y});

/// One floor slab of a tower: a real plan polygon extruded from [z] to
/// [z] + [height] (metres), coloured by [progressPct].
class SiteSlab {
  final int towerId;
  final String towerName;
  final int floorId;
  final String floorName;
  final List<PlanPoint> polygon; // counter-clockwise, centred on the site
  final double z;
  final double height;
  final double progressPct; // 0–100, same rule as the web 3D view
  final FloorProgress floor;

  /// Where the outline came from: FLOOR, TOWER, BLOCK, PROJECT or SYNTHETIC.
  final String geometrySource;

  const SiteSlab({
    required this.towerId,
    required this.towerName,
    required this.floorId,
    required this.floorName,
    required this.polygon,
    required this.z,
    required this.height,
    required this.progressPct,
    required this.floor,
    required this.geometrySource,
  });
}

class SiteTower {
  final int towerId;
  final String towerName;
  final List<SiteSlab> slabs; // bottom → top
  final double progressPct;
  const SiteTower(
      {required this.towerId,
      required this.towerName,
      required this.slabs,
      required this.progressPct});

  double get topZ => slabs.isEmpty ? 0 : slabs.last.z + slabs.last.height;
}

/// The whole site as the web "Building Progress 3D" builds it from
/// Building Line Coordinates (`/planning/:id/building-line-coordinates`) and
/// tower progress (`/planning/:id/tower-progress`):
/// - every tower's floors are stacked from their own plan polygon, falling
///   back to the tower, block, then project polygon;
/// - towers keep their real plan positions relative to each other;
/// - floor heights: own height → share of the tower height → 3.2 m;
/// - towers with no coordinates at all are laid out side by side as
///   30 × 40 m boxes (the web's "synthetic" massing);
/// - flat sites are stretched vertically like the web, so a 10-storey
///   tower on a 200 m site is still readable.
class SiteModel {
  final List<SiteTower> towers;

  /// Vertical exaggeration applied to z/heights (1 = true scale).
  final double verticalScale;

  /// True when at least one tower uses drawn coordinates.
  final bool hasRealCoordinates;

  const SiteModel(
      {required this.towers,
      required this.verticalScale,
      required this.hasRealCoordinates});

  bool get isEmpty => towers.every((t) => t.slabs.isEmpty);

  // ─── Colours (same as web getProgressColor) ──────────────────────────────

  static int progressColor(double pct) {
    if (pct >= 95) return 0xFF16A34A;
    if (pct >= 65) return 0xFF0EA5E9;
    if (pct >= 35) return 0xFFF59E0B;
    if (pct > 0) return 0xFFF97316;
    return 0xFF94A3B8;
  }

  static const legend = <(String, int)>[
    ('Not started', 0xFF94A3B8),
    ('1–34%', 0xFFF97316),
    ('35–64%', 0xFFF59E0B),
    ('65–94%', 0xFF0EA5E9),
    ('95%+', 0xFF16A34A),
  ];

  // ─── Parsing ─────────────────────────────────────────────────────────────

  /// Port of the web `parseCoordinatePairs`: JSON `[[x,y],…]`,
  /// `[{x,y},…]`, `{points|coordinates: …}`, or any text with ≥ 3 number
  /// pairs. Converted to metres from [uom] (mm / cm / m).
  static List<PlanPoint>? parseCoordinates(String? text, String? uom) {
    if (text == null || text.trim().isEmpty) return null;
    final scale = switch ((uom ?? 'm').toLowerCase()) {
      'mm' => 0.001,
      'cm' => 0.01,
      _ => 1.0,
    };
    List<PlanPoint>? fromList(dynamic v) {
      if (v is! List) return null;
      final pts = <PlanPoint>[];
      for (final p in v) {
        double? x, y;
        if (p is List && p.length >= 2) {
          x = _num(p[0]);
          y = _num(p[1]);
        } else if (p is Map) {
          x = _num(p['x']);
          y = _num(p['y']);
        }
        if (x != null && y != null) pts.add((x: x * scale, y: y * scale));
      }
      return pts.length >= 3 ? pts : null;
    }

    final raw = text.trim();
    try {
      final parsed = jsonDecode(raw);
      final direct = fromList(parsed);
      if (direct != null) return direct;
      if (parsed is Map) {
        return fromList(parsed['points']) ?? fromList(parsed['coordinates']);
      }
    } catch (_) {
      // tolerant parsing below
    }
    final nums = RegExp(r'-?\d+(?:\.\d+)?')
        .allMatches(raw)
        .map((m) => double.tryParse(m.group(0)!))
        .whereType<double>()
        .toList();
    if (nums.length < 6) return null;
    final pts = <PlanPoint>[
      for (var i = 0; i + 1 < nums.length; i += 2)
        (x: nums[i] * scale, y: nums[i + 1] * scale)
    ];
    return pts.length >= 3 ? pts : null;
  }

  static double? _num(dynamic v) {
    if (v is num) return v.toDouble();
    if (v is String) return double.tryParse(v);
    return null;
  }

  static double polygonArea(List<PlanPoint> pts) {
    var a = 0.0;
    for (var i = 0; i < pts.length; i++) {
      final p = pts[i], q = pts[(i + 1) % pts.length];
      a += p.x * q.y - q.x * p.y;
    }
    return a / 2;
  }

  /// Web `getAchievedValueProgressPct`: earned value when budgeted, else the
  /// activity %, else status.
  static double activityPct(Map a) {
    final budget = _num(a['budgetedValue']) ?? 0;
    final actual = _num(a['actualValue']) ?? 0;
    if (budget > 0) return (actual / budget * 100).clamp(0.0, 100.0);
    final raw = (_num(a['progressPct']) ?? 0).clamp(0.0, 100.0);
    if (raw > 0) return raw;
    final s = (a['status'] ?? '').toString().trim().toLowerCase();
    if (s == 'completed' || s == 'approved' || s == 'closed') return 100;
    if (s == 'in_progress' || s == 'in progress') return 5;
    return 0;
  }

  /// Floor % as the web computes it: mean of its activities' achieved %,
  /// else the floor's own progressPct.
  static double floorPct(Map floorJson) {
    final acts = (floorJson['activities'] as List?)?.whereType<Map>().toList();
    if (acts != null && acts.isNotEmpty) {
      return acts.map(activityPct).reduce((a, b) => a + b) / acts.length;
    }
    return (_num(floorJson['progressPct']) ?? 0).clamp(0.0, 100.0);
  }

  /// Web `getFloorSortKey`: GF/ground first, basements below, then numbers.
  static int floorSortKey(String name) {
    final l = name.trim().toLowerCase();
    if (l.isEmpty) return 5000;
    if (l == 'gf' || l.startsWith('ground')) return 0;
    if (l.startsWith('b') && RegExp(r'^b(asement)?\s*-?\d').hasMatch(l)) {
      final n = int.tryParse(RegExp(r'\d+').firstMatch(l)!.group(0)!) ?? 1;
      return -n;
    }
    if (l.contains('terrace') || l.contains('roof')) return 9999;
    final m = RegExp(r'-?\d+').firstMatch(l);
    if (m != null) return int.parse(m.group(0)!);
    return 5000;
  }

  // ─── Building ────────────────────────────────────────────────────────────

  /// Builds the site from the raw coordinate tree (may be null) and the raw
  /// tower-progress JSON.
  static SiteModel build({
    required Map<String, dynamic>? coordTree,
    required Map<String, dynamic> towerProgress,
  }) {
    // Tower progress lookup.
    final progressTowers = (towerProgress['towers'] as List? ?? const [])
        .whereType<Map<String, dynamic>>()
        .toList();
    final floorJsonById = <int, Map<String, dynamic>>{};
    for (final t in progressTowers) {
      for (final f in (t['floors'] as List? ?? const [])
          .whereType<Map<String, dynamic>>()) {
        final id = (_num(f['epsNodeId']) ?? 0).toInt();
        if (id != 0) floorJsonById[id] = f;
      }
    }

    // Collect towers from the coordinate tree (with polygons), like the web.
    final towers = <_TowerSrc>[];
    void walk(Map node, List<PlanPoint>? block, List<PlanPoint>? project) {
      final type = (node['type'] ?? '').toString().toUpperCase();
      final poly = parseCoordinates(node['coordinatesText']?.toString(),
          node['coordinateUom']?.toString());
      final nextBlock = type == 'BLOCK' ? poly : block;
      final nextProject = type == 'PROJECT' ? poly : project;
      final children =
          (node['children'] as List? ?? const []).whereType<Map>().toList();
      if (type == 'TOWER') {
        var floors = children.where((c) {
          final t = (c['type'] ?? '').toString().toUpperCase();
          return t == 'FLOOR' || t == 'LEVEL';
        }).toList();
        if (floors.isEmpty) floors = children;
        floors.sort((a, b) {
          final ka = floorSortKey((a['name'] ?? '').toString());
          final kb = floorSortKey((b['name'] ?? '').toString());
          if (ka != kb) return ka.compareTo(kb);
          return (a['name'] ?? '')
              .toString()
              .compareTo((b['name'] ?? '').toString());
        });
        towers.add(_TowerSrc(
          id: (_num(node['id']) ?? 0).toInt(),
          name: (node['name'] ?? 'Tower').toString(),
          polygon: poly,
          heightMeters: _num(node['heightMeters']),
          blockPolygon: nextBlock,
          projectPolygon: nextProject,
          floors: [
            for (final f in floors)
              _FloorSrc(
                id: (_num(f['id']) ?? 0).toInt(),
                name: (f['name'] ?? 'Floor').toString(),
                polygon: parseCoordinates(f['coordinatesText']?.toString(),
                    f['coordinateUom']?.toString()),
                heightMeters: _num(f['heightMeters']),
              )
          ],
        ));
      }
      for (final c in children) {
        walk(c, nextBlock, nextProject);
      }
    }

    if (coordTree != null) walk(coordTree, null, null);

    // No coordinate tree (or no towers in it): fall back to tower progress.
    if (towers.isEmpty) {
      for (final t in progressTowers) {
        final floors = (t['floors'] as List? ?? const [])
            .whereType<Map<String, dynamic>>()
            .toList()
          ..sort((a, b) => ((_num(a['floorIndex']) ?? 0))
              .compareTo(_num(b['floorIndex']) ?? 0));
        towers.add(_TowerSrc(
          id: (_num(t['epsNodeId']) ?? 0).toInt(),
          name: (t['towerName'] ?? 'Tower').toString(),
          polygon: null,
          heightMeters: null,
          blockPolygon: null,
          projectPolygon: null,
          floors: [
            for (final f in floors)
              _FloorSrc(
                id: (_num(f['epsNodeId']) ?? 0).toInt(),
                name: (f['floorName'] ?? 'Floor').toString(),
                polygon: null,
                heightMeters: null,
              )
          ],
        ));
      }
    }

    // Build slabs.
    final built = <SiteTower>[];
    var hasReal = false;
    var syntheticIndex = 0;
    for (final t in towers) {
      final explicit = t.floors
          .map((f) => (f.heightMeters ?? 0) > 0 ? f.heightMeters! : null)
          .whereType<double>()
          .toList();
      final missing = t.floors.length - explicit.length;
      final budget = (t.heightMeters ?? 0) > 0 ? t.heightMeters! : null;
      final derived = budget != null && missing > 0
          ? math.max(
              0.5, (budget - explicit.fold(0.0, (a, b) => a + b)) / missing)
          : 3.2;

      final anyReal = t.floors.any((f) => f.polygon != null) ||
          t.polygon != null ||
          t.blockPolygon != null ||
          t.projectPolygon != null;
      List<PlanPoint>? synthetic;
      if (!anyReal) {
        const w = 30.0, d = 40.0, gap = 5.0;
        final x0 = syntheticIndex++ * (w + gap);
        synthetic = [
          (x: x0, y: 0),
          (x: x0 + w, y: 0),
          (x: x0 + w, y: d),
          (x: x0, y: d),
        ];
      } else {
        hasReal = true;
      }

      final slabs = <SiteSlab>[];
      var z = 0.0;
      for (var i = 0; i < t.floors.length; i++) {
        final f = t.floors[i];
        final h = (f.heightMeters ?? 0) > 0
            ? math.max(f.heightMeters!, 0.5)
            : derived;
        final (poly, src) = f.polygon != null
            ? (f.polygon!, 'FLOOR')
            : t.polygon != null
                ? (t.polygon!, 'TOWER')
                : t.blockPolygon != null
                    ? (t.blockPolygon!, 'BLOCK')
                    : t.projectPolygon != null
                        ? (t.projectPolygon!, 'PROJECT')
                        : (synthetic!, 'SYNTHETIC');
        final fj = floorJsonById[f.id];
        final fp = fj != null
            ? FloorProgress.fromJson(fj)
            : FloorProgress.empty(f.id, f.name, i);
        final pct = fj != null ? floorPct(fj) : 0.0;
        slabs.add(SiteSlab(
          towerId: t.id,
          towerName: t.name,
          floorId: f.id,
          floorName: f.name,
          polygon: _ccw(poly),
          z: z,
          height: h,
          progressPct: pct,
          floor: fp.copyWith(progressPct: pct, floorIndex: i),
          geometrySource: src,
        ));
        z += h;
      }

      // Tower % = activity-weighted mean of floor % (web buildTowerProgressMap).
      var totalActs = 0, weighted = 0.0, plain = 0.0;
      for (final s in slabs) {
        totalActs += s.floor.totalActivities;
        weighted += s.progressPct * s.floor.totalActivities;
        plain += s.progressPct;
      }
      final towerPct = totalActs > 0
          ? weighted / totalActs
          : slabs.isEmpty
              ? 0.0
              : plain / slabs.length;
      built.add(SiteTower(
          towerId: t.id,
          towerName: t.name,
          slabs: slabs,
          progressPct: towerPct));
    }

    // Centre the plan on the origin.
    var minX = double.infinity, maxX = -double.infinity;
    var minY = double.infinity, maxY = -double.infinity;
    var maxTop = 0.0;
    for (final t in built) {
      for (final s in t.slabs) {
        for (final p in s.polygon) {
          minX = math.min(minX, p.x);
          maxX = math.max(maxX, p.x);
          minY = math.min(minY, p.y);
          maxY = math.max(maxY, p.y);
        }
      }
      maxTop = math.max(maxTop, t.topZ);
    }
    if (!minX.isFinite) {
      return SiteModel(
          towers: built, verticalScale: 1, hasRealCoordinates: hasReal);
    }
    final cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
    final centred = [
      for (final t in built)
        SiteTower(
          towerId: t.towerId,
          towerName: t.towerName,
          progressPct: t.progressPct,
          slabs: [
            for (final s in t.slabs)
              SiteSlab(
                towerId: s.towerId,
                towerName: s.towerName,
                floorId: s.floorId,
                floorName: s.floorName,
                polygon: [
                  for (final p in s.polygon) (x: p.x - cx, y: p.y - cy)
                ],
                z: s.z,
                height: s.height,
                progressPct: s.progressPct,
                floor: s.floor,
                geometrySource: s.geometrySource,
              )
          ],
        )
    ];

    // Web getVerticalRenderScale.
    final span = math.max(math.max(maxX - minX, maxY - minY), 1.0);
    final ratio = span / math.max(maxTop, 1.0);
    final vScale = ratio <= 10 ? 1.0 : math.min(18.0, math.max(1.0, ratio / 8));

    return SiteModel(
        towers: centred, verticalScale: vScale, hasRealCoordinates: hasReal);
  }

  static List<PlanPoint> _ccw(List<PlanPoint> pts) =>
      polygonArea(pts) < 0 ? pts.reversed.toList() : pts;
}

class _TowerSrc {
  final int id;
  final String name;
  final List<PlanPoint>? polygon;
  final double? heightMeters;
  final List<PlanPoint>? blockPolygon;
  final List<PlanPoint>? projectPolygon;
  final List<_FloorSrc> floors;
  _TowerSrc({
    required this.id,
    required this.name,
    required this.polygon,
    required this.heightMeters,
    required this.blockPolygon,
    required this.projectPolygon,
    required this.floors,
  });
}

class _FloorSrc {
  final int id;
  final String name;
  final List<PlanPoint>? polygon;
  final double? heightMeters;
  _FloorSrc(
      {required this.id,
      required this.name,
      required this.polygon,
      required this.heightMeters});
}
