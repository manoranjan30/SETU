import 'package:flutter/foundation.dart';
import 'package:setu_mobile/core/api/setu_api_client.dart';
import 'package:setu_mobile/core/network/network_status.dart';

/// BOQ item rates (₹ per unit) for a project, so progress can be weighted by
/// value: an activity's % = completed value ÷ total value, and blocks,
/// towers and floors roll up the same way.
///
/// The execution-ready endpoint has quantities but no rates, so the rates come
/// from the WO items tree (`/workdoc/mapper/wo-items/:projectId`), which lists
/// every work-order item with its BOQ item and rate. Read-only: nothing here
/// changes the backend.
class BoqRateBook {
  BoqRateBook._();
  static final BoqRateBook instance = BoqRateBook._();

  /// Bumped whenever rates change so widgets can rebuild.
  final ValueNotifier<int> version = ValueNotifier(0);

  int? _projectId;
  Map<int, double> _rates = const {};
  final Set<int> _loading = {};

  /// Rate of [boqItemId] in the loaded project, or null when unknown.
  double? rateFor(int boqItemId) {
    final r = _rates[boqItemId];
    return (r != null && r > 0) ? r : null;
  }

  bool get hasRates => _rates.isNotEmpty;

  @visibleForTesting
  void setRates(int projectId, Map<int, double> rates) {
    _projectId = projectId;
    _rates = rates;
    version.value++;
  }

  /// Loads the rates for [projectId] (once per project; errors are ignored —
  /// without rates progress falls back to quantity-based %).
  Future<void> ensureLoaded(int projectId, SetuApiClient api) async {
    if (_projectId == projectId && _rates.isNotEmpty) return;
    if (!_loading.add(projectId)) return;
    try {
      final raw = await NetworkStatus.quiet(() => api.getWoItemsTree(projectId));
      final rates = parseWoTreeRates(raw);
      if (rates.isNotEmpty || _projectId != projectId) {
        setRates(projectId, rates);
      }
    } catch (e) {
      debugPrint('[BoqRateBook] rates unavailable for $projectId: $e');
    } finally {
      _loading.remove(projectId);
    }
  }

  /// boqItemId → rate from the WO items tree. When several work orders carry
  /// the same BOQ item, the quantity-weighted average rate is used.
  static Map<int, double> parseWoTreeRates(dynamic raw) {
    final amount = <int, double>{};
    final qty = <int, double>{};
    final plain = <int, double>{};
    void addItem(int boqId, dynamic item) {
      if (item is! Map) return;
      final rate = _num(item['rate']);
      if (rate <= 0) return;
      final q = _num(item['qty']);
      plain.putIfAbsent(boqId, () => rate);
      if (q > 0) {
        amount[boqId] = (amount[boqId] ?? 0) + rate * q;
        qty[boqId] = (qty[boqId] ?? 0) + q;
      }
    }

    if (raw is! List) return const {};
    for (final v in raw) {
      if (v is! Map) continue;
      for (final wo in (v['workOrders'] as List? ?? const [])) {
        if (wo is! Map) continue;
        for (final b in (wo['boqItems'] as List? ?? const [])) {
          if (b is! Map) continue;
          final boqId = (b['boqItemId'] as num?)?.toInt() ?? 0;
          if (boqId == 0) continue;
          for (final i in (b['directWoItems'] as List? ?? const [])) {
            addItem(boqId, i);
          }
          for (final s in (b['subItems'] as List? ?? const [])) {
            if (s is! Map) continue;
            addItem(boqId, s['woItem']);
            for (final m in (s['measurements'] as List? ?? const [])) {
              addItem(boqId, m);
            }
          }
        }
      }
    }
    final out = <int, double>{};
    for (final id in plain.keys) {
      final q = qty[id] ?? 0;
      out[id] = q > 0 ? amount[id]! / q : plain[id]!;
    }
    return out;
  }

  static double _num(dynamic v) {
    if (v is num) return v.toDouble();
    if (v is String) return double.tryParse(v) ?? 0;
    return 0;
  }
}
