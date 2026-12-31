import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:setu_mobile/features/tower_lens/data/models/site_model.dart';
import 'package:setu_mobile/features/tower_lens/data/models/tower_view_mode.dart';

/// Interactive 3D view of the site built from Building Line Coordinates —
/// the mobile counterpart of the web "Building Progress 3D" view.
///
/// Every floor is its real plan polygon extruded to its height and coloured
/// by progress; towers stand at their real positions. One finger rotates
/// (left/right) and tilts (up/down), two fingers zoom and pan, double tap
/// resets, tap a floor to select it.
class Site3DView extends StatefulWidget {
  final SiteModel site;

  /// Only this tower is drawn (null = whole site).
  final int? towerId;
  final TowerViewMode mode;
  final SiteSlab? selected;
  final ValueChanged<SiteSlab?> onSlabTap;

  const Site3DView({
    super.key,
    required this.site,
    required this.onSlabTap,
    this.towerId,
    this.mode = TowerViewMode.progress,
    this.selected,
  });

  /// Same default angle as the web isometric camera (1.05, −1.15, 1.35).
  static final double defaultYaw = -(math.pi / 2 + math.atan2(-1.15, 1.05));
  static final double defaultPitch =
      math.atan2(1.35, math.sqrt(1.05 * 1.05 + 1.15 * 1.15));

  @override
  State<Site3DView> createState() => _Site3DViewState();
}

class _Site3DViewState extends State<Site3DView> {
  double _yaw = Site3DView.defaultYaw;
  double _pitch = Site3DView.defaultPitch;
  double _zoom = 1;
  Offset _pan = Offset.zero;

  double _startZoom = 1;
  final List<_Hit> _hits = [];

  void _reset() => setState(() {
        _yaw = Site3DView.defaultYaw;
        _pitch = Site3DView.defaultPitch;
        _zoom = 1;
        _pan = Offset.zero;
      });

  @override
  void didUpdateWidget(covariant Site3DView old) {
    super.didUpdateWidget(old);
    if (old.towerId != widget.towerId) {
      _zoom = 1;
      _pan = Offset.zero;
    }
  }

  @override
  Widget build(BuildContext context) {
    return Stack(children: [
      Positioned.fill(
        child: GestureDetector(
          onScaleStart: (_) => _startZoom = _zoom,
          onScaleUpdate: (d) => setState(() {
            if (d.pointerCount >= 2) {
              _zoom = (_startZoom * d.scale).clamp(0.4, 8.0);
              _pan += d.focalPointDelta;
            } else {
              _yaw -= d.focalPointDelta.dx * 0.01;
              _pitch = (_pitch + d.focalPointDelta.dy * 0.006)
                  .clamp(10 * math.pi / 180, 85 * math.pi / 180);
            }
          }),
          onDoubleTap: _reset,
          onTapUp: (d) {
            for (final h in _hits.reversed) {
              if (h.path.contains(d.localPosition)) {
                widget.onSlabTap(h.slab);
                return;
              }
            }
            widget.onSlabTap(null);
          },
          child: RepaintBoundary(
            child: CustomPaint(
              painter: _SitePainter(
                site: widget.site,
                towerId: widget.towerId,
                mode: widget.mode,
                selected: widget.selected,
                yaw: _yaw,
                pitch: _pitch,
                zoom: _zoom,
                pan: _pan,
                hits: _hits,
              ),
              size: Size.infinite,
            ),
          ),
        ),
      ),
      Positioned(
        right: 8,
        top: 8,
        child: Column(children: [
          _RoundButton(
              icon: Icons.add,
              onTap: () =>
                  setState(() => _zoom = (_zoom * 1.25).clamp(0.4, 8.0))),
          const SizedBox(height: 6),
          _RoundButton(
              icon: Icons.remove,
              onTap: () =>
                  setState(() => _zoom = (_zoom / 1.25).clamp(0.4, 8.0))),
          const SizedBox(height: 6),
          _RoundButton(icon: Icons.threed_rotation, onTap: _reset),
        ]),
      ),
    ]);
  }
}

class _RoundButton extends StatelessWidget {
  final IconData icon;
  final VoidCallback onTap;
  const _RoundButton({required this.icon, required this.onTap});

  @override
  Widget build(BuildContext context) => Material(
        color: Colors.white,
        shape: const CircleBorder(),
        elevation: 2,
        child: InkWell(
          customBorder: const CircleBorder(),
          onTap: onTap,
          child: Padding(
            padding: const EdgeInsets.all(7),
            child: Icon(icon, size: 18, color: const Color(0xFF334155)),
          ),
        ),
      );
}

class _Hit {
  final Path path;
  final SiteSlab slab;
  _Hit(this.path, this.slab);
}

class _SitePainter extends CustomPainter {
  final SiteModel site;
  final int? towerId;
  final TowerViewMode mode;
  final SiteSlab? selected;
  final double yaw, pitch, zoom;
  final Offset pan;
  final List<_Hit> hits;

  _SitePainter({
    required this.site,
    required this.towerId,
    required this.mode,
    required this.selected,
    required this.yaw,
    required this.pitch,
    required this.zoom,
    required this.pan,
    required this.hits,
  });

  // Light from the south-west, above (world space).
  static final _light = () {
    const x = -0.55, y = -0.83;
    final l = math.sqrt(x * x + y * y);
    return (x: x / l, y: y / l);
  }();

  Color _colorFor(SiteSlab s) {
    switch (mode) {
      case TowerViewMode.progress:
        return Color(SiteModel.progressColor(s.progressPct));
      case TowerViewMode.quality:
        final f = s.floor;
        if (f.isEmpty) return const Color(0xFFCBD5E1);
        if (f.rejectedRfis > 0 || f.openQualityObs >= 4)
          return const Color(0xFFEF4444);
        if (f.openQualityObs >= 1) return const Color(0xFFF59E0B);
        return const Color(0xFF22C55E);
      case TowerViewMode.ehs:
        final f = s.floor;
        if (f.isEmpty) return const Color(0xFFCBD5E1);
        if (f.openEhsObs > 3) return const Color(0xFFEF4444);
        if (f.openEhsObs > 0) return const Color(0xFFF97316);
        return const Color(0xFF22C55E);
    }
  }

  static Color _shade(Color c, double f) => Color.fromARGB(
        (c.a * 255).round(),
        (c.r * 255 * f).clamp(0, 255).round(),
        (c.g * 255 * f).clamp(0, 255).round(),
        (c.b * 255 * f).clamp(0, 255).round(),
      );

  @override
  void paint(Canvas canvas, Size size) {
    hits.clear();
    final towers = site.towers
        .where((t) => towerId == null || t.towerId == towerId)
        .where((t) => t.slabs.isNotEmpty)
        .toList();
    if (towers.isEmpty) return;

    final vs = site.verticalScale;
    final cosY = math.cos(yaw), sinY = math.sin(yaw);
    final cosP = math.cos(pitch), sinP = math.sin(pitch);

    // Plan centre and radius of what is drawn (rotation-independent fit).
    var minX = double.infinity, maxX = -double.infinity;
    var minY = double.infinity, maxY = -double.infinity, top = 0.0;
    for (final t in towers) {
      for (final s in t.slabs) {
        for (final p in s.polygon) {
          minX = math.min(minX, p.x);
          maxX = math.max(maxX, p.x);
          minY = math.min(minY, p.y);
          maxY = math.max(maxY, p.y);
        }
      }
      top = math.max(top, t.topZ * vs);
    }
    final ox = (minX + maxX) / 2, oy = (minY + maxY) / 2;
    var r = 1.0;
    for (final t in towers) {
      for (final s in t.slabs) {
        for (final p in s.polygon) {
          r = math.max(
              r, math.sqrt((p.x - ox) * (p.x - ox) + (p.y - oy) * (p.y - oy)));
        }
      }
    }
    final bw = 2 * r;
    final bh = 2 * r * sinP + top * cosP;
    final k =
        math.min(size.width / (bw * 1.12), (size.height - 40) / (bh * 1.12)) *
            zoom;
    final cx = size.width / 2 + pan.dx;
    final cy = size.height / 2 + pan.dy;
    final upMid = top * cosP / 2;

    // world (x, y, z) → screen + depth (bigger depth = farther away)
    Offset proj(double x, double y, double z) {
      final dx = x - ox, dy = y - oy;
      final xr = dx * cosY - dy * sinY;
      final yr = dx * sinY + dy * cosY;
      final up = yr * sinP + z * cosP;
      return Offset(cx + xr * k, cy - (up - upMid) * k);
    }

    double depth(double x, double y, double z) {
      final dx = x - ox, dy = y - oy;
      final yr = dx * sinY + dy * cosY;
      return yr * cosP - z * sinP;
    }

    // Ground grid.
    final grid = Paint()
      ..color = const Color(0xFFCBD5E1)
      ..strokeWidth = 0.7;
    final g = r * 1.35;
    const n = 10;
    for (var i = 0; i <= n; i++) {
      final t = -g + 2 * g * i / n;
      canvas.drawLine(proj(ox - g, oy + t, 0), proj(ox + g, oy + t, 0), grid);
      canvas.drawLine(proj(ox + t, oy - g, 0), proj(ox + t, oy + g, 0), grid);
    }

    // Far towers first.
    double towerDepth(SiteTower t) {
      var sx = 0.0, sy = 0.0;
      final poly = t.slabs.first.polygon;
      for (final p in poly) {
        sx += p.x;
        sy += p.y;
      }
      return depth(sx / poly.length, sy / poly.length, 0);
    }

    towers.sort((a, b) => towerDepth(b).compareTo(towerDepth(a)));

    final fill = Paint()..style = PaintingStyle.fill;
    final edge = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 0.8
      ..strokeJoin = StrokeJoin.round;
    Path? selectedOutline;
    final labels = <(Offset, SiteTower)>[];

    for (final t in towers) {
      for (var si = 0; si < t.slabs.length; si++) {
        final s = t.slabs[si];
        final base = _colorFor(s);
        final z0 = s.z * vs;
        final z1 = (s.z + s.height) * vs;
        final poly = s.polygon;
        final slabPath = Path();

        // Visible walls, far → near.
        final walls = <(double, int)>[];
        for (var i = 0; i < poly.length; i++) {
          final a = poly[i], b = poly[(i + 1) % poly.length];
          final ex = b.x - a.x, ey = b.y - a.y;
          // Outward normal of a CCW polygon edge, rotated into view space.
          final nx = ey, ny = -ex;
          final nyr = nx * sinY + ny * cosY;
          if (nyr >= 0) continue; // faces away from the camera
          walls.add((depth((a.x + b.x) / 2, (a.y + b.y) / 2, z0), i));
        }
        walls.sort((p, q) => q.$1.compareTo(p.$1));
        for (final (_, i) in walls) {
          final a = poly[i], b = poly[(i + 1) % poly.length];
          final ex = b.x - a.x, ey = b.y - a.y;
          final len = math.sqrt(ex * ex + ey * ey);
          final lambert = len == 0
              ? 0.0
              : math.max(0.0, (ey * _light.x - ex * _light.y) / len);
          final wall = Path()
            ..moveTo(proj(a.x, a.y, z0).dx, proj(a.x, a.y, z0).dy)
            ..lineTo(proj(b.x, b.y, z0).dx, proj(b.x, b.y, z0).dy)
            ..lineTo(proj(b.x, b.y, z1).dx, proj(b.x, b.y, z1).dy)
            ..lineTo(proj(a.x, a.y, z1).dx, proj(a.x, a.y, z1).dy)
            ..close();
          canvas.drawPath(
              wall, fill..color = _shade(base, 0.68 + 0.3 * lambert));
          canvas.drawPath(wall, edge..color = _shade(base, 0.5));
          slabPath.addPath(wall, Offset.zero);
        }

        // Top cap: hidden when the next floor sits on the same outline.
        final next = si + 1 < t.slabs.length ? t.slabs[si + 1] : null;
        final covered = next != null && _samePolygon(next.polygon, s.polygon);
        final cap = Path();
        for (var i = 0; i < poly.length; i++) {
          final p = proj(poly[i].x, poly[i].y, z1);
          if (i == 0) {
            cap.moveTo(p.dx, p.dy);
          } else {
            cap.lineTo(p.dx, p.dy);
          }
        }
        cap.close();
        if (!covered || next.z * vs > z1 + 0.01) {
          canvas.drawPath(cap, fill..color = _shade(base, 1.06));
          canvas.drawPath(cap, edge..color = _shade(base, 0.55));
        }
        slabPath.addPath(cap, Offset.zero);
        hits.add(_Hit(slabPath, s));

        if (selected != null &&
            selected!.floorId == s.floorId &&
            selected!.towerId == s.towerId) {
          selectedOutline = slabPath;
        }
      }
      // Label above the tower's top centre.
      final last = t.slabs.last;
      var sx = 0.0, sy = 0.0;
      for (final p in last.polygon) {
        sx += p.x;
        sy += p.y;
      }
      labels.add((
        proj(sx / last.polygon.length, sy / last.polygon.length,
            (last.z + last.height) * vs),
        t
      ));
    }

    if (selectedOutline != null) {
      canvas.drawPath(
          selectedOutline,
          Paint()
            ..style = PaintingStyle.stroke
            ..strokeWidth = 2.6
            ..color = const Color(0xFF1D4ED8));
    }

    for (final (pos, t) in labels) {
      _drawLabel(canvas, pos, '${t.towerName} · ${t.progressPct.round()}%');
    }
  }

  static bool _samePolygon(List<PlanPoint> a, List<PlanPoint> b) {
    if (a.length != b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if ((a[i].x - b[i].x).abs() > 1e-6 || (a[i].y - b[i].y).abs() > 1e-6) {
        return false;
      }
    }
    return true;
  }

  void _drawLabel(Canvas canvas, Offset anchor, String text) {
    final tp = TextPainter(
      text: TextSpan(
          text: text,
          style: const TextStyle(
              fontSize: 11,
              fontWeight: FontWeight.w700,
              color: Color(0xFF0F172A))),
      textDirection: TextDirection.ltr,
      maxLines: 1,
      ellipsis: '…',
    )..layout(maxWidth: 160);
    final rect = Rect.fromCenter(
        center: anchor.translate(0, -16),
        width: tp.width + 14,
        height: tp.height + 6);
    final rr = RRect.fromRectAndRadius(rect, const Radius.circular(8));
    canvas.drawRRect(rr, Paint()..color = Colors.white.withValues(alpha: 0.92));
    canvas.drawRRect(
        rr,
        Paint()
          ..style = PaintingStyle.stroke
          ..color = const Color(0xFFCBD5E1));
    canvas.drawLine(anchor.translate(0, -16 + rect.height / 2), anchor,
        Paint()..color = const Color(0xFF94A3B8));
    tp.paint(canvas, Offset(rect.left + 7, rect.top + 3));
  }

  @override
  bool shouldRepaint(covariant _SitePainter old) =>
      old.site != site ||
      old.towerId != towerId ||
      old.mode != mode ||
      old.selected != selected ||
      old.yaw != yaw ||
      old.pitch != pitch ||
      old.zoom != zoom ||
      old.pan != pan;
}
