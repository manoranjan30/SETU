import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:equatable/equatable.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:setu_mobile/core/api/api_exceptions.dart';
import 'package:setu_mobile/core/api/setu_api_client.dart';
import 'package:setu_mobile/core/database/app_database.dart' show SyncQueueData;
import 'package:setu_mobile/core/network/network_status.dart';
import 'package:setu_mobile/core/sync/snag_offline_cache.dart';
import 'package:setu_mobile/core/sync/snag_offline_journal.dart';
import 'package:setu_mobile/core/sync/sync_service.dart';
import 'package:setu_mobile/features/quality/data/models/snag_desnag_models.dart';

// ==================== EVENTS ====================

abstract class SnagDesnagEvent extends Equatable {
  const SnagDesnagEvent();
  @override
  List<Object?> get props => [];
}

/// Loads the project's configured process steps and every unit's
/// snag/desnag status — the two calls the Dashboard and Unit Explorer both
/// need. Both endpoints are cheap (one row per step/unit, no item-level
/// detail), unlike opening an individual unit's workspace.
class LoadSnagOverview extends SnagDesnagEvent {
  final int projectId;
  const LoadSnagOverview(this.projectId);
  @override
  List<Object?> get props => [projectId];
}

/// Opens a single unit's snag list detail — used by the Unit Workspace.
/// Also the entry point that lets the mutating events below know which
/// project/unit to refresh after a successful action.
///
/// [snagListId] must be passed whenever the caller already knows it (from
/// [SnagUnitSummary.snagListId], e.g. navigating from the Unit Explorer) —
/// when present, this does a plain read (`GET lists/:listId`) and nothing
/// is created. When null (the unit has never been started), this does
/// **not** call the create-or-get endpoint either — per backend guidance,
/// simply opening/viewing a unit must never silently create its snag list
/// as a side effect. Instead [SnagUnitNotStarted] is emitted, and creation
/// only happens if the user explicitly dispatches [MarkSnagUnitReadyEvent].
class OpenSnagUnit extends SnagDesnagEvent {
  final int projectId;
  final int qualityUnitId;
  final int? epsNodeId;
  final int? snagListId;
  const OpenSnagUnit(this.projectId, this.qualityUnitId, {this.epsNodeId, this.snagListId});
  @override
  List<Object?> get props => [projectId, qualityUnitId, epsNodeId, snagListId];
}

/// Explicit "Mark Ready for Snagging" action for a unit's *very first*
/// readiness, where no snag list exists yet. Gated client-side on
/// `QUALITY.SNAG.CREATE` (`PermissionService.canCreateSnag`), matching the
/// backend's `@Permissions('QUALITY.SNAG.CREATE')` on `POST :projectId/lists`.
///
/// Not for starting the *next* configured cycle after a `released` unit —
/// that's [MarkNextSnagCycleReadyEvent], a different endpoint per the
/// July 2026 handoff (`POST .../lists` is documented as first-time-only;
/// reusing it for the next cycle would incorrectly try to create a second
/// list row for the same unit).
class MarkSnagUnitReadyEvent extends SnagDesnagEvent {
  final int projectId;
  final int qualityUnitId;
  final int? epsNodeId;
  const MarkSnagUnitReadyEvent(this.projectId, this.qualityUnitId, {this.epsNodeId});
  @override
  List<Object?> get props => [projectId, qualityUnitId, epsNodeId];
}

/// Maker action to start the next configured snag cycle once a unit is
/// `released` (its current cycle was finally closed but more cycles remain
/// per the project's configured process steps). Calls
/// `POST .../lists/:listId/mark-current-round-ready`, distinct from
/// [MarkSnagUnitReadyEvent]'s first-time `POST .../lists`. Gated on the
/// same `QUALITY.SNAG.CREATE` permission — verified against
/// `snag.controller.ts:markCurrentRoundReady`.
class MarkNextSnagCycleReadyEvent extends SnagDesnagEvent {
  final int projectId;
  final int listId;
  const MarkNextSnagCycleReadyEvent(this.projectId, this.listId);
  @override
  List<Object?> get props => [projectId, listId];
}

/// Raises a new snag point against the currently-open unit/round. Routed
/// through the bloc (rather than [SnagRaiseFlowPage] calling
/// [SetuApiClient] directly) so it can share [_runMutation]'s offline
/// fallback — see that method's doc comment.
class RaiseSnagItemEvent extends SnagDesnagEvent {
  final int? qualityRoomId;
  final String? roomLabel;
  final String defectTitle;
  final String? defectDescription;
  final String? trade;
  final int? vendorId;
  final String? vendorName;
  final String priority;
  final String? linkedChecklistItemId;
  final List<String> beforePhotoUrls;
  const RaiseSnagItemEvent({
    this.qualityRoomId,
    this.roomLabel,
    required this.defectTitle,
    this.defectDescription,
    this.trade,
    this.vendorId,
    this.vendorName,
    this.priority = 'medium',
    this.linkedChecklistItemId,
    this.beforePhotoUrls = const [],
  });
  @override
  List<Object?> get props => [
    qualityRoomId, roomLabel, defectTitle, defectDescription, trade,
    vendorId, vendorName, priority, linkedChecklistItemId, beforePhotoUrls,
  ];
}

class RectifySnagItemEvent extends SnagDesnagEvent {
  final int itemId;
  final List<String> afterPhotoUrls;
  final String? rectificationNotes;
  const RectifySnagItemEvent(this.itemId, {this.afterPhotoUrls = const [], this.rectificationNotes});
  @override
  List<Object?> get props => [itemId, afterPhotoUrls, rectificationNotes];
}

class BulkRectifySnagItemsEvent extends SnagDesnagEvent {
  final int roundNumber;
  final List<int> itemIds;
  final List<String> afterPhotoUrls;
  final String? rectificationNotes;
  const BulkRectifySnagItemsEvent(this.roundNumber, this.itemIds, {this.afterPhotoUrls = const [], this.rectificationNotes});
  @override
  List<Object?> get props => [roundNumber, itemIds, afterPhotoUrls, rectificationNotes];
}

class CloseSnagItemEvent extends SnagDesnagEvent {
  final int itemId;
  final String? remarks;
  final List<String>? closurePhotoUrls;
  const CloseSnagItemEvent(this.itemId, {this.remarks, this.closurePhotoUrls});
  @override
  List<Object?> get props => [itemId, remarks, closurePhotoUrls];
}

class BulkCloseSnagItemsEvent extends SnagDesnagEvent {
  final int roundNumber;
  final List<int> itemIds;
  final String? remarks;
  final List<String>? closurePhotoUrls;
  const BulkCloseSnagItemsEvent(this.roundNumber, this.itemIds, {this.remarks, this.closurePhotoUrls});
  @override
  List<Object?> get props => [roundNumber, itemIds, remarks, closurePhotoUrls];
}

class HoldSnagItemEvent extends SnagDesnagEvent {
  final int itemId;
  final String holdReason;
  const HoldSnagItemEvent(this.itemId, this.holdReason);
  @override
  List<Object?> get props => [itemId, holdReason];
}

class SubmitSnagPhaseEvent extends SnagDesnagEvent {
  final int roundId;
  final String? comments;
  const SubmitSnagPhaseEvent(this.roundId, {this.comments});
  @override
  List<Object?> get props => [roundId, comments];
}

class SubmitDesnagReleaseEvent extends SnagDesnagEvent {
  final int roundId;
  final String? comments;
  const SubmitDesnagReleaseEvent(this.roundId, {this.comments});
  @override
  List<Object?> get props => [roundId, comments];
}

/// [action] is `'APPROVE'` or `'REJECT'`. Eligibility is decided by the
/// backend's release strategy, never locally — a 403/400 here surfaces the
/// backend's own message (see [SnagDesnagBloc._friendlyError]).
class AdvanceSnagApprovalEvent extends SnagDesnagEvent {
  final int approvalId;
  final String action;
  final String? comments;
  const AdvanceSnagApprovalEvent(this.approvalId, {required this.action, this.comments});
  @override
  List<Object?> get props => [approvalId, action, comments];
}

/// Checker sends a rectified item back to `open` with remarks — the
/// backend increments `notSatisfactoryCount` and stores the rejection.
class RejectRectificationEvent extends SnagDesnagEvent {
  final int itemId;
  final String? remarks;
  const RejectRectificationEvent(this.itemId, {this.remarks});
  @override
  List<Object?> get props => [itemId, remarks];
}

/// Checker's final sign-off gate for a round — stricter than
/// [SubmitDesnagReleaseEvent]/[AdvanceSnagApprovalEvent]: the backend
/// requires every item in the round to be exactly `closed` first (see
/// [SnagRound.allItemsClosed]). Moves the unit to the next configured
/// cycle, or to `handover_ready` if this was the last one.
class FinalClosureEvent extends SnagDesnagEvent {
  final int roundId;
  final String? remarks;
  final String? signatureData;
  const FinalClosureEvent(this.roundId, {this.remarks, this.signatureData});
  @override
  List<Object?> get props => [roundId, remarks, signatureData];
}

/// Signed closure of the round's currently-active verifier level — the
/// *only* way a snag verifier/checker level should be closed per the
/// multi-level handoff (replaces [AdvanceSnagApprovalEvent] and
/// [FinalClosureEvent] for rounds using verifier levels; those two remain
/// only for any older round predating this workflow). Whether this closes
/// an intermediate level (the round then opens the next configured level
/// for raising) or the final one (the whole snag stage closes) is entirely
/// decided server-side — see `SnagRound.canFinalCloseStage`, which the UI
/// uses only to pick the button's label, never to change what gets sent.
///
/// [withoutPoints] is set when the checker confirmed closing a level at
/// which no snag points were raised (see `SnagRound.canCloseWithoutPoints`).
class CloseVerifierLevelEvent extends SnagDesnagEvent {
  final int roundId;
  final int levelOrder;
  final String? remarks;
  final String? signatureData;
  final bool withoutPoints;
  const CloseVerifierLevelEvent(
    this.roundId,
    this.levelOrder, {
    this.remarks,
    this.signatureData,
    this.withoutPoints = false,
  });
  @override
  List<Object?> get props => [roundId, levelOrder, remarks, signatureData, withoutPoints];
}

/// Checker reverts a ready-for-snag unit with zero raised points back to
/// unready — deletes the underlying list row (`resetReadyForSnag`), so
/// unlike the other mutating events there's nothing left to refetch
/// afterward; see [SnagUnitWasReset].
class ResetSnagReadyEvent extends SnagDesnagEvent {
  const ResetSnagReadyEvent();
}

/// Admin-only destructive override (August 2026 handoff) — deletes every
/// point/photo/approval/level closure for the round and rolls the stage
/// back to unready. [reason] is mandatory (`ResetSnagRoundDto.reason`); the
/// backend independently enforces the Admin-role check regardless of
/// permission grants, so this is never offered as a substitute for the
/// ordinary Checker/Maker flow — see the button gate in
/// `snag_unit_workspace_page.dart`.
class AdminResetSnagRoundToUnreadyEvent extends SnagDesnagEvent {
  final int roundId;
  final String reason;
  const AdminResetSnagRoundToUnreadyEvent(this.roundId, this.reason);
  @override
  List<Object?> get props => [roundId, reason];
}

/// Project-wide aggregation for the Dashboard — separate from
/// [LoadSnagOverview] since it hits its own endpoint
/// (`GET /snag/:projectId/analytics`).
class LoadSnagAnalytics extends SnagDesnagEvent {
  final int projectId;
  const LoadSnagAnalytics(this.projectId);
  @override
  List<Object?> get props => [projectId];
}

// ==================== STATES ====================

abstract class SnagDesnagState extends Equatable {
  const SnagDesnagState();
  @override
  List<Object?> get props => [];
}

class SnagDesnagInitial extends SnagDesnagState {
  const SnagDesnagInitial();
}

class SnagDesnagLoading extends SnagDesnagState {
  const SnagDesnagLoading();
}

class SnagDesnagOverviewLoaded extends SnagDesnagState {
  final List<SnagProcessStep> processSteps;
  final List<SnagUnitSummary> units;

  /// True when this came from [SnagOfflineCache] because the live request
  /// failed with no connectivity — see [SnagOfflineCache]'s doc comment.
  final bool isFromCache;

  const SnagDesnagOverviewLoaded({
    required this.processSteps,
    required this.units,
    this.isFromCache = false,
  });

  @override
  List<Object?> get props => [processSteps, units, isFromCache];
}

/// A unit was opened with no existing snag list ([OpenSnagUnit.snagListId]
/// was null) — nothing was created. The workspace should show a "Not
/// Started" screen offering [MarkSnagUnitReadyEvent] as the only way
/// forward, rather than any snag detail.
class SnagUnitNotStarted extends SnagDesnagState {
  final int projectId;
  final int qualityUnitId;
  final int? epsNodeId;
  const SnagUnitNotStarted(this.projectId, this.qualityUnitId, {this.epsNodeId});
  @override
  List<Object?> get props => [projectId, qualityUnitId, epsNodeId];
}

class SnagUnitDetailLoaded extends SnagDesnagState {
  final SnagList list;
  /// See [SnagDesnagOverviewLoaded.isFromCache].
  final bool isFromCache;
  const SnagUnitDetailLoaded(this.list, {this.isFromCache = false});
  @override
  List<Object?> get props => [list, isFromCache];
}

/// Mutating action in flight — keeps the current list visible (unlike
/// [SnagDesnagLoading], which blanks the screen) so the workspace doesn't
/// flash back to a spinner every time the user rectifies/closes an item.
class SnagUnitActionInProgress extends SnagDesnagState {
  final SnagList list;
  const SnagUnitActionInProgress(this.list);
  @override
  List<Object?> get props => [list];
}

class SnagActionSuccess extends SnagDesnagState {
  final String message;
  final SnagList list;
  const SnagActionSuccess({required this.message, required this.list});
  @override
  List<Object?> get props => [message, list];
}

/// Terminal state after a successful [ResetSnagReadyEvent] — the list row
/// is gone, so there's nothing left to display; the workspace page should
/// pop back to wherever it was opened from.
class SnagUnitWasReset extends SnagDesnagState {
  const SnagUnitWasReset();
}

class SnagAnalyticsLoaded extends SnagDesnagState {
  final SnagAnalytics analytics;
  const SnagAnalyticsLoaded(this.analytics);
  @override
  List<Object?> get props => [analytics];
}

class SnagDesnagError extends SnagDesnagState {
  final String message;
  const SnagDesnagError(this.message);
  @override
  List<Object?> get props => [message];
}

// ==================== BLOC ====================

class SnagDesnagBloc extends Bloc<SnagDesnagEvent, SnagDesnagState> {
  final SetuApiClient _api;
  final SyncService _syncService;

  SnagDesnagBloc({required SetuApiClient apiClient, required SyncService syncService})
      : _api = apiClient,
        _syncService = syncService,
        super(const SnagDesnagInitial()) {
    on<LoadSnagOverview>(_onLoadOverview);
    on<OpenSnagUnit>(_onOpenUnit);
    on<MarkSnagUnitReadyEvent>(_onMarkReady);
    on<MarkNextSnagCycleReadyEvent>(_onMarkNextCycleReady);
    on<RaiseSnagItemEvent>(_onRaiseItem);
    on<RectifySnagItemEvent>(_onRectifyItem);
    on<BulkRectifySnagItemsEvent>(_onBulkRectifyItems);
    on<CloseSnagItemEvent>(_onCloseItem);
    on<BulkCloseSnagItemsEvent>(_onBulkCloseItems);
    on<HoldSnagItemEvent>(_onHoldItem);
    on<SubmitSnagPhaseEvent>(_onSubmitSnagPhase);
    on<SubmitDesnagReleaseEvent>(_onSubmitDesnagRelease);
    on<AdvanceSnagApprovalEvent>(_onAdvanceApproval);
    on<RejectRectificationEvent>(_onRejectRectification);
    on<FinalClosureEvent>(_onFinalClosure);
    on<CloseVerifierLevelEvent>(_onCloseVerifierLevel);
    on<ResetSnagReadyEvent>(_onResetReady);
    on<AdminResetSnagRoundToUnreadyEvent>(_onAdminResetToUnready);
    on<LoadSnagAnalytics>(_onLoadAnalytics);
  }

  // Tracks which unit is currently open so mutating events (which only take
  // an itemId/roundId, matching their REST endpoints) know what to refresh
  // and re-emit afterward without the UI having to pass projectId/listId
  // through every single action call.
  int? _projectId;
  SnagList? _currentList;

  Future<void> _onLoadOverview(
    LoadSnagOverview event,
    Emitter<SnagDesnagState> emit,
  ) async {
    emit(const SnagDesnagLoading());
    try {
      final results = await NetworkPatience.race(
        Future.wait([
          _api.getSnagProcessSteps(event.projectId),
          _api.getSnagUnits(event.projectId),
        ]),
        // Slow network: show the saved unit board after 10 s.
        hasOffline: () async =>
            await (await SnagOfflineCache.create()).readOverview(event.projectId) != null,
      );
      final rawSteps = results[0];
      final rawUnits = results[1];
      final processSteps = rawSteps
          .whereType<Map<String, dynamic>>()
          .map(SnagProcessStep.fromJson)
          .where((s) => s.isActive)
          .toList()
        ..sort((a, b) => a.workflowSerialNo.compareTo(b.workflowSerialNo));
      final units = rawUnits.whereType<Map<String, dynamic>>().map(SnagUnitSummary.fromJson).toList();
      emit(SnagDesnagOverviewLoaded(processSteps: processSteps, units: units));
      // Snapshot the raw response for offline viewing — after emit so the
      // UI updates immediately rather than waiting on the disk write.
      final cache = await SnagOfflineCache.create();
      await cache.saveOverview(event.projectId, processSteps: rawSteps, units: rawUnits);
    } catch (e) {
      if (_isNetwork(e)) {
        final cached = await _tryLoadCachedOverview(event.projectId);
        if (cached != null) {
          emit(cached);
          return;
        }
      }
      emit(SnagDesnagError(_friendlyError(e)));
    }
  }

  /// Falls back to [SnagOfflineCache] for the process steps + unit board
  /// when the live request failed purely because the device is offline —
  /// see [SnagOfflineCache]'s doc comment for why only [NetworkException]
  /// (not a real server rejection) triggers this. Returns `null` if nothing
  /// has ever been cached for this project.
  Future<SnagDesnagOverviewLoaded?> _tryLoadCachedOverview(int projectId) async {
    final cache = await SnagOfflineCache.create();
    final cached = await cache.readOverview(projectId);
    if (cached == null) return null;
    final (rawSteps, rawUnits) = cached;
    final processSteps = rawSteps
        .whereType<Map<String, dynamic>>()
        .map(SnagProcessStep.fromJson)
        .where((s) => s.isActive)
        .toList()
      ..sort((a, b) => a.workflowSerialNo.compareTo(b.workflowSerialNo));
    final units = rawUnits.whereType<Map<String, dynamic>>().map(SnagUnitSummary.fromJson).toList();
    return SnagDesnagOverviewLoaded(processSteps: processSteps, units: units, isFromCache: true);
  }

  Future<void> _onOpenUnit(
    OpenSnagUnit event,
    Emitter<SnagDesnagState> emit,
  ) async {
    emit(const SnagDesnagLoading());
    _projectId = event.projectId;

    if (event.snagListId == null) {
      // No list exists for this unit yet. Do not call the create-or-get
      // endpoint just because the user opened/viewed it — per backend
      // guidance, a plain "flat entry" navigation must not silently create
      // the snag list as a side effect. Only MarkSnagUnitReadyEvent does that.
      _currentList = null;
      emit(SnagUnitNotStarted(event.projectId, event.qualityUnitId, epsNodeId: event.epsNodeId));
      return;
    }

    try {
      final data = await NetworkPatience.race(
        _api.getSnagListDetail(event.projectId, event.snagListId!),
        hasOffline: () async =>
            (await SnagOfflineCache.create()).hasListDetail(event.snagListId!),
      );
      final list = await _withPendingQueue(SnagList.fromJson(data));
      _currentList = list;
      emit(SnagUnitDetailLoaded(list));
      final cache = await SnagOfflineCache.create();
      await cache.saveListDetail(list.id, data);
    } catch (e) {
      if (_isNetwork(e)) {
        final cache = await SnagOfflineCache.create();
        final cachedData = await cache.readListDetail(event.snagListId!);
        if (cachedData != null) {
          final list = await _withPendingQueue(SnagList.fromJson(cachedData));
          _currentList = list;
          emit(SnagUnitDetailLoaded(list, isFromCache: true));
          return;
        }
      }
      emit(SnagDesnagError(_friendlyError(e)));
    }
  }

  /// Explicit "Mark Ready for Snagging" action for first-time readiness —
  /// the only path that creates a unit's snag list. See
  /// [MarkSnagUnitReadyEvent]'s doc comment.
  Future<void> _onMarkReady(
    MarkSnagUnitReadyEvent event,
    Emitter<SnagDesnagState> emit,
  ) async {
    emit(const SnagDesnagLoading());
    _projectId = event.projectId;
    try {
      final data = await _api.createOrGetSnagList(
        event.projectId,
        qualityUnitId: event.qualityUnitId,
        epsNodeId: event.epsNodeId,
      );
      final list = SnagList.fromJson(data);
      _currentList = list;
      emit(SnagUnitDetailLoaded(list));
    } catch (e) {
      emit(SnagDesnagError(_friendlyError(e)));
    }
  }

  /// Maker action to start the next configured snag cycle for a `released`
  /// unit. See [MarkNextSnagCycleReadyEvent]'s doc comment.
  Future<void> _onMarkNextCycleReady(
    MarkNextSnagCycleReadyEvent event,
    Emitter<SnagDesnagState> emit,
  ) async {
    final list = _currentList;
    if (list == null) return;
    emit(SnagUnitActionInProgress(list));
    try {
      final data = await _api.markSnagRoundReady(event.projectId, event.listId);
      final refreshed = SnagList.fromJson(data);
      _currentList = refreshed;
      emit(SnagActionSuccess(message: 'Snag ${refreshed.currentRound} started', list: refreshed));
    } catch (e) {
      emit(SnagDesnagError(_friendlyError(e)));
      if (_currentList != null) emit(SnagUnitDetailLoaded(_currentList!));
    }
  }

  /// Re-fetches the currently-open unit's detail — used after every
  /// mutating action so the UI reflects the real post-action state
  /// (updated statuses, counts, approval steps) rather than a locally
  /// guessed one. Uses the plain read endpoint (the list is guaranteed to
  /// already exist by the time this is called — every mutating event
  /// requires [_currentList] to be non-null first) rather than
  /// create-or-get, consistent with [_onOpenUnit] no longer touching that
  /// endpoint outside of [MarkSnagUnitReadyEvent].
  Future<SnagList> _refetchCurrentList() async {
    final projectId = _projectId;
    final list = _currentList;
    if (projectId == null || list == null) {
      throw StateError('No snag unit is open — call OpenSnagUnit first.');
    }
    final data = await _api.getSnagListDetail(projectId, list.id);
    // Keep the offline snapshot current, and keep queued offline work
    // visible on top of the fresh server copy.
    try {
      await (await SnagOfflineCache.create()).saveListDetail(list.id, data);
    } catch (_) {}
    final refreshed = await _withPendingQueue(SnagList.fromJson(data));
    _currentList = refreshed;
    return refreshed;
  }

  /// Runs a mutating [action] against [_api], then refreshes and emits the
  /// unit's current state — shared by every rectify/close/hold/submit/
  /// approval handler below so each one is just "call this endpoint."
  ///
  /// When [onOffline] is provided and [action] fails with a
  /// [NetworkException] (no connectivity, not a server-side rejection), the
  /// mutation is queued for later delivery instead of surfacing an error:
  /// [onOffline] enqueues the equivalent [SyncQueue] entry and returns an
  /// optimistically-updated [SnagList] (built in-memory — this bloc has no
  /// local cache table to persist it in, so a killed app loses the
  /// optimistic view, though the queued mutation itself survives in Drift
  /// and still syncs next launch). Handlers that pass no [onOffline]
  /// (hold/submit/approval/reject/final-closure) remain online-only, since
  /// those are checker/approval actions ordinarily done with connectivity,
  /// not on-site raise/rectify/close work.
  ///
  /// [journalAction]/[journalPayload] additionally record the mutation in
  /// [SnagOfflineJournal] — the on-device backup — whichever path it takes.
  Future<void> _runMutation(
    Emitter<SnagDesnagState> emit,
    Future<void> Function() action,
    String successMessage, {
    Future<SnagList> Function()? onOffline,
    String offlineMessage = 'Saved offline — will sync when back online',
    String? journalAction,
    Map<String, dynamic> Function()? journalPayload,
  }) async {
    final list = _currentList;
    if (list == null) return;
    emit(SnagUnitActionInProgress(list));
    var submitted = false;
    try {
      await action();
      submitted = true;
      if (journalAction != null) {
        await SnagOfflineJournal.record(
          action: journalAction,
          status: 'submitted_online',
          payload: journalPayload?.call(),
        );
      }
      final refreshed = await _refetchCurrentList();
      emit(SnagActionSuccess(message: successMessage, list: refreshed));
    } catch (e) {
      if (submitted) {
        // The server accepted the action; only the follow-up refresh failed.
        // Never queue it a second time.
        emit(SnagActionSuccess(message: successMessage, list: _currentList!));
        return;
      }
      if (_isNetwork(e) && onOffline != null) {
        try {
          final queued = await onOffline();
          _currentList = queued;
          emit(SnagActionSuccess(message: offlineMessage, list: queued));
          return;
        } catch (queueError) {
          emit(SnagDesnagError(_friendlyError(queueError)));
          if (_currentList != null) emit(SnagUnitDetailLoaded(_currentList!));
          return;
        }
      }
      if (journalAction != null) {
        await SnagOfflineJournal.record(
          action: journalAction,
          status: 'rejected_online',
          payload: journalPayload?.call(),
          error: _friendlyError(e),
        );
      }
      emit(SnagDesnagError(_friendlyError(e)));
      // Restore the last-known-good list so the workspace doesn't get
      // stuck on a bare error screen after a failed action.
      if (_currentList != null) emit(SnagUnitDetailLoaded(_currentList!));
    }
  }

  /// Returns [_currentList] with [update] applied to the round identified
  /// by [roundId] — used to optimistically insert a newly-raised item.
  SnagList _withUpdatedRound(int roundId, SnagRound Function(SnagRound) update) {
    final list = _currentList!;
    final rounds = list.rounds.map((r) => r.id == roundId ? update(r) : r).toList();
    return list.copyWith(rounds: rounds);
  }

  /// Returns [_currentList] with [update] applied to the single item whose
  /// id is [itemId], wherever it lives among the rounds.
  SnagList _updateItem(int itemId, SnagItem Function(SnagItem) update) {
    final list = _currentList!;
    final rounds = list.rounds.map((r) {
      if (!r.items.any((i) => i.id == itemId)) return r;
      return r.copyWith(items: r.items.map((i) => i.id == itemId ? update(i) : i).toList());
    }).toList();
    return list.copyWith(rounds: rounds);
  }

  /// Bulk variant of [_updateItem] — applies [update] to every item whose
  /// id is in [itemIds].
  SnagList _updateItems(List<int> itemIds, SnagItem Function(SnagItem) update) {
    final list = _currentList!;
    final idSet = itemIds.toSet();
    final rounds = list.rounds.map((r) {
      if (!r.items.any((i) => idSet.contains(i.id))) return r;
      return r.copyWith(items: r.items.map((i) => idSet.contains(i.id) ? update(i) : i).toList());
    }).toList();
    return list.copyWith(rounds: rounds);
  }

  Future<void> _onRaiseItem(RaiseSnagItemEvent event, Emitter<SnagDesnagState> emit) async {
    final projectId = _projectId;
    final list = _currentList;
    final round = list?.activeRound;
    if (projectId == null || list == null || round == null) return;
    var photos = event.beforePhotoUrls;
    Map<String, dynamic> payload() => {
          'projectId': projectId,
          'listId': list.id,
          'roundNumber': round.roundNumber,
          if (event.qualityRoomId != null) 'qualityRoomId': event.qualityRoomId,
          if (event.roomLabel != null) 'roomLabel': event.roomLabel,
          'defectTitle': event.defectTitle,
          if (event.defectDescription != null) 'defectDescription': event.defectDescription,
          if (event.trade != null) 'trade': event.trade,
          if (event.vendorId != null) 'vendorId': event.vendorId,
          if (event.vendorName != null) 'vendorName': event.vendorName,
          'priority': event.priority,
          if (event.linkedChecklistItemId != null) 'linkedChecklistItemId': event.linkedChecklistItemId,
          'beforePhotoUrls': photos,
          // Local display only (offline overlay); sync replay ignores it.
          'verifierLevelOrder': round.activeLevelOrder,
        };
    await _runMutation(
      emit,
      () async {
        photos = await _syncService.resolvePhotos(photos);
        await _api.addSnagItem(
          projectId, list.id, round.roundNumber,
          qualityRoomId: event.qualityRoomId,
          roomLabel: event.roomLabel,
          defectTitle: event.defectTitle,
          defectDescription: event.defectDescription,
          trade: event.trade,
          vendorId: event.vendorId,
          vendorName: event.vendorName,
          priority: event.priority,
          linkedChecklistItemId: event.linkedChecklistItemId,
          beforePhotoUrls: photos,
        );
      },
      'Snag point raised',
      journalAction: 'snag_item_raise',
      journalPayload: payload,
      onOffline: () async {
        await _queue('snag_item_raise', list.id, payload(), operation: 'create');
        // Rebuild from the queue (same path as a reload) so the new point
        // gets the same stable id it will have after refresh/re-open.
        return _withPendingQueue(_currentList!);
      },
    );
  }

  Future<void> _onRectifyItem(RectifySnagItemEvent event, Emitter<SnagDesnagState> emit) async {
    final projectId = _projectId;
    if (projectId == null) return;
    var photos = event.afterPhotoUrls;
    Map<String, dynamic> payload() => {
          'projectId': projectId,
          'itemId': event.itemId,
          'afterPhotoUrls': photos,
          if (event.rectificationNotes != null) 'rectificationNotes': event.rectificationNotes,
        };
    await _runMutation(
      emit,
      () async {
        photos = await _syncService.resolvePhotos(photos);
        await _api.rectifySnagItem(projectId, event.itemId,
            afterPhotoUrls: photos, rectificationNotes: event.rectificationNotes);
      },
      'Snag point marked rectified',
      journalAction: 'snag_item_rectify',
      journalPayload: payload,
      onOffline: () async {
        await _queue('snag_item_rectify', event.itemId, payload());
        return _updateItem(event.itemId, (item) => item.copyWith(
          status: SnagItemStatus.rectified,
          rectificationNotes: event.rectificationNotes,
          rectifiedAt: DateTime.now(),
          isPendingSync: true,
        ));
      },
    );
  }

  Future<void> _onBulkRectifyItems(BulkRectifySnagItemsEvent event, Emitter<SnagDesnagState> emit) async {
    final projectId = _projectId;
    final list = _currentList;
    if (projectId == null || list == null) return;
    var photos = event.afterPhotoUrls;
    Map<String, dynamic> payload() => {
          'projectId': projectId,
          'listId': list.id,
          'roundNumber': event.roundNumber,
          'itemIds': event.itemIds,
          'afterPhotoUrls': photos,
          if (event.rectificationNotes != null) 'rectificationNotes': event.rectificationNotes,
        };
    await _runMutation(
      emit,
      () async {
        photos = await _syncService.resolvePhotos(photos);
        await _api.bulkRectifySnagItems(projectId, list.id, event.roundNumber,
            itemIds: event.itemIds, afterPhotoUrls: photos, rectificationNotes: event.rectificationNotes);
      },
      '${event.itemIds.length} snag point${event.itemIds.length == 1 ? '' : 's'} marked rectified',
      journalAction: 'snag_item_bulk_rectify',
      journalPayload: payload,
      onOffline: () async {
        await _queue('snag_item_bulk_rectify', list.id, payload());
        return _updateItems(event.itemIds, (item) => item.copyWith(
          status: SnagItemStatus.rectified,
          rectificationNotes: event.rectificationNotes,
          rectifiedAt: DateTime.now(),
          isPendingSync: true,
        ));
      },
    );
  }

  Future<void> _onCloseItem(CloseSnagItemEvent event, Emitter<SnagDesnagState> emit) async {
    final projectId = _projectId;
    if (projectId == null) return;
    var photos = event.closurePhotoUrls;
    Map<String, dynamic> payload() => {
          'projectId': projectId,
          'itemId': event.itemId,
          if (event.remarks != null) 'remarks': event.remarks,
          if (photos != null) 'closurePhotoUrls': photos,
        };
    await _runMutation(
      emit,
      () async {
        if (photos != null) photos = await _syncService.resolvePhotos(photos!);
        await _api.closeSnagItem(projectId, event.itemId, remarks: event.remarks, closurePhotoUrls: photos);
      },
      'Snag point closed',
      journalAction: 'snag_item_close',
      journalPayload: payload,
      onOffline: () async {
        await _queue('snag_item_close', event.itemId, payload());
        return _updateItem(event.itemId, (item) => item.copyWith(
          status: SnagItemStatus.closed,
          closureRemarks: event.remarks,
          closedAt: DateTime.now(),
          isPendingSync: true,
        ));
      },
    );
  }

  Future<void> _onBulkCloseItems(BulkCloseSnagItemsEvent event, Emitter<SnagDesnagState> emit) async {
    final projectId = _projectId;
    final list = _currentList;
    if (projectId == null || list == null) return;
    var photos = event.closurePhotoUrls;
    Map<String, dynamic> payload() => {
          'projectId': projectId,
          'listId': list.id,
          'roundNumber': event.roundNumber,
          'itemIds': event.itemIds,
          if (event.remarks != null) 'remarks': event.remarks,
          if (photos != null) 'closurePhotoUrls': photos,
        };
    await _runMutation(
      emit,
      () async {
        if (photos != null) photos = await _syncService.resolvePhotos(photos!);
        await _api.bulkCloseSnagItems(projectId, list.id, event.roundNumber,
            itemIds: event.itemIds, remarks: event.remarks, closurePhotoUrls: photos);
      },
      '${event.itemIds.length} snag point${event.itemIds.length == 1 ? '' : 's'} closed',
      journalAction: 'snag_item_bulk_close',
      journalPayload: payload,
      onOffline: () async {
        await _queue('snag_item_bulk_close', list.id, payload());
        return _updateItems(event.itemIds, (item) => item.copyWith(
          status: SnagItemStatus.closed,
          closureRemarks: event.remarks,
          closedAt: DateTime.now(),
          isPendingSync: true,
        ));
      },
    );
  }

  Future<void> _onHoldItem(HoldSnagItemEvent event, Emitter<SnagDesnagState> emit) async {
    final projectId = _projectId;
    if (projectId == null) return;
    await _runMutation(
      emit,
      () => _api.holdSnagItem(projectId, event.itemId, holdReason: event.holdReason),
      'Snag point put on hold',
      journalAction: 'snag_item_hold',
      journalPayload: () => {'projectId': projectId, 'itemId': event.itemId, 'holdReason': event.holdReason},
      // Hold is a simple item-status flip with no round-level side effects
      // (unlike close-level/mark-ready, it can't change what the round's
      // active verifier level or gates are) — safe to apply optimistically.
      onOffline: () async {
        await _queue('snag_item_hold', event.itemId, {
          'projectId': projectId,
          'itemId': event.itemId,
          'holdReason': event.holdReason,
        });
        return _updateItem(event.itemId, (item) => item.copyWith(
          status: SnagItemStatus.onHold,
          holdReason: event.holdReason,
          isPendingSync: true,
        ));
      },
    );
  }

  Future<void> _onSubmitSnagPhase(SubmitSnagPhaseEvent event, Emitter<SnagDesnagState> emit) async {
    final projectId = _projectId;
    if (projectId == null) return;
    await _runMutation(
      emit,
      () => _api.submitSnagPhase(projectId, event.roundId, comments: event.comments),
      'Snag phase submitted',
    );
  }

  Future<void> _onSubmitDesnagRelease(SubmitDesnagReleaseEvent event, Emitter<SnagDesnagState> emit) async {
    final projectId = _projectId;
    if (projectId == null) return;
    await _runMutation(
      emit,
      () => _api.submitDesnagRelease(projectId, event.roundId, comments: event.comments),
      'Submitted for desnag approval',
    );
  }

  Future<void> _onAdvanceApproval(AdvanceSnagApprovalEvent event, Emitter<SnagDesnagState> emit) async {
    final projectId = _projectId;
    if (projectId == null) return;
    await _runMutation(
      emit,
      () => _api.advanceSnagApproval(projectId, event.approvalId, action: event.action, comments: event.comments),
      event.action == 'APPROVE' ? 'Desnag release approved' : 'Desnag release rejected',
    );
  }

  Future<void> _onRejectRectification(RejectRectificationEvent event, Emitter<SnagDesnagState> emit) async {
    final projectId = _projectId;
    if (projectId == null) return;
    await _runMutation(
      emit,
      () => _api.rejectSnagRectification(projectId, event.itemId, remarks: event.remarks),
      'Rectification marked not satisfactory',
      journalAction: 'snag_item_reject_rectification',
      journalPayload: () => {
        'projectId': projectId,
        'itemId': event.itemId,
        if (event.remarks != null) 'remarks': event.remarks,
      },
      // Like hold, this only flips the one item's own status/fields — it
      // doesn't change the round's active level or close/gate anything, so
      // it's safe to reflect locally before the server confirms it.
      onOffline: () async {
        await _queue('snag_item_reject_rectification', event.itemId, {
          'projectId': projectId,
          'itemId': event.itemId,
          if (event.remarks != null) 'remarks': event.remarks,
        });
        return _updateItem(event.itemId, (item) => item.copyWith(
          status: SnagItemStatus.open,
          notSatisfactoryCount: item.notSatisfactoryCount + 1,
          lastNotSatisfactoryRemarks: event.remarks,
          lastNotSatisfactoryAt: DateTime.now(),
          isPendingSync: true,
        ));
      },
    );
  }

  Future<void> _onFinalClosure(FinalClosureEvent event, Emitter<SnagDesnagState> emit) async {
    final projectId = _projectId;
    if (projectId == null) return;
    await _runMutation(
      emit,
      () => _api.finalCloseSnagRound(projectId, event.roundId, remarks: event.remarks, signatureData: event.signatureData),
      'Snag cycle finally closed',
    );
  }

  Future<void> _onCloseVerifierLevel(CloseVerifierLevelEvent event, Emitter<SnagDesnagState> emit) async {
    final projectId = _projectId;
    final list = _currentList;
    if (projectId == null || list == null) return;
    final round = list.rounds.where((r) => r.id == event.roundId).firstOrNull;
    // `canFinalCloseStage` is false for a level with no points (the backend
    // only sets it once points exist), so use the configured level list.
    final isFinal = round?.isActiveLevelLast ?? false;
    final successMessage = isFinal
        ? (event.withoutPoints
            ? 'Snag closed without points — unit marked de-snagged and ready for the next step'
            : 'Snag stage closed — unit marked de-snagged and ready for the next step')
        : (event.withoutPoints
            ? 'Level ${event.levelOrder} closed without points — next level is now open'
            : 'Level ${event.levelOrder} closed — next level is now open');
    Map<String, dynamic> payload() => {
          'projectId': projectId,
          'listId': list.id,
          'roundId': event.roundId,
          'roundNumber': round?.roundNumber,
          'levelOrder': event.levelOrder,
          'unitLabel': list.unitLabel,
          if (event.remarks != null) 'remarks': event.remarks,
          if (event.signatureData != null) 'signatureData': event.signatureData,
          'closeWithoutPoints': event.withoutPoints,
          'signedAt': DateTime.now().toIso8601String(),
        };
    await _runMutation(
      emit,
      () => _api.closeSnagVerifierLevel(
        projectId, event.roundId, event.levelOrder,
        remarks: event.remarks,
        signatureData: event.signatureData,
        closeWithoutPoints: event.withoutPoints,
      ),
      successMessage,
      journalAction: 'snag_level_close',
      journalPayload: payload,
      offlineMessage: 'Closure signed and saved offline — it will sync automatically when back online',
      onOffline: () async {
        // Lower priority than item actions (2) so any de-snag confirmations
        // made offline reach the server before this closure does.
        await _queue('snag_level_close', event.roundId, payload(), priority: 1);
        return _withUpdatedRound(event.roundId, (r) => r.copyWith(pendingLevelClosureOrder: event.levelOrder));
      },
    );
  }

  /// Re-applies every snag action still waiting in the offline [SyncQueue]
  /// to [base] — a list fresh from the server or the offline cache.
  ///
  /// Without this, points raised offline (and offline rectify/close/hold)
  /// existed only in this bloc's memory: pulling to refresh, or leaving and
  /// re-opening the unit, showed the server copy without them, as if they
  /// were lost. The queue is the durable source of truth, so rebuilding the
  /// overlay from it survives navigation and app restarts. Once a row syncs
  /// it is deleted from the queue and the server copy takes over.
  Future<SnagList> _withPendingQueue(SnagList base) async {
    List<SyncQueueData> rows;
    try {
      rows = await _syncService.pendingQueueItems(prefix: 'snag_');
    } catch (_) {
      return base;
    }
    if (rows.isEmpty) return base;

    var list = base;
    SnagList mapItems(Set<int> ids, SnagItem Function(SnagItem) f) {
      final rounds = list.rounds.map((r) {
        if (!r.items.any((i) => ids.contains(i.id))) return r;
        return r.copyWith(
            items: r.items.map((i) => ids.contains(i.id) ? f(i) : i).toList());
      }).toList();
      return list.copyWith(rounds: rounds);
    }

    int? asInt(dynamic v) => v is num ? v.toInt() : int.tryParse('$v');
    Set<int> idsOf(dynamic v) =>
        (v as List<dynamic>? ?? const []).map(asInt).whereType<int>().toSet();

    for (final row in rows) {
      Map<String, dynamic> p;
      try {
        p = jsonDecode(row.payload) as Map<String, dynamic>;
      } catch (_) {
        continue;
      }
      final at = row.createdAt;
      switch (row.entityType) {
        case 'snag_item_raise':
          if (asInt(p['listId']) != list.id) break;
          final rn = asInt(p['roundNumber']);
          final round = list.rounds.where((r) => r.roundNumber == rn).firstOrNull ??
              list.activeRound;
          if (round == null) break;
          // Stable id per queue row (negative = not yet on the server), so
          // repeated overlays never duplicate the point.
          final id = -row.id;
          if (round.items.any((i) => i.id == id)) break;
          // Only server-hosted photos — the evidence viewer resolves URLs
          // against the server, so a phone-local path would show broken.
          final photos = (p['beforePhotoUrls'] as List<dynamic>? ?? const [])
              .map((e) => e.toString())
              .where((u) => u.startsWith('http') || u.startsWith('/uploads'))
              .toList();
          final item = SnagItem(
            id: id,
            snagRoundId: round.id,
            qualityRoomId: asInt(p['qualityRoomId']),
            roomLabel: p['roomLabel'] as String?,
            defectTitle: p['defectTitle'] as String? ?? 'Snag point',
            defectDescription: p['defectDescription'] as String?,
            trade: p['trade'] as String?,
            vendorId: asInt(p['vendorId']),
            vendorName: p['vendorName'] as String?,
            priority: p['priority'] as String? ?? 'medium',
            raisedAt: at,
            verifierLevelOrder: asInt(p['verifierLevelOrder']) ?? round.activeLevelOrder,
            photos: [
              for (var i = 0; i < photos.length; i++)
                SnagPhoto(id: -(i + 1), type: SnagPhotoType.before, fileUrl: photos[i]),
            ],
            isPendingSync: true,
          );
          list = list.copyWith(
            rounds: list.rounds
                .map((r) => r.id == round.id ? r.copyWith(items: [...r.items, item]) : r)
                .toList(),
          );
          break;
        case 'snag_item_rectify':
        case 'snag_item_bulk_rectify':
          final ids = row.entityType == 'snag_item_rectify'
              ? {asInt(p['itemId'])}.whereType<int>().toSet()
              : idsOf(p['itemIds']);
          list = mapItems(ids, (i) => i.copyWith(
                status: SnagItemStatus.rectified,
                rectificationNotes: p['rectificationNotes'] as String?,
                rectifiedAt: at,
                isPendingSync: true,
              ));
          break;
        case 'snag_item_close':
        case 'snag_item_bulk_close':
          final ids = row.entityType == 'snag_item_close'
              ? {asInt(p['itemId'])}.whereType<int>().toSet()
              : idsOf(p['itemIds']);
          list = mapItems(ids, (i) => i.copyWith(
                status: SnagItemStatus.closed,
                closureRemarks: p['remarks'] as String?,
                closedAt: at,
                isPendingSync: true,
              ));
          break;
        case 'snag_item_hold':
          list = mapItems({asInt(p['itemId'])}.whereType<int>().toSet(),
              (i) => i.copyWith(
                    status: SnagItemStatus.onHold,
                    holdReason: p['holdReason'] as String?,
                    isPendingSync: true,
                  ));
          break;
        case 'snag_item_reject_rectification':
          list = mapItems({asInt(p['itemId'])}.whereType<int>().toSet(),
              (i) => i.copyWith(
                    status: SnagItemStatus.open,
                    notSatisfactoryCount: i.notSatisfactoryCount + 1,
                    lastNotSatisfactoryRemarks: p['remarks'] as String?,
                    lastNotSatisfactoryAt: at,
                    isPendingSync: true,
                  ));
          break;
        case 'snag_level_close':
          final roundId = asInt(p['roundId']);
          final level = asInt(p['levelOrder']);
          if (roundId == null || level == null) break;
          list = list.copyWith(
            rounds: list.rounds
                .map((r) => r.id == roundId ? r.copyWith(pendingLevelClosureOrder: level) : r)
                .toList(),
          );
          break;
      }
    }
    return list;
  }

  /// Queues [payload] for [SyncService] and writes the same record to the
  /// on-device backup journal.
  Future<int> _queue(
    String entityType,
    int entityId,
    Map<String, dynamic> payload, {
    String operation = 'update',
    int priority = 2,
  }) async {
    final queueId = await _syncService.enqueue(
      entityType: entityType,
      entityId: entityId,
      operation: operation,
      payload: payload,
      priority: priority,
    );
    await SnagOfflineJournal.record(
      action: entityType,
      status: 'queued_offline',
      queueId: queueId,
      payload: payload,
    );
    return queueId;
  }

  /// The API client rejects with a [DioException] whose `error` is the
  /// [ApiException] built by its error interceptor — unwrap it so callers
  /// can match on the specific subtype.
  Object _unwrap(Object e) => e is DioException && e.error is ApiException ? e.error! : e;

  /// Weak signal / offline / server unreachable → save offline instead of
  /// failing. Same rule as the sync engine (includes `unknown`-type socket
  /// errors and 502–504 gateway responses, which the old check missed).
  bool _isNetwork(Object e) {
    final inner = _unwrap(e);
    if (inner is NetworkException) return true;
    if (e is DioException && e.response?.statusCode == 401) return false;
    return SyncService.isConnectivityFailure(e);
  }

  Future<void> _onResetReady(ResetSnagReadyEvent event, Emitter<SnagDesnagState> emit) async {
    final projectId = _projectId;
    final list = _currentList;
    if (projectId == null || list == null) return;
    emit(SnagUnitActionInProgress(list));
    try {
      await _api.resetSnagReady(projectId, list.id);
      // The list row is gone — refetching would just recreate it via
      // create-or-get, undoing the reset. Nothing to show; the workspace
      // page pops on this state instead.
      _currentList = null;
      emit(const SnagUnitWasReset());
    } catch (e) {
      emit(SnagDesnagError(_friendlyError(e)));
      if (_currentList != null) emit(SnagUnitDetailLoaded(_currentList!));
    }
  }

  /// See [AdminResetSnagRoundToUnreadyEvent]'s doc comment. Uses a custom
  /// handler rather than [_runMutation] because the response shape branches
  /// on whether the whole list was deleted (round 1) or just rolled back
  /// (later rounds) — [_runMutation]'s generic refetch-after-success can't
  /// tell those apart.
  Future<void> _onAdminResetToUnready(
    AdminResetSnagRoundToUnreadyEvent event,
    Emitter<SnagDesnagState> emit,
  ) async {
    final projectId = _projectId;
    final list = _currentList;
    if (projectId == null || list == null) return;
    emit(SnagUnitActionInProgress(list));
    try {
      final data = await _api.adminResetSnagRoundToUnready(projectId, event.roundId, reason: event.reason);
      if (data['deletedList'] == true) {
        // Whole list gone — nothing left to show, same as ResetSnagReadyEvent.
        _currentList = null;
        emit(const SnagUnitWasReset());
        return;
      }
      final refreshed = SnagList.fromJson(data);
      _currentList = refreshed;
      emit(SnagActionSuccess(message: 'Stage reset — unit is waiting for Maker readiness', list: refreshed));
    } catch (e) {
      emit(SnagDesnagError(_friendlyError(e)));
      if (_currentList != null) emit(SnagUnitDetailLoaded(_currentList!));
    }
  }

  Future<void> _onLoadAnalytics(LoadSnagAnalytics event, Emitter<SnagDesnagState> emit) async {
    emit(const SnagDesnagLoading());
    try {
      final data = await _api.getSnagAnalytics(event.projectId);
      emit(SnagAnalyticsLoaded(SnagAnalytics.fromJson(data)));
    } catch (e) {
      emit(SnagDesnagError(_friendlyError(e)));
    }
  }

  /// Prefers the backend's own error message over a generic one — release-
  /// strategy rejections and phase-state validation errors are already
  /// written for end users. Falls back to the handoff's suggested copy
  /// only when the backend gives a bare, unhelpful message.
  String _friendlyError(Object error) {
    final e = _unwrap(error);
    if (e is UnauthorizedException) return 'Session expired. Please log in again.';
    if (e is NetworkException) return 'No connection. Check your network and try again.';
    if (e is ForbiddenException) {
      return e.message == 'Forbidden'
          ? 'You are not assigned to approve this desnag release.'
          : e.message;
    }
    if (e is BadRequestException) {
      if (e.message.contains('At least one snag point is required')) {
        return 'The server does not yet allow closing a level without snag points. '
            'The backend update for "close without points" is pending.';
      }
      return e.message;
    }
    if (e is NotFoundException) return 'This snag record no longer exists on the server. Pull to refresh.';
    if (e is ApiException) {
      final msg = e.message.trim();
      if (msg.isNotEmpty && msg != 'Server error' && msg != 'Unknown error' && msg != 'Internal server error') {
        return msg;
      }
      return 'Server error${e.statusCode != null ? ' (${e.statusCode})' : ''}. Please try again.';
    }
    return 'Unexpected error: $e';
  }
}
