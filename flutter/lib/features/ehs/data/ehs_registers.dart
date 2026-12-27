import 'package:flutter/material.dart';

/// EHS Hub registers (Performance, Manhours, Inspections, Training, Legal,
/// Machinery, Incident Register, Vehicles, Competency) described as data:
/// endpoint, form fields, card text and the permission codes that gate
/// view / add / edit / delete.
///
/// Mirrors the backend `EhsController` routes and entity columns exactly
/// (backend is not changed by the mobile app):
///   GET    /ehs/:projectId/<path>      list
///   POST   /ehs/:projectId/<path>      create (performance: upsert by month)
///   PUT    /ehs/<path>/:id             update
///   DELETE /ehs/<path>/:id             delete
/// Permission codes are the same ones the backend guard checks, so a button
/// is only shown when the server will accept the call.

enum EhsFieldType { text, multiline, integer, decimal, date, month, choice, toggle }

class EhsField {
  final String key;
  final String label;
  final EhsFieldType type;
  final bool required;
  final List<String> options;

  /// Companion boolean column for "date not applicable" (e.g.
  /// `expiryDateNotApplicable`). Always sent — the backend resets the flag
  /// to false when it is missing from a PUT.
  final String? notApplicableKey;

  /// Key fields that identify the record (performance month) can't change
  /// on edit — the backend upserts by them.
  final bool lockOnEdit;
  final String? initial;
  final String? hint;

  const EhsField(
    this.key,
    this.label,
    this.type, {
    this.required = false,
    this.options = const [],
    this.notApplicableKey,
    this.lockOnEdit = false,
    this.initial,
    this.hint,
  });
}

class EhsAccess {
  final bool canRead;
  final bool canCreate;
  final bool canUpdate;
  final bool canDelete;
  const EhsAccess({
    required this.canRead,
    required this.canCreate,
    required this.canUpdate,
    required this.canDelete,
  });
}

class EhsRegister {
  final String id;
  final String title;
  final String singular;
  final IconData icon;
  final Color color;

  /// URL segment after `/ehs/:projectId/` and `/ehs/`.
  final String path;
  final List<EhsField> fields;

  /// Any of these grants view.
  final List<String> readPerms;
  final String? createPerm;
  final String? updatePerm;
  final String? deletePerm;

  /// Performance has no PUT/DELETE: edits are a POST upsert by month.
  final bool editViaCreate;

  /// `recordType` for `POST /ehs/:projectId/documents` when the register
  /// carries an attached certificate (legal, machinery, vehicle,
  /// competency); null otherwise.
  final String? documentType;
  final String Function(Map<String, dynamic>) titleOf;
  final String Function(Map<String, dynamic>) subtitleOf;
  final String? Function(Map<String, dynamic>) statusOf;

  const EhsRegister({
    required this.id,
    required this.title,
    required this.singular,
    required this.icon,
    required this.color,
    required this.path,
    required this.fields,
    required this.readPerms,
    this.createPerm,
    this.updatePerm,
    this.deletePerm,
    this.editViaCreate = false,
    this.documentType,
    required this.titleOf,
    required this.subtitleOf,
    this.statusOf = _noStatus,
  });

  EhsAccess access(bool Function(String code) can) {
    final write = <String?>{createPerm, updatePerm, deletePerm}.whereType<String>();
    return EhsAccess(
      // Write permissions imply the list is visible (the "MANAGE" codes are
      // also the read gate on the backend).
      canRead: readPerms.any(can) || write.any(can),
      canCreate: createPerm != null && can(createPerm!),
      canUpdate: updatePerm != null && can(updatePerm!),
      canDelete: deletePerm != null && can(deletePerm!),
    );
  }

  // ── Form values <-> server JSON ─────────────────────────────────────────

  /// Editable string/bool values for the form, from a server record (or
  /// defaults when [record] is null).
  Map<String, dynamic> formValues([Map<String, dynamic>? record]) {
    final v = <String, dynamic>{};
    for (final f in fields) {
      final raw = record?[f.key];
      switch (f.type) {
        case EhsFieldType.toggle:
          v[f.key] = raw == null ? (f.initial != 'false') : raw == true || raw == 'true';
        case EhsFieldType.month:
          final s = raw?.toString() ?? '';
          v[f.key] = s.length >= 7 ? s.substring(0, 7) : (raw == null ? (f.initial ?? '') : s);
        case EhsFieldType.date:
          v[f.key] = raw != null && raw.toString().length >= 10
              ? raw.toString().substring(0, 10)
              : (f.initial ?? '');
        case EhsFieldType.integer:
        case EhsFieldType.decimal:
          v[f.key] = raw == null ? (f.initial ?? '') : _trimNum(raw);
        default:
          v[f.key] = raw?.toString() ?? (f.initial ?? '');
      }
      if (f.notApplicableKey != null) {
        final na = record?[f.notApplicableKey!];
        v[f.notApplicableKey!] = na == true || na == 'true';
      }
    }
    if (documentType != null) {
      for (final k in ehsDocumentKeys) {
        v[k] = record?[k];
      }
      v[ehsDocChangedKey] = false;
    }
    return v;
  }

  /// First validation problem, or null when the form can be saved.
  String? validate(Map<String, dynamic> values) {
    for (final f in fields) {
      final na = f.notApplicableKey != null && values[f.notApplicableKey!] == true;
      final s = values[f.key]?.toString().trim() ?? '';
      if (f.required && !na && s.isEmpty) return '${f.label} is required';
      if (s.isEmpty) continue;
      if (f.type == EhsFieldType.integer && int.tryParse(s) == null) {
        return '${f.label} must be a whole number';
      }
      if (f.type == EhsFieldType.decimal && double.tryParse(s) == null) {
        return '${f.label} must be a number';
      }
      if (f.type == EhsFieldType.month && !RegExp(r'^\d{4}-\d{2}$').hasMatch(s)) {
        return '${f.label} must be YYYY-MM';
      }
    }
    return null;
  }

  /// JSON body for POST/PUT. Contains only this register's entity columns
  /// (the backend passes the body straight to TypeORM `update`).
  Map<String, dynamic> payload(Map<String, dynamic> values) {
    final out = <String, dynamic>{};
    for (final f in fields) {
      final s = values[f.key]?.toString().trim() ?? '';
      final na = f.notApplicableKey != null && values[f.notApplicableKey!] == true;
      switch (f.type) {
        case EhsFieldType.toggle:
          out[f.key] = values[f.key] == true;
        case EhsFieldType.integer:
          out[f.key] = int.tryParse(s) ?? 0;
        case EhsFieldType.decimal:
          out[f.key] = double.tryParse(s) ?? 0;
        case EhsFieldType.month:
          out[f.key] = s.isEmpty ? null : '$s-01';
        case EhsFieldType.date:
          out[f.key] = na || s.isEmpty ? null : s;
        default:
          out[f.key] = s.isEmpty ? null : s;
      }
      if (f.notApplicableKey != null) out[f.notApplicableKey!] = na;
    }
    // Document fields are sent only when attached, replaced or removed —
    // otherwise the stored document is left exactly as it is.
    if (documentType != null && values[ehsDocChangedKey] == true) {
      for (final k in ehsDocumentKeys) {
        out[k] = values[k];
      }
    }
    return out;
  }
}

/// Columns the backend stores for an attached EHS document. Setting them
/// to null removes the document from the record.
const ehsDocumentKeys = [
  'documentUrl',
  'documentOriginalName',
  'documentMimeType',
  'documentSize',
];

/// Form-only flag: the document was attached, replaced or removed.
const ehsDocChangedKey = '_documentChanged';

/// MIME type the backend accepts for [fileName], or null if not allowed
/// (backend: PDF, JPG, PNG, WEBP; max 10 MB).
String? ehsDocumentMime(String fileName) {
  final n = fileName.toLowerCase();
  if (n.endsWith('.pdf')) return 'application/pdf';
  if (n.endsWith('.jpg') || n.endsWith('.jpeg')) return 'image/jpeg';
  if (n.endsWith('.png')) return 'image/png';
  if (n.endsWith('.webp')) return 'image/webp';
  return null;
}

const ehsDocumentMaxBytes = 10 * 1024 * 1024;

String? _noStatus(Map<String, dynamic> _) => null;

String _trimNum(dynamic raw) {
  final n = raw is num ? raw : num.tryParse(raw.toString());
  if (n == null) return raw.toString();
  return n == n.roundToDouble() ? n.toInt().toString() : n.toString();
}

String _s(dynamic v) => v?.toString() ?? '';
String _d(dynamic v) => v == null ? '—' : v.toString().length >= 10 ? v.toString().substring(0, 10) : v.toString();

/// "2026-05-01" → "May 2026".
String ehsMonthLabel(dynamic v) {
  final dt = DateTime.tryParse(_s(v).length == 7 ? '${_s(v)}-01' : _s(v));
  if (dt == null) return _s(v);
  const m = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return '${m[dt.month - 1]} ${dt.year}';
}

/// Same rule as the backend's `ehsExpiryStatusSql` (30-day window), used
/// where the API doesn't send `complianceStatus` (vehicles, competency).
String ehsExpiryStatus(List<String?> dates, {bool active = true, DateTime? today}) {
  if (!active) return 'Inactive';
  final now = today ?? DateTime.now();
  final day = DateTime(now.year, now.month, now.day);
  final parsed = dates.map((d) => d == null ? null : DateTime.tryParse(d)).whereType<DateTime>().toList();
  if (parsed.isEmpty) return 'Not Applicable';
  parsed.sort();
  final first = parsed.first;
  if (first.isBefore(day)) return 'Expired';
  if (!first.isAfter(day.add(const Duration(days: 30)))) return 'Expiring Soon';
  return 'Valid';
}

Color ehsStatusColor(String? status) => switch ((status ?? '').toUpperCase()) {
      'EXPIRED' || 'OVERDUE' => const Color(0xFFDC2626),
      'EXPIRING SOON' || 'PENDING' => const Color(0xFFD97706),
      'VALID' || 'COMPLETED' || 'ACTIVE' => const Color(0xFF15803D),
      _ => const Color(0xFF6B7280),
    };

bool _active(Map<String, dynamic> r) => r['isActive'] != false;

/// Manhours are calculated exactly like the web app (EhsManhours.tsx):
/// staff man-days = (staff male + female) × working days (labour register,
/// default 26), worker man-days from the labour register, manhours =
/// (staff + worker man-days) × average hours, safe = manhours − LTI.
Map<String, dynamic> ehsComputeManhours(
  Map<String, dynamic> payload,
  Map<String, dynamic> laborStats,
) {
  num n(dynamic v) => v is num ? v : num.tryParse('$v') ?? 0;
  final workingDays = n(laborStats['workingDays']).toInt();
  final workerManDays = n(laborStats['totalWorkerManDays']);
  final staffManDays = (n(payload['staffMale']) + n(payload['staffFemale'])) *
      (workingDays == 0 ? 26 : workingDays);
  final totalManhours = (staffManDays + workerManDays) * n(payload['avgWorkHours']);
  return {
    ...payload,
    'workersMale': 0,
    'workersFemale': 0,
    'totalWorkers': workerManDays,
    'totalManpower': staffManDays + workerManDays,
    'workingDays': workingDays,
    'totalManhours': totalManhours,
    'safeManhours': totalManhours - n(payload['ltiDeductions']),
    'remarks': (payload['remarks'] as String?)?.isNotEmpty == true
        ? payload['remarks']
        : 'Auto-calculated',
  };
}

String _thisMonth() => DateTime.now().toIso8601String().substring(0, 7);
String _today() => DateTime.now().toIso8601String().substring(0, 10);

final ehsRegisters = <EhsRegister>[
  EhsRegister(
    id: 'performance',
    title: 'Performance',
    singular: 'Monthly rating',
    icon: Icons.show_chart_outlined,
    color: const Color(0xFF4338CA),
    path: 'performance',
    readPerms: const ['EHS.PERFORMANCE.MANAGE'],
    createPerm: 'EHS.PERFORMANCE.MANAGE',
    updatePerm: 'EHS.PERFORMANCE.MANAGE',
    editViaCreate: true,
    fields: [
      EhsField('month', 'Month (YYYY-MM)', EhsFieldType.month,
          required: true, lockOnEdit: true, initial: _thisMonth()),
      const EhsField('ehsRating', 'EHS Rating (0–10)', EhsFieldType.decimal, required: true),
      const EhsField('housekeepingRating', 'Housekeeping Rating (0–10)', EhsFieldType.decimal,
          required: true),
    ],
    titleOf: (r) => ehsMonthLabel(r['month']),
    subtitleOf: (r) => 'EHS ${_trimNum(r['ehsRating'] ?? 0)} · Housekeeping ${_trimNum(r['housekeepingRating'] ?? 0)}',
  ),
  EhsRegister(
    id: 'manhours',
    title: 'Manhours',
    singular: 'Manhours record',
    icon: Icons.access_time_outlined,
    color: const Color(0xFF0F766E),
    path: 'manhours',
    readPerms: const ['EHS.MANHOUR.READ'],
    createPerm: 'EHS.MANHOUR.CREATE',
    updatePerm: 'EHS.MANHOUR.UPDATE',
    deletePerm: 'EHS.MANHOUR.DELETE',
    fields: [
      EhsField('month', 'Month (YYYY-MM)', EhsFieldType.month, required: true, initial: _thisMonth()),
      const EhsField('staffMale', 'Staff – Male (daily avg)', EhsFieldType.integer, initial: '0'),
      const EhsField('staffFemale', 'Staff – Female (daily avg)', EhsFieldType.integer, initial: '0'),
      const EhsField('avgWorkHours', 'Average Work Hours', EhsFieldType.decimal, required: true, initial: '8'),
      const EhsField('ltiDeductions', 'LTI Deductions (hours)', EhsFieldType.decimal, initial: '0'),
      const EhsField('remarks', 'Remarks', EhsFieldType.multiline),
    ],
    titleOf: (r) => ehsMonthLabel(r['month']),
    subtitleOf: (r) =>
        '${_trimNum(r['totalManhours'] ?? 0)} manhours · safe ${_trimNum(r['safeManhours'] ?? 0)} · ${_trimNum(r['workingDays'] ?? 0)} days',
  ),
  EhsRegister(
    id: 'inspections',
    title: 'Inspections',
    singular: 'Inspection',
    icon: Icons.fact_check_outlined,
    color: const Color(0xFF1D4ED8),
    path: 'inspections',
    readPerms: const ['EHS.INSPECTION.READ'],
    createPerm: 'EHS.INSPECTION.CREATE',
    updatePerm: 'EHS.INSPECTION.UPDATE',
    deletePerm: 'EHS.INSPECTION.DELETE',
    fields: [
      const EhsField('inspectionName', 'Inspection Name', EhsFieldType.text, required: true),
      const EhsField('status', 'Status', EhsFieldType.choice,
          options: ['Pending', 'Completed', 'Overdue'], initial: 'Pending'),
      EhsField('month', 'Month (YYYY-MM)', EhsFieldType.month, required: true, initial: _thisMonth()),
      const EhsField('dueDate', 'Due Date', EhsFieldType.date, required: true),
      const EhsField('completedDate', 'Completed Date', EhsFieldType.date),
      const EhsField('remarks', 'Remarks', EhsFieldType.multiline),
    ],
    titleOf: (r) => _s(r['inspectionName']),
    subtitleOf: (r) => 'Due ${_d(r['dueDate'])}${r['completedDate'] != null ? ' · Done ${_d(r['completedDate'])}' : ''}',
    statusOf: (r) => r['status'] as String?,
  ),
  EhsRegister(
    id: 'trainings',
    title: 'Training',
    singular: 'Training',
    icon: Icons.school_outlined,
    color: const Color(0xFF7C3AED),
    path: 'trainings',
    readPerms: const ['EHS.TRAINING.READ'],
    createPerm: 'EHS.TRAINING.CREATE',
    updatePerm: 'EHS.TRAINING.UPDATE',
    deletePerm: 'EHS.TRAINING.DELETE',
    fields: [
      const EhsField('trainingType', 'Training Type', EhsFieldType.choice,
          options: ['INDUCTION', 'TBT', 'SPECIALIZED', 'FIRE_DRILL', 'FIRST_AID'], initial: 'INDUCTION'),
      const EhsField('topic', 'Topic', EhsFieldType.text, required: true),
      const EhsField('trainer', 'Trainer', EhsFieldType.text, required: true),
      EhsField('date', 'Date', EhsFieldType.date, required: true, initial: _today()),
      const EhsField('status', 'Status', EhsFieldType.choice,
          options: ['Completed', 'Pending'], initial: 'Completed'),
      const EhsField('attendeeCount', 'Attendees', EhsFieldType.integer, required: true, initial: '0'),
      const EhsField('duration', 'Duration (minutes)', EhsFieldType.integer, required: true, initial: '0'),
      const EhsField('remarks', 'Remarks', EhsFieldType.multiline),
    ],
    titleOf: (r) => _s(r['topic']),
    subtitleOf: (r) =>
        '${_s(r['trainingType']).replaceAll('_', ' ')} · ${_trimNum(r['attendeeCount'] ?? 0)} attendees · ${_s(r['trainer'])} · ${_d(r['date'])}',
    statusOf: (r) => r['status'] as String?,
  ),
  EhsRegister(
    id: 'legal',
    title: 'Legal',
    singular: 'Legal item',
    icon: Icons.gavel_outlined,
    color: const Color(0xFF6D28D9),
    path: 'legal',
    documentType: 'legal',
    readPerms: const ['EHS.LEGAL.READ'],
    createPerm: 'EHS.LEGAL.MANAGE',
    updatePerm: 'EHS.LEGAL.MANAGE',
    deletePerm: 'EHS.LEGAL.MANAGE',
    fields: const [
      EhsField('requirement', 'Requirement', EhsFieldType.text,
          required: true, hint: 'e.g. Factory License, Labour License'),
      EhsField('documentNumber', 'Document Number', EhsFieldType.text),
      EhsField('responsibility', 'Responsibility', EhsFieldType.text,
          required: true, hint: 'e.g. Contractor, Client'),
      EhsField('certifiedDate', 'Certified Date', EhsFieldType.date,
          required: true, notApplicableKey: 'certifiedDateNotApplicable'),
      EhsField('expiryDate', 'Expiry Date', EhsFieldType.date,
          required: true, notApplicableKey: 'expiryDateNotApplicable'),
      EhsField('remarks', 'Remarks', EhsFieldType.multiline),
    ],
    titleOf: (r) => _s(r['requirement']),
    subtitleOf: (r) => 'Responsibility: ${_s(r['responsibility'])} · Expiry ${r['expiryDateNotApplicable'] == true ? 'N/A' : _d(r['expiryDate'])}',
    statusOf: (r) => (r['complianceStatus'] ?? r['status']) as String?,
  ),
  EhsRegister(
    id: 'machinery',
    title: 'Machinery',
    singular: 'Machinery record',
    icon: Icons.construction_outlined,
    color: const Color(0xFF92400E),
    path: 'machinery',
    documentType: 'machinery',
    readPerms: const ['EHS.MACHINERY.MANAGE'],
    createPerm: 'EHS.MACHINERY.MANAGE',
    updatePerm: 'EHS.MACHINERY.MANAGE',
    deletePerm: 'EHS.MACHINERY.MANAGE',
    fields: const [
      EhsField('equipmentName', 'Equipment Name', EhsFieldType.text, required: true),
      EhsField('idNumber', 'ID Number', EhsFieldType.text, required: true),
      EhsField('location', 'Location', EhsFieldType.text, required: true),
      EhsField('certifiedDate', 'Certified Date', EhsFieldType.date,
          required: true, notApplicableKey: 'certifiedDateNotApplicable'),
      EhsField('expiryDate', 'Expiry Date', EhsFieldType.date,
          required: true, notApplicableKey: 'expiryDateNotApplicable'),
      EhsField('isActive', 'Active at site', EhsFieldType.toggle),
      EhsField('remarks', 'Remarks', EhsFieldType.multiline),
    ],
    titleOf: (r) => _s(r['equipmentName']),
    subtitleOf: (r) => '${_s(r['idNumber'])} · ${_s(r['location'])} · Expiry ${r['expiryDateNotApplicable'] == true ? 'N/A' : _d(r['expiryDate'])}',
    statusOf: (r) => !_active(r) ? 'Inactive' : (r['complianceStatus'] ?? r['status']) as String?,
  ),
  EhsRegister(
    id: 'incidents-register',
    title: 'Incident Register',
    singular: 'Incident',
    icon: Icons.report_gmailerrorred_outlined,
    color: const Color(0xFFB91C1C),
    path: 'incidents-register',
    readPerms: const ['EHS.INCIDENTREGISTER.MANAGE'],
    createPerm: 'EHS.INCIDENTREGISTER.MANAGE',
    updatePerm: 'EHS.INCIDENTREGISTER.MANAGE',
    deletePerm: 'EHS.INCIDENTREGISTER.MANAGE',
    fields: [
      const EhsField('month', 'Month', EhsFieldType.text, required: true, hint: 'MMM-YY, e.g. Dec-26'),
      EhsField('date', 'Date', EhsFieldType.date, required: true, initial: _today()),
      const EhsField('category', 'Category', EhsFieldType.choice,
          options: ['Safety', 'Health', 'Environment'], initial: 'Safety'),
      const EhsField('incidentType', 'Incident Type', EhsFieldType.choice,
          options: ['First Aid', 'Near Miss', 'Dangerous Occurrence', 'Minor', 'Major', 'Fatal'],
          initial: 'First Aid'),
      const EhsField('description', 'Description', EhsFieldType.multiline),
    ],
    titleOf: (r) => '${_s(r['incidentType'])} · ${_s(r['category'])}',
    subtitleOf: (r) => '${_s(r['month'])} · ${_d(r['date'])}${_s(r['description']).isNotEmpty ? '\n${_s(r['description'])}' : ''}',
  ),
  EhsRegister(
    id: 'vehicles',
    title: 'Vehicles',
    singular: 'Vehicle',
    icon: Icons.local_shipping_outlined,
    color: const Color(0xFF334155),
    path: 'vehicles',
    documentType: 'vehicle',
    readPerms: const ['EHS.VEHICLE.MANAGE'],
    createPerm: 'EHS.VEHICLE.MANAGE',
    updatePerm: 'EHS.VEHICLE.MANAGE',
    deletePerm: 'EHS.VEHICLE.MANAGE',
    fields: const [
      EhsField('vehicleNumber', 'Vehicle Number', EhsFieldType.text, required: true),
      EhsField('vehicleType', 'Vehicle Type', EhsFieldType.text, required: true),
      EhsField('fitnessCertDate', 'Fitness Cert. Expiry', EhsFieldType.date,
          required: true, notApplicableKey: 'fitnessCertDateNotApplicable'),
      EhsField('insuranceDate', 'Insurance Expiry', EhsFieldType.date,
          required: true, notApplicableKey: 'insuranceDateNotApplicable'),
      EhsField('pollutionDate', 'Pollution (PUC) Expiry', EhsFieldType.date,
          required: true, notApplicableKey: 'pollutionDateNotApplicable'),
      EhsField('isActive', 'Active at site', EhsFieldType.toggle),
      EhsField('remarks', 'Remarks', EhsFieldType.multiline),
    ],
    titleOf: (r) => _s(r['vehicleNumber']),
    subtitleOf: (r) =>
        '${_s(r['vehicleType'])} · Fitness ${_d(r['fitnessCertDate'])} · Insurance ${_d(r['insuranceDate'])} · PUC ${_d(r['pollutionDate'])}',
    statusOf: (r) => ehsExpiryStatus([
      if (r['fitnessCertDateNotApplicable'] != true) r['fitnessCertDate'] as String?,
      if (r['insuranceDateNotApplicable'] != true) r['insuranceDate'] as String?,
      if (r['pollutionDateNotApplicable'] != true) r['pollutionDate'] as String?,
    ], active: _active(r)),
  ),
  EhsRegister(
    id: 'competencies',
    title: 'Competency',
    singular: 'Competency record',
    icon: Icons.verified_user_outlined,
    color: const Color(0xFF0E7490),
    path: 'competencies',
    documentType: 'competency',
    readPerms: const ['EHS.COMPETENCY.MANAGE'],
    createPerm: 'EHS.COMPETENCY.MANAGE',
    updatePerm: 'EHS.COMPETENCY.MANAGE',
    deletePerm: 'EHS.COMPETENCY.MANAGE',
    fields: const [
      EhsField('name', 'Name', EhsFieldType.text, required: true),
      EhsField('role', 'Role', EhsFieldType.text, required: true, hint: 'e.g. Operator, Driver'),
      EhsField('vehicleMachine', 'Vehicle / Machine', EhsFieldType.text, required: true),
      EhsField('licenseExpiry', 'License Expiry', EhsFieldType.date, required: true),
      EhsField('fitnessExpiry', 'Medical Fitness Expiry', EhsFieldType.date,
          required: true, notApplicableKey: 'fitnessExpiryNotApplicable'),
      EhsField('isActive', 'Active at site', EhsFieldType.toggle),
    ],
    titleOf: (r) => _s(r['name']),
    subtitleOf: (r) =>
        '${_s(r['role'])} · ${_s(r['vehicleMachine'])} · License ${_d(r['licenseExpiry'])}',
    statusOf: (r) => ehsExpiryStatus([
      r['licenseExpiry'] as String?,
      if (r['fitnessExpiryNotApplicable'] != true) r['fitnessExpiry'] as String?,
    ], active: _active(r)),
  ),
];
