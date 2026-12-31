import 'dart:io';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import 'package:setu_mobile/core/api/api_exceptions.dart';
import 'package:setu_mobile/core/api/setu_api_client.dart';
import 'package:setu_mobile/core/auth/permission_service.dart';
import 'package:setu_mobile/core/media/batch_slip_ocr_service.dart';
import 'package:setu_mobile/core/media/photo_compressor.dart';
import 'package:setu_mobile/features/quality/data/material_receipt_parser.dart';
import 'package:setu_mobile/features/quality/data/material_receipt_repository.dart';
import 'package:setu_mobile/injection_container.dart';

/// Log a material receipt — scan the invoice / challan and let the phone fill
/// the form (on-device OCR + project knowledge), then check and save.
///
/// Colour of each field:
///   green  = read confidently (labelled on the document or matched a
///            known project value)
///   amber  = please check (guessed by shape, partial match, or copied from
///            the last receipt)
///   red    = required but not found
/// A field the user edits loses its colour — it is now the user's value.
class MaterialReceiptFormPage extends StatefulWidget {
  final int projectId;
  final MaterialReceiptData data;
  final bool startWithScan;

  const MaterialReceiptFormPage({
    super.key,
    required this.projectId,
    required this.data,
    this.startWithScan = false,
  });

  @override
  State<MaterialReceiptFormPage> createState() =>
      _MaterialReceiptFormPageState();
}

enum _Mark { none, sure, check, missing }

class _MaterialReceiptFormPageState extends State<MaterialReceiptFormPage> {
  static const _green = Color(0xFF16A34A);
  static const _amber = Color(0xFFD97706);
  static const _red = Color(0xFFDC2626);

  final _formKey = GlobalKey<FormState>();
  final _ocr = BatchSlipOcrService();
  late final MaterialReceiptRepository _repo =
      MaterialReceiptRepository(sl<SetuApiClient>());

  final _c = <String, TextEditingController>{
    for (final k in [
      ReceiptKeys.materialName,
      ReceiptKeys.batchNumber,
      ReceiptKeys.challanNumber,
      ReceiptKeys.quantity,
      ReceiptKeys.uom,
      ReceiptKeys.brand,
      ReceiptKeys.grade,
      ReceiptKeys.supplier,
      ReceiptKeys.manufacturer,
      ReceiptKeys.lotNumber,
      ReceiptKeys.manufactureDate,
      ReceiptKeys.packingWeekNo,
    ])
      k: TextEditingController(),
  };
  final _marks = <String, _Mark>{};
  final _notes = <String, String>{};
  final _focus = <String, FocusNode>{};

  ItpMaterial? _itp;
  DateTime _receivedDate = DateTime.now();
  String? _invoicePath;
  bool _scanning = false;
  bool _saving = false;
  String? _scanSummary;
  bool _settingProgrammatically = false;

  late final ReceiptHistory _history = widget.data.history;

  @override
  void initState() {
    super.initState();
    for (final e in _c.entries) {
      _focus[e.key] = FocusNode()..addListener(() => setState(() {}));
      e.value.addListener(() {
        if (_settingProgrammatically) return;
        // The user typed: it is their value now.
        if (_marks[e.key] != null && _marks[e.key] != _Mark.none) {
          setState(() {
            _marks[e.key] = _Mark.none;
            _notes.remove(e.key);
          });
        }
      });
    }
    if (widget.startWithScan) {
      WidgetsBinding.instance
          .addPostFrameCallback((_) => _scan(ImageSource.camera));
    }
  }

  @override
  void dispose() {
    _ocr.close();
    for (final c in _c.values) {
      c.dispose();
    }
    for (final f in _focus.values) {
      f.dispose();
    }
    super.dispose();
  }

  void _set(String key, String? value, _Mark mark, [String? note]) {
    _settingProgrammatically = true;
    _c[key]!.text = value ?? '';
    _settingProgrammatically = false;
    _marks[key] = mark;
    if (note != null) {
      _notes[key] = note;
    } else {
      _notes.remove(key);
    }
  }

  // ── Scan ────────────────────────────────────────────────────────────────

  Future<void> _scan(ImageSource source) async {
    final picked = await ImagePicker().pickImage(
      source: source,
      maxWidth: PhotoCompressor.captureMaxPx,
      maxHeight: PhotoCompressor.captureMaxPx,
      imageQuality: 92,
    );
    if (picked == null || !mounted) return;
    setState(() {
      _scanning = true;
      _invoicePath = picked.path;
    });
    try {
      final text = await _ocr.recognizeText(picked.path);
      final parsed =
          parseMaterialReceipt(text, itps: widget.data.itps, history: _history);
      if (!mounted) return;
      setState(() {
        for (final key in _c.keys) {
          final f = parsed[key];
          if (f.found) {
            _set(
                key,
                f.value,
                f.confidence == ReceiptFieldConfidence.high
                    ? _Mark.sure
                    : _Mark.check,
                f.note);
          }
        }
        if (parsed.itp != null) _itp = parsed.itp;
        _itp ??= widget.data.itpForName(_c[ReceiptKeys.materialName]!.text);
        _fillFromLast(onlyEmpty: true);
        _markMissingRequired();
        _scanSummary = text.trim().isEmpty
            ? 'No text found — retake the photo in good light, flat and in focus.'
            : '${parsed.confidentCount} fields read confidently · '
                '${parsed.checkCount} to check';
      });
    } catch (e) {
      if (mounted) {
        setState(() => _scanSummary =
            'Could not read the photo. You can fill the form by hand.');
      }
    } finally {
      if (mounted) setState(() => _scanning = false);
    }
  }

  /// Repeat deliveries: copy supplier / brand / manufacturer / grade / unit
  /// from the last receipt of this material (amber — please check).
  void _fillFromLast({required bool onlyEmpty}) {
    final last = widget.data.lastFor(_c[ReceiptKeys.materialName]!.text);
    if (last == null) return;
    void take(String key, String? v) {
      if (v == null || v.isEmpty) return;
      if (onlyEmpty && _c[key]!.text.trim().isNotEmpty) return;
      _set(key, v, _Mark.check, 'From last receipt (${last.receivedDate})');
    }

    take(ReceiptKeys.supplier, last.supplier);
    take(ReceiptKeys.brand, last.brand);
    take(ReceiptKeys.manufacturer, last.manufacturer);
    take(ReceiptKeys.grade, last.grade);
    take(ReceiptKeys.uom, last.uom);
  }

  void _markMissingRequired() {
    for (final k in [ReceiptKeys.materialName, ReceiptKeys.batchNumber]) {
      if (_c[k]!.text.trim().isEmpty) {
        _marks[k] = _Mark.missing;
        _notes[k] = 'Not found on the document — please enter';
      }
    }
  }

  // ── Save ────────────────────────────────────────────────────────────────

  String _ymd(DateTime d) =>
      '${d.year}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

  Future<void> _save() async {
    if (!_formKey.currentState!.validate()) return;
    final canAttach = PermissionService.of(context).canUploadMaterialEvidence;
    final unchecked = _marks.entries
        .where(
            (e) => e.value == _Mark.check && _c[e.key]!.text.trim().isNotEmpty)
        .length;
    if (unchecked > 0) {
      final ok = await showDialog<bool>(
        context: context,
        builder: (ctx) => AlertDialog(
          title: const Text('Check amber fields?'),
          content:
              Text('$unchecked field${unchecked == 1 ? '' : 's'} marked amber '
                  'were guessed and not checked yet. Save anyway?'),
          actions: [
            TextButton(
                onPressed: () => Navigator.pop(ctx, false),
                child: const Text('Review')),
            FilledButton(
                onPressed: () => Navigator.pop(ctx, true),
                child: const Text('Save')),
          ],
        ),
      );
      if (ok != true) return;
    }

    String? t(String k) {
      final v = _c[k]!.text.trim();
      return v.isEmpty ? null : v;
    }

    _itp ??= widget.data.itpForName(_c[ReceiptKeys.materialName]!.text);
    final body = <String, dynamic>{
      if (_itp != null) 'itpTemplateId': _itp!.id,
      'materialName': t(ReceiptKeys.materialName),
      'batchNumber': t(ReceiptKeys.batchNumber),
      'receivedDate': _ymd(_receivedDate),
      for (final k in [
        ReceiptKeys.challanNumber,
        ReceiptKeys.uom,
        ReceiptKeys.brand,
        ReceiptKeys.grade,
        ReceiptKeys.supplier,
        ReceiptKeys.manufacturer,
        ReceiptKeys.lotNumber,
        ReceiptKeys.manufactureDate,
        ReceiptKeys.packingWeekNo,
      ])
        if (t(k) != null) k: t(k),
      if (t(ReceiptKeys.quantity) != null) 'quantity': t(ReceiptKeys.quantity),
    };

    setState(() => _saving = true);
    try {
      final row = await _repo.create(widget.projectId, body);
      var invoiceNote = '';
      if (_invoicePath != null &&
          File(_invoicePath!).existsSync() &&
          canAttach) {
        try {
          await sl<SetuApiClient>().uploadMaterialReceiptEvidence(
            projectId: widget.projectId,
            receiptId: row.id,
            filePath: _invoicePath!,
            description: 'Invoice / challan scanned on mobile',
          );
          invoiceNote = '\nInvoice photo attached.';
        } catch (_) {
          invoiceNote =
              '\nReceipt saved, but the invoice photo could not be attached.';
        }
      }
      if (!mounted) return;
      await showDialog<void>(
        context: context,
        builder: (ctx) => AlertDialog(
          icon: Icon(
              row.hasItp
                  ? Icons.verified_outlined
                  : Icons.warning_amber_rounded,
              color: row.hasItp ? _green : _amber,
              size: 36),
          title: Text(row.hasItp ? 'Receipt saved' : 'Saved without ITP'),
          content: Text(row.hasItp
              ? '${row.obligationCount} test check${row.obligationCount == 1 ? '' : 's'} '
                  'created as per the ITP for ${row.materialName}.$invoiceNote'
              : 'No active ITP was found for "${row.materialName}", so no tests were '
                  'scheduled. Ask the quality team to activate an ITP for this material.'
                  '$invoiceNote'),
          actions: [
            FilledButton(
                onPressed: () => Navigator.pop(ctx), child: const Text('OK')),
          ],
        ),
      );
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        backgroundColor: _red,
        duration: const Duration(seconds: 6),
        content: Text(
            'Not saved — ${_errorText(e)}. Your entries are kept; try again.'),
      ));
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  String _errorText(Object e) {
    final inner = e is DioException ? e.error : e;
    if (inner is ApiException) return inner.message;
    if (e is DioException && e.response == null)
      return 'no connection to the server';
    return 'something went wrong';
  }

  // ── UI ──────────────────────────────────────────────────────────────────

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Material Receipt')),
      body: Form(
        key: _formKey,
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 100),
          children: [
            _scanCard(),
            const SizedBox(height: 12),
            _legend(),
            const SizedBox(height: 12),
            _itpPicker(),
            const SizedBox(height: 10),
            _field(ReceiptKeys.materialName, 'Material *',
                suggestions: _history.materials, required: true, onPicked: (v) {
              setState(() {
                _itp = widget.data.itpForName(v) ?? _itp;
                _fillFromLast(onlyEmpty: true);
              });
            }),
            _field(ReceiptKeys.batchNumber, 'Batch / heat no. *',
                required: true),
            _field(ReceiptKeys.challanNumber, 'Invoice / challan no.'),
            Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Expanded(
                  flex: 3,
                  child: _field(ReceiptKeys.quantity, 'Quantity',
                      keyboard: const TextInputType.numberWithOptions(
                          decimal: true))),
              const SizedBox(width: 10),
              Expanded(
                  flex: 2,
                  child: _field(ReceiptKeys.uom, 'Unit',
                      suggestions: _itp?.uoms.isNotEmpty == true
                          ? _itp!.uoms
                          : _history.uoms)),
            ]),
            _dateTile(),
            _field(ReceiptKeys.supplier, 'Supplier',
                suggestions: _history.suppliers),
            _field(ReceiptKeys.brand, 'Brand', suggestions: _history.brands),
            _field(ReceiptKeys.manufacturer, 'Manufacturer',
                suggestions: _history.manufacturers),
            _field(ReceiptKeys.grade, 'Grade', suggestions: _history.grades),
            _field(ReceiptKeys.lotNumber, 'Lot no.'),
            Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Expanded(
                  child: _field(
                      ReceiptKeys.manufactureDate, 'Mfg date (YYYY-MM-DD)')),
              const SizedBox(width: 10),
              Expanded(
                  child: _field(ReceiptKeys.packingWeekNo, 'Packing week')),
            ]),
          ],
        ),
      ),
      bottomNavigationBar: SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
          child: FilledButton.icon(
            onPressed: _saving || _scanning ? null : _save,
            icon: _saving
                ? const SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator(strokeWidth: 2))
                : const Icon(Icons.save_outlined),
            label: Text(_saving ? 'Saving…' : 'Save receipt'),
            style:
                FilledButton.styleFrom(minimumSize: const Size.fromHeight(48)),
          ),
        ),
      ),
    );
  }

  Widget _scanCard() {
    return Card(
      margin: EdgeInsets.zero,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          ClipRRect(
            borderRadius: BorderRadius.circular(8),
            child: Container(
              width: 72,
              height: 92,
              color: const Color(0xFFF1F5F9),
              child: _invoicePath != null
                  ? Image.file(File(_invoicePath!), fit: BoxFit.cover)
                  : const Icon(Icons.receipt_long_outlined,
                      size: 32, color: Color(0xFF94A3B8)),
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child:
                Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              const Text('Scan invoice / challan',
                  style: TextStyle(fontWeight: FontWeight.w700, fontSize: 15)),
              const SizedBox(height: 2),
              Text(
                _scanning
                    ? 'Reading the document on this phone…'
                    : _scanSummary ??
                        'Read on the phone (works offline) and matched with this project\'s ITPs and earlier receipts.',
                style: const TextStyle(fontSize: 12, color: Color(0xFF475569)),
              ),
              const SizedBox(height: 8),
              if (_scanning)
                const LinearProgressIndicator()
              else
                Wrap(spacing: 8, children: [
                  FilledButton.tonalIcon(
                    onPressed: () => _scan(ImageSource.camera),
                    icon: const Icon(Icons.document_scanner_outlined, size: 18),
                    label: Text(_invoicePath == null ? 'Scan' : 'Rescan'),
                  ),
                  OutlinedButton.icon(
                    onPressed: () => _scan(ImageSource.gallery),
                    icon: const Icon(Icons.photo_library_outlined, size: 18),
                    label: const Text('Gallery'),
                  ),
                ]),
            ]),
          ),
        ]),
      ),
    );
  }

  Widget _legend() {
    Widget dot(Color c, String t) =>
        Row(mainAxisSize: MainAxisSize.min, children: [
          Container(
              width: 10,
              height: 10,
              decoration: BoxDecoration(
                  color: c, borderRadius: BorderRadius.circular(3))),
          const SizedBox(width: 4),
          Text(t,
              style: const TextStyle(fontSize: 11, color: Color(0xFF475569))),
        ]);
    return Wrap(spacing: 14, runSpacing: 4, children: [
      dot(_green, 'Read confidently'),
      dot(_amber, 'Please check'),
      dot(_red, 'Not found'),
    ]);
  }

  Widget _itpPicker() {
    final itps = widget.data.itps;
    return DropdownButtonFormField<int>(
      initialValue: _itp?.id,
      isExpanded: true,
      decoration: InputDecoration(
        labelText: 'ITP (test plan)',
        border: const OutlineInputBorder(),
        isDense: true,
        helperText: _itp == null
            ? (itps.isEmpty
                ? 'No active ITP in this project — receipt will be saved without tests'
                : 'Pick the ITP, or it is matched from the material name')
            : 'Tests will be scheduled as per this ITP',
        helperStyle: TextStyle(color: _itp == null ? _amber : _green),
      ),
      items: [
        for (final t in itps)
          DropdownMenuItem(
              value: t.id,
              child: Text(
                  '${t.materialName}${t.materialCode != null && t.materialCode!.isNotEmpty ? ' · ${t.materialCode}' : ''}',
                  overflow: TextOverflow.ellipsis)),
      ],
      onChanged: (id) => setState(() {
        _itp = itps.where((t) => t.id == id).firstOrNull;
        if (_itp != null) {
          _set(ReceiptKeys.materialName, _itp!.materialName, _Mark.none);
          if (_c[ReceiptKeys.uom]!.text.trim().isEmpty &&
              _itp!.defaultUom != null) {
            _set(ReceiptKeys.uom, _itp!.defaultUom, _Mark.none);
          }
          _fillFromLast(onlyEmpty: true);
        }
      }),
    );
  }

  Widget _dateTile() {
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: InkWell(
        onTap: () async {
          final d = await showDatePicker(
            context: context,
            initialDate: _receivedDate,
            firstDate: DateTime.now().subtract(const Duration(days: 365)),
            lastDate: DateTime.now(),
          );
          if (d != null) setState(() => _receivedDate = d);
        },
        child: InputDecorator(
          decoration: const InputDecoration(
            labelText: 'Received on site *',
            border: OutlineInputBorder(),
            isDense: true,
            suffixIcon: Icon(Icons.calendar_today_outlined, size: 18),
          ),
          child: Text(_ymd(_receivedDate)),
        ),
      ),
    );
  }

  Widget _field(
    String key,
    String label, {
    List<String> suggestions = const [],
    bool required = false,
    TextInputType? keyboard,
    ValueChanged<String>? onPicked,
  }) {
    final mark = _marks[key] ?? _Mark.none;
    final color = switch (mark) {
      _Mark.sure => _green,
      _Mark.check => _amber,
      _Mark.missing => _red,
      _Mark.none => null,
    };
    final note = _notes[key];
    final ctrl = _c[key]!;
    final focused = _focus[key]!.hasFocus;

    // Previous values, filtered locally (no request per keystroke).
    final typed = ctrl.text.trim().toLowerCase();
    final chips = suggestions
        .where((s) => s.toLowerCase() != typed)
        .where((s) =>
            typed.isEmpty ||
            s.toLowerCase().contains(typed) ||
            similarity(s, typed) > 0.5)
        .take(focused ? 6 : 3)
        .toList();

    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        TextFormField(
          controller: ctrl,
          focusNode: _focus[key],
          keyboardType: keyboard,
          textCapitalization: TextCapitalization.words,
          validator: required
              ? (v) => (v == null || v.trim().isEmpty) ? 'Required' : null
              : null,
          decoration: InputDecoration(
            labelText: label,
            isDense: true,
            filled: color != null,
            fillColor: color?.withValues(alpha: 0.07),
            border: const OutlineInputBorder(),
            enabledBorder: OutlineInputBorder(
                borderSide: BorderSide(
                    color: color ?? const Color(0xFFCBD5E1),
                    width: color != null ? 1.6 : 1)),
            focusedBorder: OutlineInputBorder(
                borderSide: BorderSide(
                    color: color ?? Theme.of(context).colorScheme.primary,
                    width: 2)),
            suffixIcon: switch (mark) {
              _Mark.sure =>
                const Icon(Icons.check_circle, color: _green, size: 18),
              _Mark.check =>
                const Icon(Icons.help_outline, color: _amber, size: 18),
              _Mark.missing =>
                const Icon(Icons.error_outline, color: _red, size: 18),
              _Mark.none => null,
            },
            helperText: note,
            helperStyle: TextStyle(
                color: color ?? const Color(0xFF64748B), fontSize: 11),
          ),
        ),
        if (chips.isNotEmpty && (focused || ctrl.text.isEmpty))
          Padding(
            padding: const EdgeInsets.only(top: 4),
            child: Wrap(spacing: 6, runSpacing: 2, children: [
              for (final s in chips)
                ActionChip(
                  label: Text(s, style: const TextStyle(fontSize: 11)),
                  avatar: const Icon(Icons.history, size: 14),
                  visualDensity: VisualDensity.compact,
                  materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                  onPressed: () {
                    setState(() => _set(key, s, _Mark.none));
                    onPicked?.call(s);
                  },
                ),
            ]),
          ),
      ]),
    );
  }
}
