import 'package:flutter/material.dart';
import 'package:setu_mobile/core/api/setu_api_client.dart';
import 'package:setu_mobile/core/auth/permission_service.dart';
import 'package:setu_mobile/features/quality/data/material_receipt_repository.dart';
import 'package:setu_mobile/features/quality/presentation/pages/material_receipt_form_page.dart';
import 'package:setu_mobile/injection_container.dart';

/// Material receipts of a project. Each receipt is linked to the active ITP
/// of its material, and the server schedules the ITP's tests for it.
class MaterialReceiptsPage extends StatefulWidget {
  final int projectId;
  final String projectName;
  const MaterialReceiptsPage(
      {super.key, required this.projectId, required this.projectName});

  @override
  State<MaterialReceiptsPage> createState() => _MaterialReceiptsPageState();
}

class _MaterialReceiptsPageState extends State<MaterialReceiptsPage> {
  late final MaterialReceiptRepository _repo =
      MaterialReceiptRepository(sl<SetuApiClient>());
  MaterialReceiptData? _data;
  bool _loading = true;
  String? _error;
  String _query = '';

  @override
  void initState() {
    super.initState();
    _init();
  }

  /// Phone copy first (instant, offline); server only when it is stale.
  Future<void> _init() async {
    final cached = await _repo.cached(widget.projectId);
    if (!mounted) return;
    if (cached != null) {
      setState(() {
        _data = cached;
        _loading = false;
      });
    }
    if (_repo.isStale(cached)) await _refresh(silent: cached != null);
  }

  Future<void> _refresh({bool silent = false}) async {
    if (!silent) setState(() => _loading = _data == null);
    try {
      final d = await _repo.load(widget.projectId, force: true);
      if (mounted) {
        setState(() {
          _data = d;
          _error = null;
        });
      }
    } catch (e) {
      if (mounted && _data == null) {
        setState(() => _error =
            'Could not load receipts. Check the connection and pull to retry.');
      }
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _openForm({required bool scan}) async {
    final data = _data ?? MaterialReceiptData.empty;
    final saved = await Navigator.push<bool>(
      context,
      MaterialPageRoute(
        builder: (_) => MaterialReceiptFormPage(
          projectId: widget.projectId,
          data: data,
          startWithScan: scan,
        ),
      ),
    );
    if (saved == true) {
      final d = await _repo.cached(widget.projectId);
      if (mounted && d != null) setState(() => _data = d);
    }
  }

  @override
  Widget build(BuildContext context) {
    final ps = PermissionService.of(context);
    final rows = (_data?.receipts ?? const <MaterialReceiptRow>[]).where((r) {
      if (_query.isEmpty) return true;
      final q = _query.toLowerCase();
      return [
        r.materialName,
        r.batchNumber,
        r.supplier,
        r.challanNumber,
        r.brand
      ].whereType<String>().any((v) => v.toLowerCase().contains(q));
    }).toList();

    return Scaffold(
      appBar: AppBar(title: const Text('Material Receipts')),
      floatingActionButton: ps.canCreateMaterialReceipt
          ? Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                  FloatingActionButton.small(
                    heroTag: 'manual_receipt',
                    tooltip: 'Enter manually',
                    onPressed: () => _openForm(scan: false),
                    child: const Icon(Icons.edit_note),
                  ),
                  const SizedBox(height: 10),
                  FloatingActionButton.extended(
                    heroTag: 'scan_receipt',
                    onPressed: () => _openForm(scan: true),
                    icon: const Icon(Icons.document_scanner_outlined),
                    label: const Text('Scan invoice'),
                  ),
                ])
          : null,
      body: RefreshIndicator(
        onRefresh: () => _refresh(silent: true),
        child: _loading && _data == null
            ? const Center(child: CircularProgressIndicator())
            : ListView(
                padding: const EdgeInsets.fromLTRB(12, 8, 12, 140),
                children: [
                  if (_error != null)
                    Padding(
                      padding: const EdgeInsets.all(24),
                      child: Text(_error!, textAlign: TextAlign.center),
                    ),
                  if (_data != null) ...[
                    TextField(
                      decoration: const InputDecoration(
                        hintText: 'Search material, batch, supplier, invoice…',
                        prefixIcon: Icon(Icons.search, size: 18),
                        isDense: true,
                        border: OutlineInputBorder(),
                      ),
                      onChanged: (v) => setState(() => _query = v.trim()),
                    ),
                    const SizedBox(height: 6),
                    Text(
                      '${_data!.receipts.length} receipts · ${_data!.itps.length} active ITPs',
                      style: const TextStyle(
                          fontSize: 11, color: Color(0xFF64748B)),
                    ),
                    const SizedBox(height: 6),
                    if (rows.isEmpty)
                      const Padding(
                        padding: EdgeInsets.all(32),
                        child: Text(
                            'No receipts yet. Tap "Scan invoice" to log one.',
                            textAlign: TextAlign.center),
                      ),
                    for (final r in rows) _ReceiptCard(row: r),
                  ],
                ],
              ),
      ),
    );
  }
}

class _ReceiptCard extends StatelessWidget {
  final MaterialReceiptRow row;
  const _ReceiptCard({required this.row});

  @override
  Widget build(BuildContext context) {
    final ok = row.hasItp;
    final color = ok ? const Color(0xFF16A34A) : const Color(0xFFD97706);
    final qty = [row.quantity, row.uom].whereType<String>().join(' ');
    return Card(
      margin: const EdgeInsets.only(bottom: 8),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            Expanded(
              child: Text(row.materialName,
                  style: const TextStyle(
                      fontWeight: FontWeight.w700, fontSize: 14)),
            ),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
              decoration: BoxDecoration(
                color: color.withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(10),
              ),
              child: Text(
                ok
                    ? (row.obligationCount > 0
                        ? '${row.obligationCount} tests'
                        : row.status)
                    : 'No active ITP',
                style: TextStyle(
                    fontSize: 11, color: color, fontWeight: FontWeight.w700),
              ),
            ),
          ]),
          const SizedBox(height: 4),
          Text(
            [
              'Batch ${row.batchNumber}',
              if (qty.isNotEmpty) qty,
              row.receivedDate,
            ].join(' · '),
            style: const TextStyle(fontSize: 12, color: Color(0xFF334155)),
          ),
          if (row.supplier != null || row.challanNumber != null)
            Text(
              [
                row.supplier,
                if (row.challanNumber != null) 'Inv ${row.challanNumber}'
              ].whereType<String>().join(' · '),
              style: const TextStyle(fontSize: 12, color: Color(0xFF64748B)),
            ),
        ]),
      ),
    );
  }
}
