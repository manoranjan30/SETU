/// Reads a material receipt (supplier invoice / delivery challan / test
/// certificate) from on-device OCR text and fills the receipt fields.
///
/// Two sources of "knowledge", so it is not limited to what the camera saw:
/// 1. **The printed text** (ML Kit OCR, on the phone, offline): label →
///    value patterns ("Invoice No: …", "Batch No …", "Qty 120 Bags") and
///    value shapes (OPC 53, Fe500D, M25, dates).
/// 2. **What the project already knows** (from the server, cached on the
///    phone): active ITP materials with their units, and values from earlier
///    receipts (suppliers, brands, manufacturers, grades). OCR text is
///    matched against these, which fixes OCR typos ("ULTRATECH CEMENI LTD"
///    → "UltraTech Cement Ltd") and raises confidence.
///
/// Every field comes back with a [ReceiptFieldConfidence] so the form can
/// colour it: green = sure, amber = please check, red/grey = not found.
library;

enum ReceiptFieldConfidence {
  /// Labelled on the document, or matched a known project value.
  high,

  /// Found by shape only, partial match, or copied from the last receipt —
  /// the user should check it.
  low,

  /// Nothing found.
  none,
}

class ReceiptField {
  final String? value;
  final ReceiptFieldConfidence confidence;

  /// Short reason shown under the field ("Matched earlier supplier").
  final String? note;

  const ReceiptField(
      [this.value, this.confidence = ReceiptFieldConfidence.none, this.note]);

  bool get found => value != null && value!.trim().isNotEmpty;
}

/// An active ITP plan the receipt can be linked to.
class ItpMaterial {
  final int id;
  final String materialName;
  final String? materialCode;
  final String? defaultUom;
  final List<String> alternateUoms;
  const ItpMaterial({
    required this.id,
    required this.materialName,
    this.materialCode,
    this.defaultUom,
    this.alternateUoms = const [],
  });

  List<String> get uoms => [
        if (defaultUom != null && defaultUom!.isNotEmpty) defaultUom!,
        ...alternateUoms.where((u) => u.isNotEmpty && u != defaultUom),
      ];
}

/// Values the project has used before, most frequent first.
class ReceiptHistory {
  final List<String> materials;
  final List<String> suppliers;
  final List<String> brands;
  final List<String> manufacturers;
  final List<String> grades;
  final List<String> uoms;
  const ReceiptHistory({
    this.materials = const [],
    this.suppliers = const [],
    this.brands = const [],
    this.manufacturers = const [],
    this.grades = const [],
    this.uoms = const [],
  });
}

class ParsedReceipt {
  final ItpMaterial? itp;
  final Map<String, ReceiptField> fields;
  const ParsedReceipt({required this.itp, required this.fields});

  ReceiptField operator [](String key) => fields[key] ?? const ReceiptField();

  /// Fields the scan found with high confidence.
  int get confidentCount => fields.values
      .where((f) => f.found && f.confidence == ReceiptFieldConfidence.high)
      .length;
  int get checkCount => fields.values
      .where((f) => f.found && f.confidence == ReceiptFieldConfidence.low)
      .length;
}

/// Field keys (same names as the backend CreateMaterialReceiptDto).
abstract class ReceiptKeys {
  static const materialName = 'materialName';
  static const brand = 'brand';
  static const grade = 'grade';
  static const supplier = 'supplier';
  static const manufacturer = 'manufacturer';
  static const batchNumber = 'batchNumber';
  static const lotNumber = 'lotNumber';
  static const challanNumber = 'challanNumber';
  static const quantity = 'quantity';
  static const uom = 'uom';
  static const manufactureDate = 'manufactureDate';
  static const packingWeekNo = 'packingWeekNo';
}

/// Common construction-material brands — a literal hit on the document is a
/// strong signal even before the project has used the brand.
const _knownBrands = [
  'UltraTech',
  'ACC',
  'Ambuja',
  'Dalmia',
  'Ramco',
  'Birla',
  'Shree',
  'JK Lakshmi',
  'JK Cement',
  'Chettinad',
  'Penna',
  'Zuari',
  'Bharathi',
  'Coromandel',
  'Maha',
  'Sagar',
  'Priya',
  'Nuvoco',
  'JSW',
  'TATA Tiscon',
  'Tata Steel',
  'SAIL',
  'Vizag',
  'RINL',
  'Kamdhenu',
  'Shyam',
  'Jindal',
  'Sunvik',
  'Indus',
  'Meenakshi',
  'Asian Paints',
  'Berger',
  'Nerolac',
  'Dr. Fixit',
  'Fosroc',
  'Sika',
  'BASF',
  'MYK Laticrete',
  'Roff',
  'Saint-Gobain',
  'Gyproc',
  'Kajaria',
  'Somany',
  'Johnson',
  'Finolex',
  'Polycab',
  'Havells',
  'KEI',
  'Astral',
  'Supreme',
  'Ashirvad',
  'Prince',
  'Jaquar',
  'Hindware',
  'Cera',
  'Aerocon',
  'Magicrete',
  'Siporex',
  'Renacon',
];

final _companyWords = RegExp(
    r'\b(pvt|private|ltd|limited|llp|enterprises?|traders?|trading|industries|corporation|corp|& co|agencies|suppliers?|distributors?|steels?|cements?)\b',
    caseSensitive: false);

/// Parses OCR [text] of a receipt document.
ParsedReceipt parseMaterialReceipt(
  String text, {
  List<ItpMaterial> itps = const [],
  ReceiptHistory history = const ReceiptHistory(),
}) {
  final fields = <String, ReceiptField>{};
  final flat = text.replaceAll('\r', '');
  final lines =
      flat.split('\n').map((l) => l.trim()).where((l) => l.isNotEmpty).toList();

  // ── Document number (invoice / challan) ────────────────────────────────
  final docNo = _labelled(
    flat,
    r'(?:tax\s+)?invoice|inv|bill|delivery\s+challan|challan|d\.?\s?c|dispatch|gate\s+pass',
    r'([A-Z0-9][A-Z0-9/\-]{2,24})',
    requireNoWord: true,
  );
  if (docNo != null && RegExp(r'\d').hasMatch(docNo)) {
    fields[ReceiptKeys.challanNumber] = ReceiptField(
        docNo, ReceiptFieldConfidence.high, 'Invoice / challan number');
  }

  // ── Batch / heat / lot ─────────────────────────────────────────────────
  final batch = _labelled(
      flat,
      r'batch|heat|cast|lot\s*/\s*batch|batch\s*/\s*lot',
      r'([A-Z0-9][A-Z0-9/\-\.]{1,24})');
  if (batch != null && RegExp(r'\d').hasMatch(batch)) {
    fields[ReceiptKeys.batchNumber] =
        ReceiptField(batch, ReceiptFieldConfidence.high, 'Batch / heat number');
  }
  final lot = _labelled(flat, r'lot', r'([A-Z0-9][A-Z0-9/\-\.]{1,24})');
  if (lot != null && lot != batch && RegExp(r'\d').hasMatch(lot)) {
    fields[ReceiptKeys.lotNumber] =
        ReceiptField(lot, ReceiptFieldConfidence.high);
  }

  // ── Dates / packing week ───────────────────────────────────────────────
  final mfgRaw = _labelled(
      flat,
      r'mfg\.?\s*date|date\s+of\s+(?:mfg|manufacture|manufacturing|packing)|mfd|manufactured\s+on|packing\s+date|production\s+date',
      r'(\d{1,2}[\/\.\-]\d{1,2}[\/\.\-]\d{2,4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{2,4})',
      requireNoWord: false);
  final mfg = mfgRaw == null ? null : normalizeDate(mfgRaw);
  if (mfg != null) {
    fields[ReceiptKeys.manufactureDate] =
        ReceiptField(mfg, ReceiptFieldConfidence.high);
  }
  final week = _labelled(
      flat, r'(?:packing\s+)?week|wk', r'(\d{1,2}(?:\s*[\/\-]\s*\d{2,4})?)',
      requireNoWord: true);
  if (week != null) {
    fields[ReceiptKeys.packingWeekNo] =
        ReceiptField(week.replaceAll(' ', ''), ReceiptFieldConfidence.high);
  }

  // ── Material (matched against active ITP plans first) ──────────────────
  ItpMaterial? itp;
  final lower = flat.toLowerCase();
  double bestItp = 0;
  for (final m in itps) {
    final candidates = [
      m.materialName,
      if (m.materialCode != null) m.materialCode!
    ];
    for (final c in candidates) {
      if (c.trim().length < 3) continue;
      final s =
          lower.contains(c.toLowerCase()) ? 1.0 : _bestLineSimilarity(lines, c);
      if (s > bestItp) {
        bestItp = s;
        itp = m;
      }
    }
  }
  if (itp != null && bestItp >= 0.62) {
    fields[ReceiptKeys.materialName] = ReceiptField(
        itp.materialName,
        bestItp >= 0.85
            ? ReceiptFieldConfidence.high
            : ReceiptFieldConfidence.low,
        bestItp >= 0.85
            ? 'Matched ITP material'
            : 'Close to ITP material — please check');
  } else {
    itp = null;
    final known = _matchKnown(lines, lower, history.materials);
    if (known != null) {
      fields[ReceiptKeys.materialName] = known;
    } else {
      final desc = _labelled(
          flat,
          r'description(?:\s+of\s+goods)?|item(?:\s+name)?|material|product|particulars',
          r'([A-Za-z][A-Za-z0-9 ,\.\-/&]{2,60})',
          requireNoWord: false);
      if (desc != null) {
        fields[ReceiptKeys.materialName] = ReceiptField(_tidy(desc),
            ReceiptFieldConfidence.low, 'Read from description — please check');
      }
    }
  }

  // ── Grade ──────────────────────────────────────────────────────────────
  final gradeShape = RegExp(
      r'\b(OPC\s*-?\s*(?:33|43|53)(?:\s*grade)?|PPC|PSC|PCC|SRC|Fe\s*-?\s*\d{3}\s*[A-Z]{0,2}|M\s?-?\s?\d{2}(?!\d)|(?:33|43|53)\s*grade|AAC|Class\s*[A-Z0-9]+)\b',
      caseSensitive: false);
  final gradeLabel = _labelled(
      flat, r'grade', r'([A-Za-z0-9][A-Za-z0-9 \-]{0,14})',
      requireNoWord: false);
  final gradeLabelShape =
      gradeLabel == null ? null : gradeShape.firstMatch(gradeLabel)?.group(1);
  final gradeAny = gradeShape.firstMatch(flat)?.group(1);
  final grade = gradeLabelShape ?? gradeAny;
  if (grade != null) {
    final g = _normalizeGrade(grade);
    final known = _closest(g, history.grades);
    fields[ReceiptKeys.grade] = known != null && known.$2 >= 0.8
        ? ReceiptField(
            known.$1, ReceiptFieldConfidence.high, 'Matched earlier grade')
        : ReceiptField(
            g,
            gradeLabelShape != null
                ? ReceiptFieldConfidence.high
                : ReceiptFieldConfidence.low,
            gradeLabelShape != null ? null : 'Found in text — please check');
  }

  // ── Quantity + unit ────────────────────────────────────────────────────
  final unitWords = <String>{
    ...?itp?.uoms,
    ...history.uoms,
    'MT',
    'Tonnes',
    'Tons',
    'Ton',
    'Kg',
    'Kgs',
    'Bags',
    'Bag',
    'Nos',
    'No',
    'Pcs',
    'Cum',
    'M3',
    'Cu.m',
    'Ltr',
    'Litres',
    'Sqm',
    'Sq.m',
    'Rmt',
    'Mtr',
    'Bundles',
    'Drums',
    'Cft',
  }.where((u) => u.trim().isNotEmpty).toList()
    ..sort((a, b) => b.length.compareTo(a.length));
  final unitAlt = unitWords.map(_escape).join('|');
  final qtyLabelled = RegExp(
    r'(?:qty|quantity|net\s*(?:wt|weight)|no\.?\s*of\s*bags|total\s*qty)\.?\s*(?:\([^)]{0,10}\))?\s*[:\-]?\s*(\d{1,7}(?:[\.,]\d{1,3})?)\s*(' +
        unitAlt +
        r')?\b',
    caseSensitive: false,
  ).firstMatch(flat);
  final qtyShape = RegExp(r'(\d{1,7}(?:\.\d{1,3})?)\s*(' + unitAlt + r')\b',
          caseSensitive: false)
      .firstMatch(flat);
  final q = qtyLabelled ?? qtyShape;
  if (q != null) {
    final qty = q.group(1)!.replaceAll(',', '.');
    fields[ReceiptKeys.quantity] = ReceiptField(
        qty,
        qtyLabelled != null
            ? ReceiptFieldConfidence.high
            : ReceiptFieldConfidence.low,
        qtyLabelled != null ? null : 'Number next to a unit — please check');
    final unit = q.group(2);
    if (unit != null) {
      final allowed = itp?.uoms ?? const <String>[];
      final match = _closest(unit, allowed.isNotEmpty ? allowed : unitWords);
      final u = match != null && match.$2 >= 0.6 ? match.$1 : unit;
      fields[ReceiptKeys.uom] = ReceiptField(
          u,
          allowed.isEmpty ||
                  allowed.any((a) => a.toLowerCase() == u.toLowerCase())
              ? ReceiptFieldConfidence.high
              : ReceiptFieldConfidence.low,
          allowed.isNotEmpty &&
                  !allowed.any((a) => a.toLowerCase() == u.toLowerCase())
              ? 'Not a unit of this ITP'
              : null);
    }
  }
  if (!fields.containsKey(ReceiptKeys.uom) && itp?.defaultUom != null) {
    fields[ReceiptKeys.uom] = ReceiptField(
        itp!.defaultUom, ReceiptFieldConfidence.low, 'ITP default unit');
  }

  // ── Supplier (seller) ──────────────────────────────────────────────────
  final supplierLabelled = _labelled(
      flat,
      r'sold\s+by|supplier|seller|vendor|consignor|m\s*/\s*s',
      r'([A-Za-z][A-Za-z0-9 \.&,\-()]{3,60})',
      requireNoWord: false);
  final supplierKnown = _matchKnown(lines, lower, history.suppliers,
      note: 'Matched earlier supplier');
  if (supplierKnown != null) {
    fields[ReceiptKeys.supplier] = supplierKnown;
  } else if (supplierLabelled != null) {
    fields[ReceiptKeys.supplier] =
        ReceiptField(_tidy(supplierLabelled), ReceiptFieldConfidence.high);
  } else {
    // First company-looking line near the top (sellers print their name first).
    final top = lines
        .take(8)
        .firstWhere((l) => _companyWords.hasMatch(l), orElse: () => '');
    if (top.isNotEmpty) {
      fields[ReceiptKeys.supplier] = ReceiptField(_tidy(top),
          ReceiptFieldConfidence.low, 'Top line of the invoice — please check');
    }
  }

  // ── Brand / manufacturer ───────────────────────────────────────────────
  final brandKnown =
      _matchKnown(lines, lower, history.brands, note: 'Matched earlier brand');
  if (brandKnown != null) {
    fields[ReceiptKeys.brand] = brandKnown;
  } else {
    final b = _findWord(flat, _knownBrands);
    final labelled = _labelled(
        flat, r'brand|make', r'([A-Za-z][A-Za-z0-9 \.\-&]{1,30})',
        requireNoWord: false);
    if (labelled != null) {
      fields[ReceiptKeys.brand] =
          ReceiptField(_tidy(labelled), ReceiptFieldConfidence.high);
    } else if (b != null) {
      fields[ReceiptKeys.brand] =
          ReceiptField(b, ReceiptFieldConfidence.high, 'Known brand');
    }
  }
  final mfrKnown = _matchKnown(lines, lower, history.manufacturers,
      note: 'Matched earlier manufacturer');
  if (mfrKnown != null) {
    fields[ReceiptKeys.manufacturer] = mfrKnown;
  } else {
    final labelled = _labelled(
        flat,
        r'manufacturer|manufactured\s+by|mfr|mfd\s+by',
        r'([A-Za-z][A-Za-z0-9 \.\-&,]{2,60})',
        requireNoWord: false);
    if (labelled != null) {
      fields[ReceiptKeys.manufacturer] =
          ReceiptField(_tidy(labelled), ReceiptFieldConfidence.high);
    } else if (fields[ReceiptKeys.brand]?.found == true) {
      fields[ReceiptKeys.manufacturer] = ReceiptField(
          fields[ReceiptKeys.brand]!.value,
          ReceiptFieldConfidence.low,
          'Same as brand — please check');
    }
  }

  return ParsedReceipt(itp: itp, fields: fields);
}

// ─── helpers ────────────────────────────────────────────────────────────────

/// Value after a label: "<label> [no|number|#][.:-] value".
String? _labelled(String text, String labels, String value,
    {bool requireNoWord = false}) {
  final no = requireNoWord
      ? r'\s*(?:no|number|num|#)\.?'
      : r'(?:\s*(?:no|number|num|#)\.?)?';
  final re = RegExp(
    r'(?:^|[^A-Za-z])(?:' + labels + r')' + no + r'\s*[:\-#\.]?\s*' + value,
    caseSensitive: false,
    multiLine: true,
  );
  final m = re.firstMatch(text);
  final v = m?.group(1)?.trim();
  if (v == null || v.isEmpty) return null;
  // A label followed straight by another label is not a value.
  if (RegExp(r'^(date|dt|no|number|qty|gst|gstin)\b', caseSensitive: false)
      .hasMatch(v)) {
    return null;
  }
  return v;
}

String _escape(String s) =>
    s.replaceAllMapped(RegExp(r'[.*+?^${}()|[\]\\]'), (m) => '\\${m[0]}');

String _tidy(String s) {
  var t = s.split('\n').first.trim();
  t = t.replaceAll(RegExp(r'\s{2,}'), ' ');
  t = t.replaceAll(RegExp(r'[\s,\.:\-]+$'), '');
  // Stop at the next printed label (GSTIN, Address, Ph …) on the same line.
  t = t
      .split(RegExp(
          r'\s+(?:gstin|gst|address|addr|ph|phone|mob|pan|state|date)\b',
          caseSensitive: false))
      .first;
  return t.trim();
}

String _normalizeGrade(String g) {
  var s = g.toUpperCase().replaceAll(RegExp(r'\s+'), ' ').trim();
  s = s.replaceAllMapped(
      RegExp(r'^FE\s*-?\s*(\d{3})\s*([A-Z]*)'), (m) => 'Fe${m[1]}${m[2]}');
  s = s.replaceAllMapped(RegExp(r'^M\s?-?\s?(\d{2})$'), (m) => 'M${m[1]}');
  s = s.replaceAllMapped(
      RegExp(r'^OPC\s*-?\s*(\d{2}).*'), (m) => 'OPC ${m[1]}');
  return s;
}

/// "12/03/2026", "12-3-26", "12 Mar 2026" → "2026-03-12"; null if invalid.
String? normalizeDate(String raw) {
  const months = {
    'jan': 1,
    'feb': 2,
    'mar': 3,
    'apr': 4,
    'may': 5,
    'jun': 6,
    'jul': 7,
    'aug': 8,
    'sep': 9,
    'oct': 10,
    'nov': 11,
    'dec': 12,
  };
  int? d, m, y;
  final num = RegExp(r'^(\d{1,2})[\/\.\-](\d{1,2})[\/\.\-](\d{2,4})$')
      .firstMatch(raw.trim());
  if (num != null) {
    d = int.parse(num[1]!);
    m = int.parse(num[2]!);
    y = int.parse(num[3]!);
  } else {
    final txt = RegExp(r'^(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{2,4})$')
        .firstMatch(raw.trim());
    if (txt == null) return null;
    d = int.parse(txt[1]!);
    m = months[txt[2]!.substring(0, 3).toLowerCase()];
    y = int.parse(txt[3]!);
  }
  if (m == null) return null;
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 2000 || y > 2100) return null;
  return '${y.toString().padLeft(4, '0')}-${m.toString().padLeft(2, '0')}-${d.toString().padLeft(2, '0')}';
}

String _norm(String s) => s.toLowerCase().replaceAll(RegExp(r'[^a-z0-9]'), '');

/// Dice similarity of character bigrams (0–1), robust to OCR typos.
double similarity(String a, String b) {
  final x = _norm(a), y = _norm(b);
  if (x.isEmpty || y.isEmpty) return 0;
  if (x == y) return 1;
  if (x.length < 2 || y.length < 2) return 0;
  final bx = <String, int>{};
  for (var i = 0; i < x.length - 1; i++) {
    final g = x.substring(i, i + 2);
    bx[g] = (bx[g] ?? 0) + 1;
  }
  var hit = 0;
  for (var i = 0; i < y.length - 1; i++) {
    final g = y.substring(i, i + 2);
    final c = bx[g] ?? 0;
    if (c > 0) {
      hit++;
      bx[g] = c - 1;
    }
  }
  return 2 * hit / (x.length - 1 + y.length - 1);
}

(String, double)? _closest(String value, Iterable<String> options) {
  (String, double)? best;
  for (final o in options) {
    final s = similarity(value, o);
    if (best == null || s > best.$2) best = (o, s);
  }
  return best;
}

double _bestLineSimilarity(List<String> lines, String target) {
  var best = 0.0;
  final t = _norm(target);
  if (t.length < 3) return 0;
  for (final l in lines) {
    final n = _norm(l);
    if (n.isEmpty) continue;
    // Compare against the line and against same-length windows of it.
    best = best < similarity(l, target) ? similarity(l, target) : best;
    if (n.length > t.length) {
      for (var i = 0; i + t.length <= n.length; i += 2) {
        final s = similarity(n.substring(i, i + t.length), t);
        if (s > best) best = s;
      }
    }
  }
  return best;
}

/// A known project value printed on the document (exact or OCR-close).
ReceiptField? _matchKnown(List<String> lines, String lower, List<String> known,
    {String note = 'Matched an earlier entry'}) {
  String? best;
  var score = 0.0;
  for (final k in known) {
    if (k.trim().length < 3) continue;
    final s =
        lower.contains(k.toLowerCase()) ? 1.0 : _bestLineSimilarity(lines, k);
    if (s > score) {
      score = s;
      best = k;
    }
  }
  if (best == null || score < 0.72) return null;
  return ReceiptField(
      best,
      score >= 0.85 ? ReceiptFieldConfidence.high : ReceiptFieldConfidence.low,
      score >= 0.85 ? note : '$note — please check');
}

String? _findWord(String text, List<String> words) {
  for (final w in words) {
    if (RegExp(r'\b' + _escape(w) + r'\b', caseSensitive: false).hasMatch(text))
      return w;
  }
  return null;
}
