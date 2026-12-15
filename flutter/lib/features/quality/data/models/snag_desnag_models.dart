import 'package:equatable/equatable.dart';

/// Data models for the process-step/round/unit-workspace Snag/Desnag
/// module (`/api/snag/...`). Unrelated to the older flat `QualitySnag`
/// model in `quality_models.dart` (`/api/quality/:projectId/snags`) — that
/// is a separate, legacy punch-list feature this module does not replace.
///
/// Shapes verified directly against `backend/src/snag/**` (entities,
/// service, DTOs) rather than taken solely from handoff documentation.

// ============================================================
// ENUMS
// ============================================================

enum SnagListStatus {
  /// Synthetic, client-facing only — the backend has no `unready` member in
  /// its persisted `SnagListStatus` enum. `GET /snag/:projectId/units`
  /// returns the literal string `'unready'` for a unit with no snag list
  /// yet (see `snag.service.ts:listUnits`), so it must still be parsed here
  /// even though it's never actually stored.
  unready,
  readyForSnag, snagging, desnagging, released, handoverReady;

  static SnagListStatus fromString(String s) => switch (s) {
    'unready' => SnagListStatus.unready,
    'ready_for_snag' => SnagListStatus.readyForSnag,
    'desnagging' => SnagListStatus.desnagging,
    'released' => SnagListStatus.released,
    'handover_ready' => SnagListStatus.handoverReady,
    _ => SnagListStatus.snagging,
  };

  String get label => switch (this) {
    SnagListStatus.unready => 'Not Started',
    SnagListStatus.readyForSnag => 'Ready for Snagging',
    SnagListStatus.snagging => 'Snagging',
    SnagListStatus.desnagging => 'Desnagging',
    SnagListStatus.released => 'Released',
    SnagListStatus.handoverReady => 'Ready for Customer Inspection',
  };
}

enum SnagRoundSnagPhaseStatus {
  open, submitted;

  static SnagRoundSnagPhaseStatus fromString(String s) =>
      s == 'submitted' ? SnagRoundSnagPhaseStatus.submitted : SnagRoundSnagPhaseStatus.open;
}

enum SnagRoundDesnagPhaseStatus {
  locked, open, approvalPending, approved, rejected;

  static SnagRoundDesnagPhaseStatus fromString(String s) => switch (s) {
    'open' => SnagRoundDesnagPhaseStatus.open,
    'approval_pending' => SnagRoundDesnagPhaseStatus.approvalPending,
    'approved' => SnagRoundDesnagPhaseStatus.approved,
    'rejected' => SnagRoundDesnagPhaseStatus.rejected,
    _ => SnagRoundDesnagPhaseStatus.locked,
  };
}

enum SnagItemStatus {
  open, rectified, closed, onHold;

  static SnagItemStatus fromString(String s) => switch (s) {
    'rectified' => SnagItemStatus.rectified,
    'closed' => SnagItemStatus.closed,
    'on_hold' => SnagItemStatus.onHold,
    _ => SnagItemStatus.open,
  };

  String get label => switch (this) {
    SnagItemStatus.open => 'Open',
    SnagItemStatus.rectified => 'Rectified',
    SnagItemStatus.closed => 'Closed',
    SnagItemStatus.onHold => 'On Hold',
  };
}

enum SnagPhotoType {
  before, after, closure;

  static SnagPhotoType fromString(String s) => switch (s) {
    'after' => SnagPhotoType.after,
    'closure' => SnagPhotoType.closure,
    _ => SnagPhotoType.before,
  };
}

enum SnagApprovalStatus {
  pending, approved, rejected;

  static SnagApprovalStatus fromString(String s) => switch (s) {
    'approved' => SnagApprovalStatus.approved,
    'rejected' => SnagApprovalStatus.rejected,
    _ => SnagApprovalStatus.pending,
  };
}

enum SnagApprovalStepStatus {
  waiting, pending, approved, rejected;

  static SnagApprovalStepStatus fromString(String s) => switch (s) {
    'pending' => SnagApprovalStepStatus.pending,
    'approved' => SnagApprovalStepStatus.approved,
    'rejected' => SnagApprovalStepStatus.rejected,
    _ => SnagApprovalStepStatus.waiting,
  };
}

// ============================================================
// CONFIGURATION (read-only on mobile — never created/edited here)
// ============================================================

class SnagCommonPoint extends Equatable {
  final int id;
  final String title;
  final String? description;
  final String severity;
  final bool requiresEvidence;

  const SnagCommonPoint({
    required this.id,
    required this.title,
    this.description,
    this.severity = 'medium',
    this.requiresEvidence = false,
  });

  factory SnagCommonPoint.fromJson(Map<String, dynamic> j) => SnagCommonPoint(
    id: j['id'] as int? ?? 0,
    title: j['title'] as String? ?? '',
    description: j['description'] as String?,
    severity: j['severity'] as String? ?? 'medium',
    requiresEvidence: j['requiresEvidence'] as bool? ?? false,
  );

  @override
  List<Object?> get props => [id, title, description, severity, requiresEvidence];
}

class SnagProcessActivity extends Equatable {
  final int id;
  final int activityId;
  final String activityName;
  final List<SnagCommonPoint> commonPoints;

  const SnagProcessActivity({
    required this.id,
    required this.activityId,
    required this.activityName,
    this.commonPoints = const [],
  });

  factory SnagProcessActivity.fromJson(Map<String, dynamic> j) {
    final activity = j['activity'] as Map<String, dynamic>?;
    String? nonEmpty(dynamic v) {
      final s = v?.toString().trim();
      return (s == null || s.isEmpty) ? null : s;
    }

    return SnagProcessActivity(
      id: j['id'] as int? ?? 0,
      activityId: j['activityId'] as int? ?? 0,
      // Snag activities configured on the web are often *custom* (typed
      // name, no linked checklist activity): the name is in
      // `customActivityName` and `activity` is null. Reading only
      // `activity.name` made every such row show as "Activity".
      activityName: nonEmpty(j['customActivityName']) ??
          nonEmpty(activity?['activityName']) ??
          nonEmpty(activity?['name']) ??
          nonEmpty(j['activityName']) ??
          nonEmpty(j['name']) ??
          'Activity',
      commonPoints: (j['commonPoints'] as List<dynamic>?)
              ?.map((e) => SnagCommonPoint.fromJson(e as Map<String, dynamic>))
              .where((p) => p.title.isNotEmpty)
              .toList() ??
          [],
    );
  }

  @override
  List<Object?> get props => [id, activityId, activityName, commonPoints];
}

class SnagProcessStep extends Equatable {
  final int id;
  final String name;
  final String? description;
  final int workflowSerialNo;
  final bool isActive;
  final List<SnagProcessActivity> activities;

  /// Per-step, admin-configured photo requirements — all default `false`
  /// (optional) on the backend. Mobile must check these rather than
  /// hard-coding photos as mandatory for any of the three stages.
  final bool raisePhotoRequired;
  final bool rectificationPhotoRequired;
  final bool desnagCompletionPhotoRequired;

  const SnagProcessStep({
    required this.id,
    required this.name,
    this.description,
    required this.workflowSerialNo,
    this.isActive = true,
    this.activities = const [],
    this.raisePhotoRequired = false,
    this.rectificationPhotoRequired = false,
    this.desnagCompletionPhotoRequired = false,
  });

  factory SnagProcessStep.fromJson(Map<String, dynamic> j) => SnagProcessStep(
    id: j['id'] as int? ?? 0,
    name: j['name'] as String? ?? '',
    description: j['description'] as String?,
    workflowSerialNo: j['workflowSerialNo'] as int? ?? 0,
    isActive: j['isActive'] as bool? ?? true,
    activities: (j['activities'] as List<dynamic>?)
            ?.map((e) => SnagProcessActivity.fromJson(e as Map<String, dynamic>))
            .toList() ??
        [],
    raisePhotoRequired: j['raisePhotoRequired'] as bool? ?? false,
    rectificationPhotoRequired: j['rectificationPhotoRequired'] as bool? ?? false,
    desnagCompletionPhotoRequired: j['desnagCompletionPhotoRequired'] as bool? ?? false,
  );

  @override
  List<Object?> get props => [
    id, name, description, workflowSerialNo, isActive, activities,
    raisePhotoRequired, rectificationPhotoRequired, desnagCompletionPhotoRequired,
  ];
}

// ============================================================
// UNIT EXPLORER
// ============================================================

/// One row from `GET /snag/:projectId/units` — a unit's snag/desnag status
/// pre-joined with its block/tower/floor labels. This is the only endpoint
/// cheap enough to call for every unit in a project; anything not present
/// here (item-level counts, aging) is not available without opening that
/// unit's own list detail.
class SnagUnitSummary extends Equatable {
  final int qualityUnitId;
  final String unitLabel;
  final int floorId;
  final String floorLabel;
  final int towerId;
  final String towerLabel;
  final int? blockId;
  final String? blockLabel;
  final int roomCount;
  final int? snagListId;
  final int currentRound;
  final SnagListStatus overallStatus;
  final int commonChecklistCount;

  const SnagUnitSummary({
    required this.qualityUnitId,
    required this.unitLabel,
    required this.floorId,
    required this.floorLabel,
    required this.towerId,
    required this.towerLabel,
    this.blockId,
    this.blockLabel,
    this.roomCount = 0,
    this.snagListId,
    this.currentRound = 1,
    this.overallStatus = SnagListStatus.snagging,
    this.commonChecklistCount = 0,
  });

  /// True until the unit's first snag list has been created (i.e. nobody
  /// has opened its workspace yet). The backend sends the synthetic status
  /// string `'unready'` for exactly this case (see [SnagListStatus.unready]);
  /// `snagListId == null` is kept as a defensive fallback in case that ever
  /// diverges.
  bool get isNotStarted => overallStatus == SnagListStatus.unready || snagListId == null;

  factory SnagUnitSummary.fromJson(Map<String, dynamic> j) => SnagUnitSummary(
    qualityUnitId: j['qualityUnitId'] as int? ?? 0,
    unitLabel: j['unitLabel'] as String? ?? '',
    floorId: j['floorId'] as int? ?? 0,
    floorLabel: j['floorLabel'] as String? ?? '',
    towerId: j['towerId'] as int? ?? 0,
    towerLabel: j['towerLabel'] as String? ?? '',
    blockId: j['blockId'] as int?,
    blockLabel: j['blockLabel'] as String?,
    roomCount: j['roomCount'] as int? ?? 0,
    snagListId: j['snagListId'] as int?,
    currentRound: j['currentRound'] as int? ?? 1,
    overallStatus: SnagListStatus.fromString(j['overallStatus'] as String? ?? 'snagging'),
    commonChecklistCount: j['commonChecklistCount'] as int? ?? 0,
  );

  @override
  List<Object?> get props => [
    qualityUnitId, unitLabel, floorId, towerId, blockId, snagListId,
    currentRound, overallStatus, commonChecklistCount,
  ];
}

/// A unit's status *relative to a specific process step being viewed* —
/// distinct from [SnagUnitSummary.overallStatus], which only describes the
/// unit's actual current round. The Unit Explorer must be process-step
/// first (per the mobile handoff's "Required Mobile Workflow Hierarchy"):
/// the same unit shows a different status depending on which step tab is
/// selected — e.g. a unit on round 2 shows "Snag 1 Completed" under the
/// Step 1 tab but "Snag 2 Open" under the Step 2 tab.
enum SnagStepUnitStatus {
  /// No snag list yet and this is the very first configured step.
  notReady,

  /// Either no snag list yet and this isn't the first step, or the unit's
  /// current round is behind this step with no pending readiness request
  /// for it — not enterable from this step's board.
  locked,

  /// This is the unit's current round and it's ready for the Checker to
  /// start raising points.
  readyForStep,

  /// This is the unit's current round and points are being raised.
  open,

  /// This is the unit's current round and it's in de-snag review.
  desnagActive,

  /// This is the unit's current round and it was just finally closed —
  /// waiting on the Maker to start the *next* configured step.
  closedNextPending,

  /// The unit is one step behind this one and `released` — the Maker can
  /// press "Mark Ready and Start Snag N" to advance it onto this step.
  readyRequestPending,

  /// The unit has already moved past this step.
  stepCompleted,

  /// Every configured step is finally closed.
  customerInspectionReady;

  /// Only [locked] units are non-actionable from the board — every other
  /// status either opens the unit's real current workspace (which exposes
  /// whatever action, if any, that status allows) or is a terminal/read
  /// state that's still safe to open.
  bool get isLocked => this == SnagStepUnitStatus.locked;

  String label(int selectedWorkflowSerialNo) => switch (this) {
    SnagStepUnitStatus.notReady => 'Not Ready',
    SnagStepUnitStatus.locked => 'Locked',
    SnagStepUnitStatus.readyForStep => 'Ready for Snag $selectedWorkflowSerialNo',
    SnagStepUnitStatus.open => 'Snag $selectedWorkflowSerialNo Open',
    SnagStepUnitStatus.desnagActive => 'De-snag $selectedWorkflowSerialNo Active',
    SnagStepUnitStatus.closedNextPending => 'Snag $selectedWorkflowSerialNo Closed — Next Pending',
    SnagStepUnitStatus.readyRequestPending => 'Ready Request Pending',
    SnagStepUnitStatus.stepCompleted => 'Snag $selectedWorkflowSerialNo Completed',
    SnagStepUnitStatus.customerInspectionReady => 'Ready for Customer Inspection',
  };

  /// Which of the step-card counter buckets this status rolls up into.
  SnagStepCounterBucket get bucket => switch (this) {
    SnagStepUnitStatus.readyForStep ||
    SnagStepUnitStatus.open ||
    SnagStepUnitStatus.desnagActive => SnagStepCounterBucket.active,
    SnagStepUnitStatus.readyRequestPending => SnagStepCounterBucket.waiting,
    SnagStepUnitStatus.stepCompleted ||
    SnagStepUnitStatus.customerInspectionReady ||
    SnagStepUnitStatus.closedNextPending => SnagStepCounterBucket.done,
    SnagStepUnitStatus.notReady || SnagStepUnitStatus.locked => SnagStepCounterBucket.locked,
  };
}

enum SnagStepCounterBucket { active, waiting, done, locked }

/// Maps [unit] to its [SnagStepUnitStatus] for the step whose
/// `workflowSerialNo` is [selectedWorkflowSerialNo] — the exact table from
/// the mobile handoff's "Unit Status Mapping For Selected Step".
SnagStepUnitStatus computeSnagStepUnitStatus(SnagUnitSummary unit, int selectedWorkflowSerialNo) {
  if (unit.snagListId == null) {
    return selectedWorkflowSerialNo == 1 ? SnagStepUnitStatus.notReady : SnagStepUnitStatus.locked;
  }
  if (unit.overallStatus == SnagListStatus.handoverReady) {
    return SnagStepUnitStatus.customerInspectionReady;
  }
  if (unit.currentRound > selectedWorkflowSerialNo) {
    return SnagStepUnitStatus.stepCompleted;
  }
  if (unit.currentRound < selectedWorkflowSerialNo) {
    if (unit.overallStatus == SnagListStatus.released && unit.currentRound + 1 == selectedWorkflowSerialNo) {
      return SnagStepUnitStatus.readyRequestPending;
    }
    return SnagStepUnitStatus.locked;
  }
  // unit.currentRound == selectedWorkflowSerialNo
  return switch (unit.overallStatus) {
    SnagListStatus.readyForSnag => SnagStepUnitStatus.readyForStep,
    SnagListStatus.snagging => SnagStepUnitStatus.open,
    SnagListStatus.desnagging => SnagStepUnitStatus.desnagActive,
    SnagListStatus.released => SnagStepUnitStatus.closedNextPending,
    SnagListStatus.handoverReady => SnagStepUnitStatus.customerInspectionReady,
    // Defensive only — snagListId != null here, so the backend's synthetic
    // 'unready' string (see SnagListStatus.unready's doc) shouldn't occur.
    SnagListStatus.unready => SnagStepUnitStatus.notReady,
  };
}

/// One contractor/vendor option from `GET /snag/:projectId/vendors` — used
/// by the Raise Snag Point form's vendor picker (August 2026 handoff).
class SnagVendor extends Equatable {
  final int id;
  final String name;
  final String? vendorCode;
  final String? contactPerson;
  final String? phone;
  final String? email;

  /// Aggregate work-order value for this vendor on the project, used to
  /// pre-select the largest-value vendor as the default in the Raise Snag
  /// form. `null`/absent means the backend doesn't (yet) return this — see
  /// `_SnagRaiseFlowPageState._defaultVendor`'s doc comment: as of this
  /// writing `GET /snag/:projectId/vendors` does not send it, so this stays
  /// null and no vendor is auto-selected until that's added server-side.
  final num? totalWorkOrderValue;

  const SnagVendor({
    required this.id,
    required this.name,
    this.vendorCode,
    this.contactPerson,
    this.phone,
    this.email,
    this.totalWorkOrderValue,
  });

  factory SnagVendor.fromJson(Map<String, dynamic> j) => SnagVendor(
    id: j['id'] as int? ?? 0,
    name: j['name'] as String? ?? '',
    vendorCode: j['vendorCode'] as String?,
    contactPerson: j['contactPerson'] as String?,
    phone: j['phone'] as String?,
    email: j['email'] as String?,
    totalWorkOrderValue: (j['totalWorkOrderValue'] ?? j['totalOrderValue'] ?? j['woValue']) as num?,
  );

  @override
  List<Object?> get props => [id, name, vendorCode, contactPerson, phone, email, totalWorkOrderValue];
}

// ============================================================
// UNIT WORKSPACE (snag list detail)
// ============================================================

class SnagPhoto extends Equatable {
  final int id;
  final SnagPhotoType type;
  final String fileUrl;

  const SnagPhoto({required this.id, required this.type, required this.fileUrl});

  factory SnagPhoto.fromJson(Map<String, dynamic> j) => SnagPhoto(
    id: j['id'] as int? ?? 0,
    type: SnagPhotoType.fromString(j['type'] as String? ?? 'before'),
    fileUrl: j['fileUrl'] as String? ?? '',
  );

  @override
  List<Object?> get props => [id, type, fileUrl];
}

class SnagItem extends Equatable {
  final int id;
  final int snagRoundId;
  final int? qualityRoomId;
  final String? roomLabel;
  final String defectTitle;
  final String? defectDescription;
  final String? trade;
  final String priority;
  final SnagItemStatus status;
  final String? holdReason;
  final String? rectificationNotes;
  final String? closureRemarks;
  final int notSatisfactoryCount;
  final String? lastNotSatisfactoryRemarks;
  final DateTime? lastNotSatisfactoryAt;
  final int? lastNotSatisfactoryByUserId;
  final DateTime? raisedAt;
  final DateTime? rectifiedAt;
  final DateTime? closedAt;

  /// Audit trail — who raised / rectified / de-snag confirmed the point.
  /// Ids are always sent by the backend; names only when it includes the
  /// user relation (see SNAG_RAISE_AFTER_RECTIFICATION_BACKEND_HANDOFF).
  final int? raisedById;
  final int? rectifiedById;
  final int? closedById;
  final String? raisedByName;
  final String? rectifiedByName;
  final String? closedByName;
  final List<SnagPhoto> photos;

  /// Which verifier level (within the round's Release Strategy step chain)
  /// raised this point — e.g. 1 = Contractor QC, 2 = Client Engineer.
  /// Defaults to 1 for older data raised before verifier levels existed.
  /// Drives both the "L{n} {name}" card badge and the item-action gating
  /// (`item.verifierLevelOrder == round.activeVerifierLevel.levelOrder`) —
  /// see `snag.service.ts:closeItem`/`rejectRectification`, which reject
  /// the action server-side otherwise.
  final int verifierLevelOrder;
  final String? verifierLevelName;

  /// Contractor/vendor linked at raise time (August 2026 handoff). [vendorId]
  /// is only present when a real vendor record was selected; [vendorName] is
  /// always the display snapshot — either the backend-resolved vendor's own
  /// name or the free-text name sent without an id.
  final int? vendorId;
  final String? vendorName;

  /// True for an optimistic item/update applied locally while its mutation
  /// (raise/rectify/close) sits in the offline sync queue — never set by
  /// [fromJson], since anything the server returns is by definition synced.
  /// Cleared once [SnagDesnagBloc] re-fetches the real state after the
  /// queued action lands.
  final bool isPendingSync;

  const SnagItem({
    required this.id,
    required this.snagRoundId,
    this.qualityRoomId,
    this.roomLabel,
    required this.defectTitle,
    this.defectDescription,
    this.trade,
    this.priority = 'medium',
    this.status = SnagItemStatus.open,
    this.holdReason,
    this.rectificationNotes,
    this.closureRemarks,
    this.notSatisfactoryCount = 0,
    this.lastNotSatisfactoryRemarks,
    this.lastNotSatisfactoryAt,
    this.lastNotSatisfactoryByUserId,
    this.raisedAt,
    this.rectifiedAt,
    this.closedAt,
    this.raisedById,
    this.rectifiedById,
    this.closedById,
    this.raisedByName,
    this.rectifiedByName,
    this.closedByName,
    this.photos = const [],
    this.verifierLevelOrder = 1,
    this.verifierLevelName,
    this.vendorId,
    this.vendorName,
    this.isPendingSync = false,
  });

  /// The backend keeps a single `photos` list tagged with a [SnagPhotoType]
  /// rather than three separate arrays — these mirror the handoff's
  /// "Snagged / Rectified / De-snag Confirmed" evidence sections without
  /// needing a second copy of the same data in JSON.
  List<SnagPhoto> get snaggedPhotos => photos.where((p) => p.type == SnagPhotoType.before).toList();
  List<SnagPhoto> get rectifiedPhotos => photos.where((p) => p.type == SnagPhotoType.after).toList();
  List<SnagPhoto> get desnagConfirmedPhotos => photos.where((p) => p.type == SnagPhotoType.closure).toList();

  SnagItem copyWith({
    SnagItemStatus? status,
    String? holdReason,
    String? rectificationNotes,
    String? closureRemarks,
    int? notSatisfactoryCount,
    String? lastNotSatisfactoryRemarks,
    DateTime? lastNotSatisfactoryAt,
    DateTime? raisedAt,
    DateTime? rectifiedAt,
    DateTime? closedAt,
    int? rectifiedById,
    int? closedById,
    String? rectifiedByName,
    String? closedByName,
    bool? isPendingSync,
  }) {
    return SnagItem(
      id: id,
      snagRoundId: snagRoundId,
      qualityRoomId: qualityRoomId,
      roomLabel: roomLabel,
      defectTitle: defectTitle,
      defectDescription: defectDescription,
      trade: trade,
      priority: priority,
      status: status ?? this.status,
      holdReason: holdReason ?? this.holdReason,
      rectificationNotes: rectificationNotes ?? this.rectificationNotes,
      closureRemarks: closureRemarks ?? this.closureRemarks,
      notSatisfactoryCount: notSatisfactoryCount ?? this.notSatisfactoryCount,
      lastNotSatisfactoryRemarks: lastNotSatisfactoryRemarks ?? this.lastNotSatisfactoryRemarks,
      lastNotSatisfactoryAt: lastNotSatisfactoryAt ?? this.lastNotSatisfactoryAt,
      lastNotSatisfactoryByUserId: lastNotSatisfactoryByUserId,
      raisedAt: raisedAt ?? this.raisedAt,
      rectifiedAt: rectifiedAt ?? this.rectifiedAt,
      closedAt: closedAt ?? this.closedAt,
      raisedById: raisedById,
      rectifiedById: rectifiedById ?? this.rectifiedById,
      closedById: closedById ?? this.closedById,
      raisedByName: raisedByName,
      rectifiedByName: rectifiedByName ?? this.rectifiedByName,
      closedByName: closedByName ?? this.closedByName,
      photos: photos,
      verifierLevelOrder: verifierLevelOrder,
      verifierLevelName: verifierLevelName,
      vendorId: vendorId,
      vendorName: vendorName,
      isPendingSync: isPendingSync ?? this.isPendingSync,
    );
  }

  factory SnagItem.fromJson(Map<String, dynamic> j) {
    DateTime? dt(dynamic v) => v == null ? null : DateTime.tryParse(v.toString());
    final vendorObj = j['vendor'] as Map<String, dynamic>?;
    return SnagItem(
      id: j['id'] as int? ?? 0,
      snagRoundId: j['snagRoundId'] as int? ?? 0,
      qualityRoomId: j['qualityRoomId'] as int?,
      roomLabel: j['roomLabel'] as String?,
      defectTitle: j['defectTitle'] as String? ?? '',
      defectDescription: j['defectDescription'] as String?,
      trade: j['trade'] as String?,
      priority: j['priority'] as String? ?? 'medium',
      status: SnagItemStatus.fromString(j['status'] as String? ?? 'open'),
      holdReason: j['holdReason'] as String?,
      rectificationNotes: j['rectificationNotes'] as String?,
      closureRemarks: j['closureRemarks'] as String?,
      notSatisfactoryCount: j['notSatisfactoryCount'] as int? ?? 0,
      lastNotSatisfactoryRemarks: j['lastNotSatisfactoryRemarks'] as String?,
      lastNotSatisfactoryAt: dt(j['lastNotSatisfactoryAt']),
      lastNotSatisfactoryByUserId: j['lastNotSatisfactoryById'] as int?,
      raisedAt: dt(j['raisedAt']),
      rectifiedAt: dt(j['rectifiedAt']),
      closedAt: dt(j['closedAt']),
      raisedById: (j['raisedById'] ?? j['raisedByVerifierUserId']) as int?,
      rectifiedById: j['rectifiedById'] as int?,
      closedById: j['closedById'] as int?,
      raisedByName: (j['raisedByName'] as String?) ?? _userName(j['raisedBy']),
      rectifiedByName: (j['rectifiedByName'] as String?) ?? _userName(j['rectifiedBy']),
      closedByName: (j['closedByName'] as String?) ?? _userName(j['closedBy']),
      photos: (j['photos'] as List<dynamic>?)
              ?.map((e) => SnagPhoto.fromJson(e as Map<String, dynamic>))
              .toList() ??
          [],
      verifierLevelOrder: j['verifierLevelOrder'] as int? ?? 1,
      verifierLevelName: j['verifierLevelName'] as String?,
      vendorId: j['vendorId'] as int?,
      vendorName: j['vendorName'] as String? ?? vendorObj?['name'] as String?,
    );
  }

  /// Display name from a user object the backend may embed
  /// (`displayName` → `fullName` → `name` → `username`, as the backend's
  /// own `getUserDisplayName` does).
  static String? _userName(dynamic u) {
    if (u is! Map) return null;
    for (final k in const ['displayName', 'fullName', 'name', 'username']) {
      final v = u[k];
      if (v is String && v.trim().isNotEmpty) return v.trim();
    }
    return null;
  }

  @override
  List<Object?> get props => [
    id, snagRoundId, defectTitle, status, priority, photos, notSatisfactoryCount,
    verifierLevelOrder, verifierLevelName, vendorId, vendorName, isPendingSync,
    raisedAt, rectifiedAt, closedAt, raisedById, rectifiedById, closedById,
  ];
}

class SnagApprovalStep extends Equatable {
  final int id;
  final int stepOrder;
  final String stepName;
  final int? assignedUserId;
  final List<int>? assignedUserIds;
  final SnagApprovalStepStatus status;
  final int? actedByUserId;
  final DateTime? actedAt;
  final String? comments;

  const SnagApprovalStep({
    required this.id,
    required this.stepOrder,
    required this.stepName,
    this.assignedUserId,
    this.assignedUserIds,
    this.status = SnagApprovalStepStatus.waiting,
    this.actedByUserId,
    this.actedAt,
    this.comments,
  });

  factory SnagApprovalStep.fromJson(Map<String, dynamic> j) => SnagApprovalStep(
    id: j['id'] as int? ?? 0,
    stepOrder: j['stepOrder'] as int? ?? 0,
    stepName: j['stepName'] as String? ?? '',
    assignedUserId: j['assignedUserId'] as int?,
    assignedUserIds: (j['assignedUserIds'] as List<dynamic>?)?.cast<int>(),
    status: SnagApprovalStepStatus.fromString(j['status'] as String? ?? 'waiting'),
    actedByUserId: j['actedByUserId'] as int?,
    actedAt: j['actedAt'] == null ? null : DateTime.tryParse(j['actedAt'].toString()),
    comments: j['comments'] as String?,
  );

  @override
  List<Object?> get props => [id, stepOrder, stepName, status];
}

class SnagApproval extends Equatable {
  final int id;
  final int currentStepOrder;
  final SnagApprovalStatus status;
  final List<SnagApprovalStep> steps;

  const SnagApproval({
    required this.id,
    required this.currentStepOrder,
    this.status = SnagApprovalStatus.pending,
    this.steps = const [],
  });

  factory SnagApproval.fromJson(Map<String, dynamic> j) => SnagApproval(
    id: j['id'] as int? ?? 0,
    currentStepOrder: j['currentStepOrder'] as int? ?? 1,
    status: SnagApprovalStatus.fromString(j['status'] as String? ?? 'pending'),
    steps: (j['steps'] as List<dynamic>?)
            ?.map((e) => SnagApprovalStep.fromJson(e as Map<String, dynamic>))
            .toList() ??
        [],
  );

  @override
  List<Object?> get props => [id, currentStepOrder, status, steps];
}

/// A signed sign-off record for one verifier level within a round — present
/// on [SnagVerifierLevel.closure] once that level has been closed. Matches
/// `snag_round_level_closure` (`snag.service.ts:closeVerifierLevel`).
class SnagLevelClosure extends Equatable {
  final int levelOrder;
  final String levelName;
  final int? closedByUserId;
  final DateTime? closedAt;
  final String? signatureData;
  final String? remarks;

  const SnagLevelClosure({
    required this.levelOrder,
    required this.levelName,
    this.closedByUserId,
    this.closedAt,
    this.signatureData,
    this.remarks,
  });

  factory SnagLevelClosure.fromJson(Map<String, dynamic> j) => SnagLevelClosure(
    levelOrder: j['levelOrder'] as int? ?? 1,
    levelName: j['levelName'] as String? ?? '',
    closedByUserId: j['closedById'] as int?,
    closedAt: j['closedAt'] == null ? null : DateTime.tryParse(j['closedAt'].toString()),
    signatureData: j['signatureData'] as String?,
    remarks: j['remarks'] as String?,
  );

  @override
  List<Object?> get props => [levelOrder, levelName, closedByUserId, closedAt, signatureData, remarks];
}

/// One verifier/checker level within a round's multi-level snag/de-snag
/// workflow — e.g. Level 1 Contractor QC, Level 2 Client Engineer — per the
/// "Snag Stage > Verifier Level" hierarchy from the mobile handoff. Derived
/// server-side from the round's Release Strategy approval steps
/// (`snag.service.ts:buildVerifierLevels`), enriched with per-level item
/// counts and, once closed, the [closure] signature record.
class SnagVerifierLevel extends Equatable {
  final int levelOrder;
  final String levelName;

  /// Raw backend status string (a [SnagRoundLevelStatus] value like
  /// 'snagging'/'rectification'/'desnagging'/'completed', or the
  /// underlying approval step's own status for a not-yet-reached future
  /// level). Prefer [isActive]/[isClosed] for UI branching — those are
  /// unambiguous; this is mostly for a supplementary label.
  final String status;
  final bool isActive;
  final int raisedCount;
  final int openCount;
  final int rectifiedPendingDesnagCount;
  final int desnagConfirmedCount;
  final int notSatisfactoryCount;
  final SnagLevelClosure? closure;

  const SnagVerifierLevel({
    required this.levelOrder,
    required this.levelName,
    this.status = 'snagging',
    this.isActive = false,
    this.raisedCount = 0,
    this.openCount = 0,
    this.rectifiedPendingDesnagCount = 0,
    this.desnagConfirmedCount = 0,
    this.notSatisfactoryCount = 0,
    this.closure,
  });

  bool get isClosed => closure != null;

  factory SnagVerifierLevel.fromJson(Map<String, dynamic> j) => SnagVerifierLevel(
    levelOrder: j['levelOrder'] as int? ?? 1,
    levelName: j['levelName'] as String? ?? 'Level 1',
    status: j['status'] as String? ?? 'snagging',
    isActive: j['isActive'] as bool? ?? false,
    raisedCount: j['raisedCount'] as int? ?? 0,
    openCount: j['openCount'] as int? ?? 0,
    rectifiedPendingDesnagCount: j['rectifiedPendingDesnagCount'] as int? ?? 0,
    desnagConfirmedCount: j['desnagConfirmedCount'] as int? ?? 0,
    notSatisfactoryCount: j['notSatisfactoryCount'] as int? ?? 0,
    closure: j['closure'] == null ? null : SnagLevelClosure.fromJson(j['closure'] as Map<String, dynamic>),
  );

  @override
  List<Object?> get props => [
    levelOrder, levelName, status, isActive, raisedCount, openCount,
    rectifiedPendingDesnagCount, desnagConfirmedCount, notSatisfactoryCount, closure,
  ];
}

class SnagRound extends Equatable {
  final int id;
  final int roundNumber;
  final SnagRoundSnagPhaseStatus snagPhaseStatus;
  final DateTime? snagSubmittedAt;
  final SnagRoundDesnagPhaseStatus desnagPhaseStatus;
  final DateTime? desnagReleasedAt;
  final bool isSkipped;
  final String? skipReason;
  final List<SnagItem> items;
  final List<SnagApproval> approvals;
  final DateTime? finalClosureSignedAt;
  final int? finalClosureSignedByUserId;
  final String? finalClosureSignatureData;
  final String? finalClosureRemarks;

  // ── Multi-level verifier workflow (see SnagVerifierLevel's doc comment) ──
  final List<SnagVerifierLevel> verifierLevels;
  final SnagVerifierLevel? activeVerifierLevel;
  final List<SnagLevelClosure> levelClosures;
  final int currentVerifierLevel;
  final String? currentVerifierLevelName;

  /// Backend-computed action gates (`snag.service.ts:serializeRound`) — the
  /// mobile handoff is explicit that these, not locally-derived state
  /// checks or role assumptions, are what should drive button visibility.
  final bool canRaiseSnag;
  final bool canRectify;
  final bool canConfirmDesnag;
  final bool canCloseLevel;
  final bool canFinalCloseStage;

  /// Client-only: the level whose closure was signed while offline and is
  /// waiting in the sync queue. Never sent by the backend.
  final int? pendingLevelClosureOrder;

  const SnagRound({
    required this.id,
    required this.roundNumber,
    this.snagPhaseStatus = SnagRoundSnagPhaseStatus.open,
    this.snagSubmittedAt,
    this.desnagPhaseStatus = SnagRoundDesnagPhaseStatus.locked,
    this.desnagReleasedAt,
    this.isSkipped = false,
    this.skipReason,
    this.items = const [],
    this.approvals = const [],
    this.finalClosureSignedAt,
    this.finalClosureSignedByUserId,
    this.finalClosureSignatureData,
    this.finalClosureRemarks,
    this.verifierLevels = const [],
    this.activeVerifierLevel,
    this.levelClosures = const [],
    this.currentVerifierLevel = 1,
    this.currentVerifierLevelName,
    this.canRaiseSnag = false,
    this.canRectify = false,
    this.canConfirmDesnag = false,
    this.canCloseLevel = false,
    this.canFinalCloseStage = false,
    this.pendingLevelClosureOrder,
  });

  SnagRound copyWith({List<SnagItem>? items, int? pendingLevelClosureOrder}) {
    return SnagRound(
      id: id,
      roundNumber: roundNumber,
      snagPhaseStatus: snagPhaseStatus,
      snagSubmittedAt: snagSubmittedAt,
      desnagPhaseStatus: desnagPhaseStatus,
      desnagReleasedAt: desnagReleasedAt,
      isSkipped: isSkipped,
      skipReason: skipReason,
      items: items ?? this.items,
      approvals: approvals,
      finalClosureSignedAt: finalClosureSignedAt,
      finalClosureSignedByUserId: finalClosureSignedByUserId,
      finalClosureSignatureData: finalClosureSignatureData,
      finalClosureRemarks: finalClosureRemarks,
      verifierLevels: verifierLevels,
      activeVerifierLevel: activeVerifierLevel,
      levelClosures: levelClosures,
      currentVerifierLevel: currentVerifierLevel,
      currentVerifierLevelName: currentVerifierLevelName,
      canRaiseSnag: canRaiseSnag,
      canRectify: canRectify,
      canConfirmDesnag: canConfirmDesnag,
      canCloseLevel: canCloseLevel,
      canFinalCloseStage: canFinalCloseStage,
      pendingLevelClosureOrder: pendingLevelClosureOrder ?? this.pendingLevelClosureOrder,
    );
  }

  int get activeLevelOrder => activeVerifierLevel?.levelOrder ?? currentVerifierLevel;

  List<SnagItem> get activeLevelItems =>
      items.where((i) => i.verifierLevelOrder == activeLevelOrder).toList();

  /// True when the active level is the last configured release-strategy
  /// level — closing it closes the whole snag stage (de-snagged).
  bool get isActiveLevelLast {
    if (verifierLevels.isEmpty) return true;
    final last = verifierLevels.map((l) => l.levelOrder).reduce((a, b) => a > b ? a : b);
    return activeLevelOrder >= last;
  }

  bool get hasPendingLevelClosure => pendingLevelClosureOrder != null;

  /// New snag points can be raised until the stage is finally closed —
  /// including after earlier points were rectified / the snag phase was
  /// submitted. Mirrors the backend's own add-item rule
  /// (`snag.service.ts:addItem` → `canReopenRoundBeforeFinalClosure`,
  /// which reopens a submitted round for additional snags). The backend's
  /// [canRaiseSnag] flag only covers the not-yet-submitted case, so it is
  /// extended here rather than trusted alone.
  bool get canRaiseSnagNow {
    if (isSkipped || isFinallyClosed || hasPendingLevelClosure) return false;
    if (canRaiseSnag) return true;
    return snagPhaseStatus != SnagRoundSnagPhaseStatus.open &&
        desnagPhaseStatus != SnagRoundDesnagPhaseStatus.locked;
  }

  bool get _closable => !isSkipped && !isFinallyClosed && !hasPendingLevelClosure;

  /// [canCloseLevel] from the backend, extended to the offline case where
  /// every active-level point was de-snag confirmed locally and is still
  /// waiting to sync (the backend flag can't know about those yet).
  bool get canCloseLevelNow {
    if (!_closable) return false;
    if (canCloseLevel) return true;
    final levelItems = activeLevelItems;
    return levelItems.isNotEmpty &&
        levelItems.every((i) => i.status == SnagItemStatus.closed) &&
        levelItems.any((i) => i.isPendingSync);
  }

  /// No snag points were raised at the active level — the checker may close
  /// it anyway after confirming the "close without points" warning.
  bool get canCloseWithoutPoints =>
      _closable && snagPhaseStatus == SnagRoundSnagPhaseStatus.open && activeLevelItems.isEmpty;

  int get openCount => items.where((i) => i.status == SnagItemStatus.open).length;
  int get rectifiedCount => items.where((i) => i.status == SnagItemStatus.rectified).length;
  int get closedCount => items.where((i) => i.status == SnagItemStatus.closed).length;

  bool get isFinallyClosed => finalClosureSignedAt != null;

  /// Desnag ready is enabled only when every non-cancelled item is
  /// rectified/closed/held — mirrors the `submit-release` backend rule so
  /// the button can be disabled locally without waiting on a round trip.
  bool get allItemsResolved =>
      items.isNotEmpty && items.every((i) => i.status != SnagItemStatus.open);

  /// Final closure is stricter than [allItemsResolved]: the backend
  /// requires *every* item to be exactly `closed` — an item left `on_hold`
  /// blocks it (`snag.service.ts:finalClosureRound`).
  bool get allItemsClosed =>
      items.isNotEmpty && items.every((i) => i.status == SnagItemStatus.closed);

  factory SnagRound.fromJson(Map<String, dynamic> j) {
    DateTime? dt(dynamic v) => v == null ? null : DateTime.tryParse(v.toString());
    return SnagRound(
      id: j['id'] as int? ?? 0,
      roundNumber: j['roundNumber'] as int? ?? 1,
      snagPhaseStatus: SnagRoundSnagPhaseStatus.fromString(j['snagPhaseStatus'] as String? ?? 'open'),
      snagSubmittedAt: dt(j['snagSubmittedAt']),
      desnagPhaseStatus: SnagRoundDesnagPhaseStatus.fromString(j['desnagPhaseStatus'] as String? ?? 'locked'),
      desnagReleasedAt: dt(j['desnagReleasedAt']),
      isSkipped: j['isSkipped'] as bool? ?? false,
      skipReason: j['skipReason'] as String?,
      items: (j['items'] as List<dynamic>?)
              ?.map((e) => SnagItem.fromJson(e as Map<String, dynamic>))
              .toList() ??
          [],
      approvals: (j['approvals'] as List<dynamic>?)
              ?.map((e) => SnagApproval.fromJson(e as Map<String, dynamic>))
              .toList() ??
          [],
      finalClosureSignedAt: dt(j['finalClosureSignedAt']),
      finalClosureSignedByUserId: j['finalClosureSignedById'] as int?,
      finalClosureSignatureData: j['finalClosureSignatureData'] as String?,
      finalClosureRemarks: j['finalClosureRemarks'] as String?,
      verifierLevels: (j['verifierLevels'] as List<dynamic>?)
              ?.map((e) => SnagVerifierLevel.fromJson(e as Map<String, dynamic>))
              .toList() ??
          [],
      activeVerifierLevel: j['activeVerifierLevel'] == null
          ? null
          : SnagVerifierLevel.fromJson(j['activeVerifierLevel'] as Map<String, dynamic>),
      levelClosures: (j['levelClosures'] as List<dynamic>?)
              ?.map((e) => SnagLevelClosure.fromJson(e as Map<String, dynamic>))
              .toList() ??
          [],
      currentVerifierLevel: j['currentVerifierLevel'] as int? ?? 1,
      currentVerifierLevelName: j['currentVerifierLevelName'] as String?,
      canRaiseSnag: j['canRaiseSnag'] as bool? ?? false,
      canRectify: j['canRectify'] as bool? ?? false,
      canConfirmDesnag: j['canConfirmDesnag'] as bool? ?? false,
      canCloseLevel: j['canCloseLevel'] as bool? ?? false,
      canFinalCloseStage: j['canFinalCloseStage'] as bool? ?? false,
    );
  }

  @override
  List<Object?> get props => [
    id, roundNumber, snagPhaseStatus, desnagPhaseStatus, isSkipped, items, approvals, finalClosureSignedAt,
    verifierLevels, activeVerifierLevel, levelClosures,
    canRaiseSnag, canRectify, canConfirmDesnag, canCloseLevel, canFinalCloseStage,
    pendingLevelClosureOrder,
  ];
}

class SnagRoom extends Equatable {
  final int id;
  final String name;
  const SnagRoom({required this.id, required this.name});

  factory SnagRoom.fromJson(Map<String, dynamic> j) =>
      SnagRoom(id: j['id'] as int? ?? 0, name: j['name'] as String? ?? '');

  @override
  List<Object?> get props => [id, name];
}

/// Full detail from `GET /snag/:projectId/lists/:listId` — everything
/// needed to render the unit workspace: current round, all rounds'
/// history, the project's configured process steps (for step labels), and
/// the unit's room list (for the room-selection step when raising a snag).
class SnagList extends Equatable {
  final int id;
  final int qualityUnitId;
  final String unitLabel;
  final int currentRound;
  final SnagListStatus overallStatus;
  final List<SnagProcessStep> processSteps;
  final List<SnagRound> rounds;
  final List<SnagRoom> rooms;

  const SnagList({
    required this.id,
    required this.qualityUnitId,
    required this.unitLabel,
    this.currentRound = 1,
    this.overallStatus = SnagListStatus.snagging,
    this.processSteps = const [],
    this.rounds = const [],
    this.rooms = const [],
  });

  SnagList copyWith({List<SnagRound>? rounds}) {
    return SnagList(
      id: id,
      qualityUnitId: qualityUnitId,
      unitLabel: unitLabel,
      currentRound: currentRound,
      overallStatus: overallStatus,
      processSteps: processSteps,
      rounds: rounds ?? this.rounds,
      rooms: rooms,
    );
  }

  /// The round matching [currentRound] — the one the workspace should
  /// default to showing. Falls back to the last round if not found.
  SnagRound? get activeRound {
    for (final r in rounds) {
      if (r.roundNumber == currentRound) return r;
    }
    return rounds.isEmpty ? null : rounds.last;
  }

  factory SnagList.fromJson(Map<String, dynamic> j) => SnagList(
    id: j['id'] as int? ?? 0,
    qualityUnitId: j['qualityUnitId'] as int? ?? 0,
    unitLabel: j['unitLabel'] as String? ?? '',
    currentRound: j['currentRound'] as int? ?? 1,
    overallStatus: SnagListStatus.fromString(j['overallStatus'] as String? ?? 'snagging'),
    processSteps: (j['processSteps'] as List<dynamic>?)
            ?.map((e) => SnagProcessStep.fromJson(e as Map<String, dynamic>))
            .toList() ??
        [],
    rounds: (j['rounds'] as List<dynamic>?)
            ?.map((e) => SnagRound.fromJson(e as Map<String, dynamic>))
            .toList() ??
        [],
    rooms: ((j['unit'] as Map<String, dynamic>?)?['rooms'] as List<dynamic>?)
            ?.map((e) => SnagRoom.fromJson(e as Map<String, dynamic>))
            .toList() ??
        [],
  );

  @override
  List<Object?> get props => [id, qualityUnitId, currentRound, overallStatus, rounds, rooms];
}

// ============================================================
// PROJECT ANALYTICS
// ============================================================

/// A generic `{label, count}` row — used for every `byX` breakdown and for
/// `agingBuckets`/`recurringSnags` in the analytics response, all of which
/// share this exact shape.
class SnagCountRow extends Equatable {
  final String label;
  final int count;
  const SnagCountRow({required this.label, required this.count});

  factory SnagCountRow.fromJson(Map<String, dynamic> j) =>
      SnagCountRow(label: j['label'] as String? ?? '', count: j['count'] as int? ?? 0);

  @override
  List<Object?> get props => [label, count];
}

class SnagBlockedUnit extends Equatable {
  final int listId;
  final String unitLabel;
  final int currentRound;
  final String status;
  const SnagBlockedUnit({
    required this.listId,
    required this.unitLabel,
    required this.currentRound,
    required this.status,
  });

  factory SnagBlockedUnit.fromJson(Map<String, dynamic> j) => SnagBlockedUnit(
    listId: j['listId'] as int? ?? 0,
    unitLabel: j['unitLabel'] as String? ?? '',
    currentRound: j['currentRound'] as int? ?? 1,
    status: j['status'] as String? ?? '',
  );

  @override
  List<Object?> get props => [listId, unitLabel, currentRound, status];
}

class SnagAnalyticsSummary extends Equatable {
  final int totalUnits;
  final int notReadyUnits;
  final int readyUnits;
  final int snaggingUnits;
  final int desnaggingUnits;
  final int customerInspectionReadyUnits;
  final int totalSnagPoints;
  final int openSnagPoints;
  final int rectifiedPendingDesnag;
  final int closedSnagPoints;
  final int notSatisfactoryPoints;
  final double averageOpenAgeDays;

  const SnagAnalyticsSummary({
    this.totalUnits = 0,
    this.notReadyUnits = 0,
    this.readyUnits = 0,
    this.snaggingUnits = 0,
    this.desnaggingUnits = 0,
    this.customerInspectionReadyUnits = 0,
    this.totalSnagPoints = 0,
    this.openSnagPoints = 0,
    this.rectifiedPendingDesnag = 0,
    this.closedSnagPoints = 0,
    this.notSatisfactoryPoints = 0,
    this.averageOpenAgeDays = 0,
  });

  factory SnagAnalyticsSummary.fromJson(Map<String, dynamic> j) => SnagAnalyticsSummary(
    totalUnits: j['totalUnits'] as int? ?? 0,
    notReadyUnits: j['notReadyUnits'] as int? ?? 0,
    readyUnits: j['readyUnits'] as int? ?? 0,
    snaggingUnits: j['snaggingUnits'] as int? ?? 0,
    desnaggingUnits: j['desnaggingUnits'] as int? ?? 0,
    customerInspectionReadyUnits: j['customerInspectionReadyUnits'] as int? ?? 0,
    totalSnagPoints: j['totalSnagPoints'] as int? ?? 0,
    openSnagPoints: j['openSnagPoints'] as int? ?? 0,
    rectifiedPendingDesnag: j['rectifiedPendingDesnag'] as int? ?? 0,
    closedSnagPoints: j['closedSnagPoints'] as int? ?? 0,
    notSatisfactoryPoints: j['notSatisfactoryPoints'] as int? ?? 0,
    averageOpenAgeDays: (j['averageOpenAgeDays'] as num?)?.toDouble() ?? 0,
  );

  @override
  List<Object?> get props => [
    totalUnits, notReadyUnits, readyUnits, snaggingUnits, desnaggingUnits,
    customerInspectionReadyUnits, totalSnagPoints, openSnagPoints,
    rectifiedPendingDesnag, closedSnagPoints, notSatisfactoryPoints, averageOpenAgeDays,
  ];
}

/// `GET /snag/:projectId/analytics` — project-wide aggregation the
/// dashboard previously couldn't show (no endpoint existed for it). Verified
/// directly against `snag.service.ts:getProjectAnalytics`.
///
/// Note: `summary.notReadyUnits` is computed backend-side by filtering on
/// the literal string `'unready'`
/// (`units.filter((unit) => unit.overallStatus === 'unready')`), which
/// matches [SnagListStatus.unready] — consistent with how [SnagUnitSummary]
/// parses the same field.
class SnagAnalytics extends Equatable {
  final SnagAnalyticsSummary summary;
  final List<SnagCountRow> byStatus;
  final List<SnagCountRow> byProcessStep;
  final List<SnagCountRow> byTower;
  final List<SnagCountRow> byFloor;
  final List<SnagCountRow> byRoom;
  final List<SnagCountRow> byActivity;
  final List<SnagCountRow> byPriority;
  final List<SnagCountRow> agingBuckets;
  final List<SnagCountRow> recurringSnags;
  final List<SnagBlockedUnit> blockedUnits;

  const SnagAnalytics({
    this.summary = const SnagAnalyticsSummary(),
    this.byStatus = const [],
    this.byProcessStep = const [],
    this.byTower = const [],
    this.byFloor = const [],
    this.byRoom = const [],
    this.byActivity = const [],
    this.byPriority = const [],
    this.agingBuckets = const [],
    this.recurringSnags = const [],
    this.blockedUnits = const [],
  });

  factory SnagAnalytics.fromJson(Map<String, dynamic> j) {
    List<SnagCountRow> rows(String key) => (j[key] as List<dynamic>?)
            ?.map((e) => SnagCountRow.fromJson(e as Map<String, dynamic>))
            .toList() ??
        [];
    return SnagAnalytics(
      summary: SnagAnalyticsSummary.fromJson(j['summary'] as Map<String, dynamic>? ?? {}),
      byStatus: rows('byStatus'),
      byProcessStep: rows('byProcessStep'),
      byTower: rows('byTower'),
      byFloor: rows('byFloor'),
      byRoom: rows('byRoom'),
      byActivity: rows('byActivity'),
      byPriority: rows('byPriority'),
      agingBuckets: rows('agingBuckets'),
      recurringSnags: rows('recurringSnags'),
      blockedUnits: (j['blockedUnits'] as List<dynamic>?)
              ?.map((e) => SnagBlockedUnit.fromJson(e as Map<String, dynamic>))
              .toList() ??
          [],
    );
  }

  @override
  List<Object?> get props => [summary, byStatus, byProcessStep, byTower, byFloor, byRoom, byActivity, byPriority, agingBuckets, recurringSnags, blockedUnits];
}
