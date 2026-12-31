import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:setu_mobile/core/api/setu_api_client.dart';
import 'package:setu_mobile/core/network/network_status.dart';
import 'package:setu_mobile/core/storage/offline_blob_store.dart';
import 'package:setu_mobile/features/quality/data/material_receipt_parser.dart';

/// A material receipt as listed on the phone (trimmed server row).
class MaterialReceiptRow {
  final int id;
  final int? itpTemplateId;
  final String materialName;
  final String batchNumber;
  final String? supplier;
  final String? brand;
  final String? manufacturer;
  final String? grade;
  final String? quantity;
  final String? uom;
  final String? challanNumber;
  final String receivedDate;
  final String status;
  final int obligationCount;

  const MaterialReceiptRow({
    required this.id,
    required this.itpTemplateId,
    required this.materialName,
    required this.batchNumber,
    required this.receivedDate,
    required this.status,
    this.supplier,
    this.brand,
    this.manufacturer,
    this.grade,
    this.quantity,
    this.uom,
    this.challanNumber,
    this.obligationCount = 0,
  });

  factory MaterialReceiptRow.fromJson(Map<String, dynamic> j) {
    String? s(String k) {
      final v = j[k];
      if (v == null) return null;
      final t = v.toString().trim();
      return t.isEmpty ? null : t;
    }

    return MaterialReceiptRow(
      id: (j['id'] as num?)?.toInt() ?? 0,
      itpTemplateId: (j['itpTemplateId'] as num?)?.toInt(),
      materialName: s('materialName') ?? '',
      batchNumber: s('batchNumber') ?? '',
      supplier: s('supplier'),
      brand: s('brand'),
      manufacturer: s('manufacturer'),
      grade: s('grade'),
      quantity: s('quantity'),
      uom: s('uom'),
      challanNumber: s('challanNumber'),
      receivedDate: s('receivedDate') ?? '',
      status: s('status') ?? 'RECEIVED',
      obligationCount: (j['obligations'] is List)
          ? (j['obligations'] as List).length
          : (j['obligationCount'] as num?)?.toInt() ?? 0,
    );
  }

  Map<String, dynamic> toJson() => {
        'id': id,
        'itpTemplateId': itpTemplateId,
        'materialName': materialName,
        'batchNumber': batchNumber,
        'supplier': supplier,
        'brand': brand,
        'manufacturer': manufacturer,
        'grade': grade,
        'quantity': quantity,
        'uom': uom,
        'challanNumber': challanNumber,
        'receivedDate': receivedDate,
        'status': status,
        'obligationCount': obligationCount,
      };

  bool get hasItp => itpTemplateId != null && status != 'NO_ACTIVE_ITP';
}

/// What the phone knows about a project's material receipts: active ITP
/// plans and earlier receipts. Used for the list, for the scan matcher and
/// for "previously entered" suggestions — all computed on the phone.
class MaterialReceiptData {
  final List<ItpMaterial> itps; // ACTIVE plans only
  final List<MaterialReceiptRow> receipts; // newest first
  final DateTime fetchedAt;

  const MaterialReceiptData(
      {required this.itps, required this.receipts, required this.fetchedAt});

  static final empty = MaterialReceiptData(
      itps: const [], receipts: const [], fetchedAt: DateTime(2000));

  /// Distinct values of one field, most used first (ties: most recent).
  List<String> valuesOf(String? Function(MaterialReceiptRow r) pick) {
    final count = <String, int>{};
    final firstSeen = <String, int>{};
    final canonical = <String, String>{};
    for (var i = 0; i < receipts.length; i++) {
      final v = pick(receipts[i])?.trim();
      if (v == null || v.isEmpty) continue;
      final k = v.toLowerCase();
      canonical.putIfAbsent(k, () => v);
      count[k] = (count[k] ?? 0) + 1;
      firstSeen.putIfAbsent(k, () => i);
    }
    final keys = count.keys.toList()
      ..sort((a, b) {
        final c = count[b]!.compareTo(count[a]!);
        return c != 0 ? c : firstSeen[a]!.compareTo(firstSeen[b]!);
      });
    return [for (final k in keys) canonical[k]!];
  }

  ReceiptHistory get history => ReceiptHistory(
        materials: {
          ...itps.map((t) => t.materialName),
          ...valuesOf((r) => r.materialName),
        }.toList(),
        suppliers: valuesOf((r) => r.supplier),
        brands: valuesOf((r) => r.brand),
        manufacturers: valuesOf((r) => r.manufacturer),
        grades: valuesOf((r) => r.grade),
        uoms: valuesOf((r) => r.uom),
      );

  /// Most recent receipt of the same material (to pre-fill repeat deliveries).
  MaterialReceiptRow? lastFor(String materialName) {
    final m = materialName.trim().toLowerCase();
    if (m.isEmpty) return null;
    for (final r in receipts) {
      if (r.materialName.trim().toLowerCase() == m) return r;
    }
    return null;
  }

  ItpMaterial? itpForName(String materialName) {
    final m = materialName.trim().toLowerCase();
    for (final t in itps) {
      if (t.materialName.trim().toLowerCase() == m ||
          (t.materialCode ?? '').trim().toLowerCase() == m) {
        return t;
      }
    }
    return null;
  }

  Map<String, dynamic> toJson() => {
        'fetchedAt': fetchedAt.toIso8601String(),
        'itps': [
          for (final t in itps)
            {
              'id': t.id,
              'materialName': t.materialName,
              'materialCode': t.materialCode,
              'defaultUom': t.defaultUom,
              'alternateUoms': t.alternateUoms,
            }
        ],
        'receipts': [for (final r in receipts) r.toJson()],
      };

  factory MaterialReceiptData.fromJson(Map<String, dynamic> j) =>
      MaterialReceiptData(
        fetchedAt: DateTime.tryParse(j['fetchedAt']?.toString() ?? '') ??
            DateTime(2000),
        itps: [
          for (final t in (j['itps'] as List? ?? const [])
              .whereType<Map<String, dynamic>>())
            itpFromJson(t)
        ],
        receipts: [
          for (final r in (j['receipts'] as List? ?? const [])
              .whereType<Map<String, dynamic>>())
            MaterialReceiptRow.fromJson(r)
        ],
      );

  static ItpMaterial itpFromJson(Map<String, dynamic> t) => ItpMaterial(
        id: (t['id'] as num?)?.toInt() ?? 0,
        materialName: (t['materialName'] ?? '').toString(),
        materialCode: t['materialCode']?.toString(),
        defaultUom: t['defaultUom']?.toString(),
        alternateUoms: [
          for (final u in (t['alternateUoms'] as List? ?? const []))
            u.toString()
        ],
      );
}

/// Loads [MaterialReceiptData] with a "fetch once, reuse" policy:
/// - the phone copy is used straight away (and offline);
/// - the server is asked again only when the copy is older than
///   [maxAge] or the user pulls to refresh — never per keystroke or scan.
class MaterialReceiptRepository {
  final SetuApiClient _api;
  MaterialReceiptRepository(this._api);

  static const maxAge = Duration(hours: 6);
  static String _key(int projectId) => 'material_receipts_kb_$projectId';

  /// In-memory copy per project for this app session.
  static final Map<int, MaterialReceiptData> _memory = {};

  Future<MaterialReceiptData?> cached(int projectId) async {
    final mem = _memory[projectId];
    if (mem != null) return mem;
    try {
      final raw = await OfflineBlobStore.instance.read(_key(projectId));
      if (raw == null) return null;
      final d =
          MaterialReceiptData.fromJson(jsonDecode(raw) as Map<String, dynamic>);
      _memory[projectId] = d;
      return d;
    } catch (_) {
      return null;
    }
  }

  bool isStale(MaterialReceiptData? d) =>
      d == null || DateTime.now().difference(d.fetchedAt) > maxAge;

  /// Two requests (ITP plans + receipts), run in a quiet network zone so a
  /// slow refresh never shows the "network is slow" strip.
  Future<MaterialReceiptData> refresh(int projectId) async {
    final results = await NetworkStatus.quiet(() => Future.wait([
          _api.getMaterialItps(projectId),
          _api.getMaterialReceipts(projectId),
        ]));
    final itps = [
      for (final t in results[0])
        // Servers before the ITP lifecycle send no status: treat as usable.
        if (t['status'] == null || t['status'].toString().toUpperCase() == 'ACTIVE')
          MaterialReceiptData.itpFromJson(t)
    ];
    final receipts = [
      for (final r in results[1]) MaterialReceiptRow.fromJson(r)
    ]..sort((a, b) {
        final c = b.receivedDate.compareTo(a.receivedDate);
        return c != 0 ? c : b.id.compareTo(a.id);
      });
    final data = MaterialReceiptData(
        itps: itps, receipts: receipts, fetchedAt: DateTime.now());
    await _save(projectId, data);
    return data;
  }

  /// Cached copy if fresh, otherwise a refresh (falling back to the cache
  /// when offline).
  Future<MaterialReceiptData> load(int projectId, {bool force = false}) async {
    final c = await cached(projectId);
    if (!force && !isStale(c)) return c!;
    try {
      return await refresh(projectId);
    } catch (e) {
      if (c != null) return c;
      rethrow;
    }
  }

  /// Creates the receipt; on success the new row is added to the phone copy
  /// so it shows up in lists and suggestions without another fetch.
  Future<MaterialReceiptRow> create(
      int projectId, Map<String, dynamic> body) async {
    final saved = await _api.createMaterialReceipt(projectId, body);
    final row = MaterialReceiptRow.fromJson(saved);
    final c = await cached(projectId);
    if (c != null) {
      await _save(
          projectId,
          MaterialReceiptData(
              itps: c.itps,
              receipts: [row, ...c.receipts],
              fetchedAt: c.fetchedAt));
    }
    return row;
  }

  Future<void> _save(int projectId, MaterialReceiptData d) async {
    _memory[projectId] = d;
    try {
      await OfflineBlobStore.instance
          .write(_key(projectId), jsonEncode(d.toJson()));
    } catch (e) {
      debugPrint('[MaterialReceipts] cache write failed: $e');
    }
  }

  @visibleForTesting
  static void clearMemory() => _memory.clear();
}
