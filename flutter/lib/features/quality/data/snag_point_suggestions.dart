import 'dart:convert';

import 'package:setu_mobile/core/sync/snag_offline_cache.dart';
import 'package:setu_mobile/core/sync/sync_service.dart';

/// One previously used snag point offered while typing a new one.
class SnagPointSuggestion {
  final String title;
  final String? description;
  final String? priority;

  /// Where it was seen most — e.g. "Flooring" — shown as a hint.
  final String? trade;

  /// How many times this title has been used across the project.
  final int uses;

  /// True when it comes from the admin-configured common points.
  final bool isCommonPoint;

  const SnagPointSuggestion({
    required this.title,
    this.description,
    this.priority,
    this.trade,
    this.uses = 0,
    this.isCommonPoint = false,
  });
}

/// Builds the "similar snag points" list for the raise form from data that is
/// already on the phone (works offline):
/// - every snag point in every cached unit of the project (all lists, all
///   rounds) — the offline downloader caches all started units;
/// - points raised offline that are still waiting in the sync queue;
/// - common points configured for any activity in any process step.
class SnagPointSuggestions {
  final List<SnagPointSuggestion> _all;

  SnagPointSuggestions._(this._all);

  /// For tests and as a placeholder before [load] completes.
  factory SnagPointSuggestions.of(List<SnagPointSuggestion> items) =
      SnagPointSuggestions._;

  static Future<SnagPointSuggestions> load({
    required int projectId,
    SyncService? syncService,
  }) async {
    final byKey = <String, _Acc>{};

    void add(String? title,
        {String? description, String? priority, String? trade, bool common = false}) {
      final t = title?.trim();
      if (t == null || t.isEmpty) return;
      final key = normalise(t);
      final acc = byKey.putIfAbsent(key, () => _Acc(t));
      if (common) {
        acc.common = true;
      } else {
        acc.uses++;
      }
      acc.description ??= (description?.trim().isEmpty ?? true) ? null : description!.trim();
      acc.priority ??= priority;
      if (trade != null && trade.trim().isNotEmpty) {
        acc.trades.update(trade.trim(), (n) => n + 1, ifAbsent: () => 1);
      }
    }

    try {
      final cache = await SnagOfflineCache.create();

      // Configured common points (all steps, all activities).
      final overview = cache.readOverview(projectId);
      if (overview != null) {
        for (final step in overview.$1.whereType<Map<String, dynamic>>()) {
          for (final act in (step['activities'] as List<dynamic>? ?? const [])
              .whereType<Map<String, dynamic>>()) {
            final actName = (act['customActivityName'] ??
                    (act['activity'] as Map<String, dynamic>?)?['activityName'])
                ?.toString();
            for (final pt in (act['commonPoints'] as List<dynamic>? ?? const [])
                .whereType<Map<String, dynamic>>()) {
              add(pt['title'] as String?,
                  description: pt['description'] as String?,
                  priority: pt['severity'] as String?,
                  trade: actName,
                  common: true);
            }
          }
        }
      }

      // Points from every cached unit of this project.
      for (final list in cache.readAllListDetails()) {
        final pid = list['projectId'];
        if (pid is int && pid != projectId) continue;
        for (final round in (list['rounds'] as List<dynamic>? ?? const [])
            .whereType<Map<String, dynamic>>()) {
          for (final item in (round['items'] as List<dynamic>? ?? const [])
              .whereType<Map<String, dynamic>>()) {
            add(item['defectTitle'] as String?,
                description: item['defectDescription'] as String?,
                priority: item['priority'] as String?,
                trade: item['trade'] as String?);
          }
        }
      }
    } catch (_) {}

    // Points raised offline, not yet on the server.
    if (syncService != null) {
      try {
        final rows = await syncService.pendingQueueItems(prefix: 'snag_item_raise');
        for (final row in rows) {
          final p = jsonDecode(row.payload) as Map<String, dynamic>;
          if (p['projectId'] is int && p['projectId'] != projectId) continue;
          add(p['defectTitle'] as String?,
              description: p['defectDescription'] as String?,
              priority: p['priority'] as String?,
              trade: p['trade'] as String?);
        }
      } catch (_) {}
    }

    return SnagPointSuggestions._(byKey.values.map((a) => a.build()).toList());
  }

  static String normalise(String s) =>
      s.toLowerCase().replaceAll(RegExp(r'\s+'), ' ').trim();

  bool get isEmpty => _all.isEmpty;

  /// Best matches for what the user has typed: whole-title prefix first,
  /// then any word starting with the query, then contains; ties broken by
  /// how often the point has been used. Every typed word must appear.
  List<SnagPointSuggestion> search(String query, {int limit = 8}) {
    final q = normalise(query);
    if (q.isEmpty) return const [];
    final words = q.split(' ');
    final scored = <(int, SnagPointSuggestion)>[];
    for (final s in _all) {
      final t = normalise(s.title);
      if (t == q) continue; // already typed exactly
      if (!words.every(t.contains)) continue;
      final int rank;
      if (t.startsWith(q)) {
        rank = 0;
      } else if (t.split(' ').any((w) => w.startsWith(words.first))) {
        rank = 1;
      } else {
        rank = 2;
      }
      scored.add((rank, s));
    }
    scored.sort((a, b) {
      final r = a.$1.compareTo(b.$1);
      if (r != 0) return r;
      final u = (b.$2.uses + (b.$2.isCommonPoint ? 1 : 0))
          .compareTo(a.$2.uses + (a.$2.isCommonPoint ? 1 : 0));
      if (u != 0) return u;
      return a.$2.title.length.compareTo(b.$2.title.length);
    });
    return scored.take(limit).map((e) => e.$2).toList();
  }
}

class _Acc {
  final String title;
  String? description;
  String? priority;
  int uses = 0;
  bool common = false;
  final Map<String, int> trades = {};

  _Acc(this.title);

  SnagPointSuggestion build() {
    String? trade;
    if (trades.isNotEmpty) {
      trade = (trades.entries.toList()..sort((a, b) => b.value.compareTo(a.value))).first.key;
    }
    return SnagPointSuggestion(
      title: title,
      description: description,
      priority: priority,
      trade: trade,
      uses: uses,
      isCommonPoint: common,
    );
  }
}
