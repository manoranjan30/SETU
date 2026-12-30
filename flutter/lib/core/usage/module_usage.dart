import 'dart:convert';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// One module the user opened, per project ("Snag / Desnag" in Tower A).
class ModuleUse {
  /// Which hub the module lives in: quality, progress, ehs, design, planning.
  final String hub;

  /// The hub tile's title — also how the hub finds the tile to reopen.
  final String title;
  final int projectId;
  final String projectName;
  final int color;

  /// Usage score: +1 per open, halving every [ModuleUsage.halfLife], so
  /// what the user does now outweighs what they did months ago.
  final double score;
  final int lastUsedMs;

  const ModuleUse({
    required this.hub,
    required this.title,
    required this.projectId,
    required this.projectName,
    required this.color,
    required this.score,
    required this.lastUsedMs,
  });

  String get key => '$projectId|$hub|$title';

  /// Score as of [nowMs] (decayed since the last use).
  double scoreAt(int nowMs) {
    final days = (nowMs - lastUsedMs) / Duration.millisecondsPerDay;
    return score * math.pow(0.5, days / ModuleUsage.halfLife.inDays).toDouble();
  }

  Map<String, dynamic> toJson() => {
        'hub': hub,
        'title': title,
        'projectId': projectId,
        'projectName': projectName,
        'color': color,
        'score': score,
        'lastUsedMs': lastUsedMs,
      };

  static ModuleUse? fromJson(Map<String, dynamic> j) {
    try {
      return ModuleUse(
        hub: j['hub'] as String,
        title: j['title'] as String,
        projectId: j['projectId'] as int,
        projectName: j['projectName'] as String? ?? '',
        color: j['color'] as int? ?? 0xFF0F3460,
        score: (j['score'] as num).toDouble(),
        lastUsedMs: j['lastUsedMs'] as int,
      );
    } catch (_) {
      return null;
    }
  }
}

/// Learns which modules this user opens most, for the home page's
/// "Quick access" tiles. Stored on the phone only (per install / user).
class ModuleUsage {
  ModuleUsage._();
  static final ModuleUsage instance = ModuleUsage._();

  static const prefKey = 'setu_module_usage_v1';
  static const halfLife = Duration(days: 14);
  static const _maxEntries = 40;

  /// Clock, overridable in tests.
  @visibleForTesting
  int Function() nowMs = () => DateTime.now().millisecondsSinceEpoch;

  /// Bumps whenever usage changes, so the home tiles refresh.
  final ValueNotifier<int> changes = ValueNotifier(0);

  Map<String, ModuleUse>? _cache;

  Future<Map<String, ModuleUse>> _load() async {
    if (_cache != null) return _cache!;
    final out = <String, ModuleUse>{};
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(prefKey);
      if (raw != null) {
        for (final j in (jsonDecode(raw) as List).whereType<Map<String, dynamic>>()) {
          final u = ModuleUse.fromJson(j);
          if (u != null) out[u.key] = u;
        }
      }
    } catch (_) {}
    return _cache = out;
  }

  Future<void> record({
    required String hub,
    required String title,
    required int projectId,
    required String projectName,
    required Color color,
  }) async {
    final all = await _load();
    final now = nowMs();
    final key = '$projectId|$hub|$title';
    final prev = all[key];
    all[key] = ModuleUse(
      hub: hub,
      title: title,
      projectId: projectId,
      projectName: projectName,
      color: color.toARGB32(),
      score: (prev?.scoreAt(now) ?? 0) + 1,
      lastUsedMs: now,
    );
    // Keep the list small: drop the least-used.
    if (all.length > _maxEntries) {
      final sorted = all.values.toList()
        ..sort((a, b) => a.scoreAt(now).compareTo(b.scoreAt(now)));
      for (final u in sorted.take(all.length - _maxEntries)) {
        all.remove(u.key);
      }
    }
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.setString(
          prefKey, jsonEncode(all.values.map((u) => u.toJson()).toList()));
    } catch (_) {}
    changes.value++;
  }

  /// The [n] most-used modules right now (most used first).
  /// With [projectId], only modules used in that project.
  Future<List<ModuleUse>> top([int n = 4, int? projectId]) async {
    final all = await _load();
    final now = nowMs();
    final list = all.values
        .where((u) => projectId == null || u.projectId == projectId)
        .toList()
      ..sort((a, b) => b.scoreAt(now).compareTo(a.scoreAt(now)));
    return list.take(n).toList();
  }

  /// Forget everything (e.g. on logout — another person may sign in).
  Future<void> clear() async {
    _cache = {};
    try {
      final prefs = await SharedPreferences.getInstance();
      await prefs.remove(prefKey);
    } catch (_) {}
    changes.value++;
  }

  @visibleForTesting
  void resetForTest() => _cache = null;
}

/// Wraps a module hub page (Quality, Progress, EHS, Design, Planning).
/// Its tiles record each open in [ModuleUsage], and when the hub was
/// opened from a home "Quick access" tile ([openNext]) it opens that tile
/// straight away — still behind the hub's own permission checks: a tile
/// the user may no longer use simply isn't there, and the hub just shows.
class ModuleHubScope extends InheritedWidget {
  final String hub;
  final int projectId;
  final String projectName;

  const ModuleHubScope({
    super.key,
    required this.hub,
    required this.projectId,
    required this.projectName,
    required super.child,
  });

  static ModuleHubScope? maybeOf(BuildContext context) =>
      context.getInheritedWidgetOfExactType<ModuleHubScope>();

  // One-time "open this tile" request from a Quick-access tile. Expires
  // quickly so a later visit to the hub never opens anything by itself.
  static String? _pendingKey;
  static DateTime? _pendingAt;

  /// Call just before pushing the hub page for [use].
  static void openNext(ModuleUse use) {
    _pendingKey = use.key;
    _pendingAt = DateTime.now();
  }

  static bool _takePending(String key) {
    final at = _pendingAt;
    if (_pendingKey != key || at == null) return false;
    _pendingKey = null;
    _pendingAt = null;
    return DateTime.now().difference(at) < const Duration(seconds: 5);
  }

  /// The tap handler for a hub tile: records the use, then opens it.
  static VoidCallback tile(BuildContext context,
      {required String title, required Color color, required VoidCallback onTap}) {
    final scope = maybeOf(context);
    if (scope == null) return onTap;
    void open() {
      ModuleUsage.instance.record(
        hub: scope.hub,
        title: title,
        projectId: scope.projectId,
        projectName: scope.projectName,
        color: color,
      );
      onTap();
    }

    if (_takePending('${scope.projectId}|${scope.hub}|$title')) {
      SchedulerBinding.instance.addPostFrameCallback((_) {
        if (context.mounted) open();
      });
    }
    return open;
  }

  @override
  bool updateShouldNotify(ModuleHubScope oldWidget) => false;
}
