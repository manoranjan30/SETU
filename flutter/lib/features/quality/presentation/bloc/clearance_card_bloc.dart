import 'package:dio/dio.dart';
import 'package:equatable/equatable.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:setu_mobile/core/api/api_exceptions.dart';
import 'package:setu_mobile/core/api/setu_api_client.dart';
import 'package:setu_mobile/features/quality/data/models/quality_models.dart';

// ==================== EVENTS ====================

abstract class ClearanceCardEvent extends Equatable {
  const ClearanceCardEvent();
  @override
  List<Object?> get props => [];
}

class LoadClearanceCard extends ClearanceCardEvent {
  final int inspectionId;
  const LoadClearanceCard(this.inspectionId);
  @override
  List<Object?> get props => [inspectionId];
}

class UpdateClearanceHeader extends ClearanceCardEvent {
  final String? pourLocation;
  final String? pourNo;
  final String? gradeOfConcrete;
  final String? placementMethod;
  final String? concreteSupplier;
  final String? targetSlump;
  final String? cardDate;
  final String? pourStartTime;
  final String? pourEndTime;
  final double? estimatedConcreteQty;
  final int? cubeMouldCount;
  final int? vibratorCount;

  const UpdateClearanceHeader({
    this.pourLocation,
    this.pourNo,
    this.gradeOfConcrete,
    this.placementMethod,
    this.concreteSupplier,
    this.targetSlump,
    this.cardDate,
    this.pourStartTime,
    this.pourEndTime,
    this.estimatedConcreteQty,
    this.cubeMouldCount,
    this.vibratorCount,
  });
  @override
  List<Object?> get props => [pourLocation, pourNo, gradeOfConcrete];
}

class UpdateAttachment extends ClearanceCardEvent {
  final String key;
  final String value; // 'YES' | 'NO' | 'NA'
  const UpdateAttachment(this.key, this.value);
  @override
  List<Object?> get props => [key, value];
}

class UpdateAttachmentChecklistSelection extends ClearanceCardEvent {
  final String key;
  final List<int> selectedIds;
  const UpdateAttachmentChecklistSelection(this.key, this.selectedIds);
  @override
  List<Object?> get props => [key, selectedIds];
}

class AddSignoff extends ClearanceCardEvent {
  final String department;
  final String? designation;
  final String? personName;
  const AddSignoff(
      {required this.department, this.designation, this.personName});
  @override
  List<Object?> get props => [department, designation, personName];
}

class UpdateSignoffPerson extends ClearanceCardEvent {
  final int index;
  final String personName;
  const UpdateSignoffPerson(this.index, this.personName);
  @override
  List<Object?> get props => [index, personName];
}

class MarkSignoffSigned extends ClearanceCardEvent {
  final int index;
  final String signatureData;
  final String signedByName;
  const MarkSignoffSigned(this.index, this.signatureData, this.signedByName);
  @override
  List<Object?> get props => [index];
}

class MarkSignoffWaived extends ClearanceCardEvent {
  final int index;
  const MarkSignoffWaived(this.index);
  @override
  List<Object?> get props => [index];
}

class RemoveSignoff extends ClearanceCardEvent {
  final int index;
  const RemoveSignoff(this.index);
  @override
  List<Object?> get props => [index];
}

class SaveClearanceCard extends ClearanceCardEvent {
  const SaveClearanceCard();
}

class SubmitClearanceCard extends ClearanceCardEvent {
  const SubmitClearanceCard();
}

class ApproveClearanceCard extends ClearanceCardEvent {
  final String? remarks;
  const ApproveClearanceCard({this.remarks});
  @override
  List<Object?> get props => [remarks];
}

class RejectClearanceCard extends ClearanceCardEvent {
  final String reason;
  const RejectClearanceCard(this.reason);
  @override
  List<Object?> get props => [reason];
}

/// Adds an already-uploaded [ClearanceAttachmentDocument] to the card's local state.
/// Dispatched by the UI after a successful multipart upload.
class AddClearanceDocument extends ClearanceCardEvent {
  final String lineKey;
  final ClearanceAttachmentDocument document;
  const AddClearanceDocument(this.lineKey, this.document);
  @override
  List<Object?> get props => [lineKey, document.id];
}

/// Calls the delete API, then removes the document from the card's local state.
class DeleteClearanceDocument extends ClearanceCardEvent {
  final String lineKey;
  final String documentId;
  const DeleteClearanceDocument(this.lineKey, this.documentId);
  @override
  List<Object?> get props => [lineKey, documentId];
}

// ==================== STATES ====================

abstract class ClearanceCardState extends Equatable {
  const ClearanceCardState();
  @override
  List<Object?> get props => [];
}

class ClearanceCardInitial extends ClearanceCardState {
  const ClearanceCardInitial();
}

class ClearanceCardLoading extends ClearanceCardState {
  const ClearanceCardLoading();
}

class ClearanceCardLoaded extends ClearanceCardState {
  final QualityPrePourClearanceCard card;
  const ClearanceCardLoaded(this.card);
  @override
  List<Object?> get props => [card];
}

class ClearanceCardSaving extends ClearanceCardState {
  final QualityPrePourClearanceCard card;
  const ClearanceCardSaving(this.card);
  @override
  List<Object?> get props => [card];
}

class ClearanceCardActionSuccess extends ClearanceCardState {
  final String message;
  final QualityPrePourClearanceCard card;
  const ClearanceCardActionSuccess({required this.message, required this.card});
  @override
  List<Object?> get props => [message, card];
}

class ClearanceCardError extends ClearanceCardState {
  final String message;

  /// Raw `e.toString()` behind [message] — see [PourCardError.technicalDetail]
  /// for why this is kept separately and surfaced in a "Technical details"
  /// section rather than folded into the friendly message.
  final String? technicalDetail;
  const ClearanceCardError(this.message, {this.technicalDetail});
  @override
  List<Object?> get props => [message, technicalDetail];
}

// ==================== BLOC ====================

class ClearanceCardBloc extends Bloc<ClearanceCardEvent, ClearanceCardState> {
  final SetuApiClient _api;

  ClearanceCardBloc({required SetuApiClient apiClient})
      : _api = apiClient,
        super(const ClearanceCardInitial()) {
    on<LoadClearanceCard>(_onLoad);
    on<UpdateClearanceHeader>(_onUpdateHeader);
    on<UpdateAttachment>(_onUpdateAttachment);
    on<UpdateAttachmentChecklistSelection>(
        _onUpdateAttachmentChecklistSelection);
    on<AddSignoff>(_onAddSignoff);
    on<UpdateSignoffPerson>(_onUpdateSignoffPerson);
    on<MarkSignoffSigned>(_onMarkSigned);
    on<MarkSignoffWaived>(_onMarkWaived);
    on<RemoveSignoff>(_onRemoveSignoff);
    on<SaveClearanceCard>(_onSave);
    on<SubmitClearanceCard>(_onSubmit);
    on<ApproveClearanceCard>(_onApprove);
    on<RejectClearanceCard>(_onReject);
    on<AddClearanceDocument>(_onAddDocument);
    on<DeleteClearanceDocument>(_onDeleteDocument);
  }

  QualityPrePourClearanceCard? _card;

  Future<void> _onLoad(
      LoadClearanceCard event, Emitter<ClearanceCardState> emit) async {
    emit(const ClearanceCardLoading());
    try {
      final data = await _api.getClearanceCard(event.inspectionId);
      _card = QualityPrePourClearanceCard.fromJson(data);
      emit(ClearanceCardLoaded(_card!));
    } catch (e) {
      emit(ClearanceCardError(_friendlyError(e), technicalDetail: e.toString()));
    }
  }

  void _onUpdateHeader(
      UpdateClearanceHeader event, Emitter<ClearanceCardState> emit) {
    if (_card == null) return;
    _card = _card!.copyWith(
      pourLocation: event.pourLocation ?? _card!.pourLocation,
      pourNo: event.pourNo ?? _card!.pourNo,
      gradeOfConcrete: event.gradeOfConcrete ?? _card!.gradeOfConcrete,
      placementMethod: event.placementMethod ?? _card!.placementMethod,
      concreteSupplier: event.concreteSupplier ?? _card!.concreteSupplier,
      targetSlump: event.targetSlump ?? _card!.targetSlump,
      cardDate: event.cardDate ?? _card!.cardDate,
      pourStartTime: event.pourStartTime ?? _card!.pourStartTime,
      pourEndTime: event.pourEndTime ?? _card!.pourEndTime,
      estimatedConcreteQty:
          event.estimatedConcreteQty ?? _card!.estimatedConcreteQty,
      cubeMouldCount: event.cubeMouldCount ?? _card!.cubeMouldCount,
      vibratorCount: event.vibratorCount ?? _card!.vibratorCount,
    );
    emit(ClearanceCardLoaded(_card!));
  }

  void _onUpdateAttachment(
      UpdateAttachment event, Emitter<ClearanceCardState> emit) {
    if (_card == null) return;
    final attachments = Map<String, String>.from(_card!.attachments)
      ..[event.key] = event.value;
    _card = _card!.copyWith(attachments: attachments);
    emit(ClearanceCardLoaded(_card!));
  }

  void _onUpdateAttachmentChecklistSelection(
      UpdateAttachmentChecklistSelection event,
      Emitter<ClearanceCardState> emit) {
    if (_card == null) return;
    final selections =
        Map<String, List<int>>.from(_card!.attachmentChecklistSelections)
          ..[event.key] = List<int>.from(event.selectedIds);
    _card = _card!.copyWith(attachmentChecklistSelections: selections);
    emit(ClearanceCardLoaded(_card!));
  }

  void _onAddSignoff(AddSignoff event, Emitter<ClearanceCardState> emit) {
    if (_card == null) return;
    final signoffs = List<ClearanceSignoff>.from(_card!.signoffs)
      ..add(ClearanceSignoff(
        department: event.department,
        designation: event.designation,
        isActive: true,
        personName: event.personName,
        status: ClearanceSignoffStatus.pending,
      ));
    _card = _card!.copyWith(signoffs: signoffs);
    emit(ClearanceCardLoaded(_card!));
  }

  void _onUpdateSignoffPerson(
      UpdateSignoffPerson event, Emitter<ClearanceCardState> emit) {
    if (_card == null) return;
    final signoffs = List<ClearanceSignoff>.from(_card!.signoffs);
    if (event.index >= 0 && event.index < signoffs.length) {
      signoffs[event.index] =
          signoffs[event.index].copyWith(personName: event.personName);
    }
    _card = _card!.copyWith(signoffs: signoffs);
    emit(ClearanceCardLoaded(_card!));
  }

  void _onMarkSigned(
      MarkSignoffSigned event, Emitter<ClearanceCardState> emit) {
    if (_card == null) return;
    final signoffs = List<ClearanceSignoff>.from(_card!.signoffs);
    if (event.index >= 0 && event.index < signoffs.length) {
      signoffs[event.index] = signoffs[event.index].copyWith(
        status: ClearanceSignoffStatus.signed,
        signedDate: DateTime.now().toIso8601String(),
        signatureData: event.signatureData,
        signatureMode: 'DRAWN_NOW',
        signedByName: event.signedByName,
      );
    }
    _card = _card!.copyWith(signoffs: signoffs);
    emit(ClearanceCardLoaded(_card!));
  }

  void _onMarkWaived(
      MarkSignoffWaived event, Emitter<ClearanceCardState> emit) {
    if (_card == null) return;
    final signoffs = List<ClearanceSignoff>.from(_card!.signoffs);
    if (event.index >= 0 && event.index < signoffs.length) {
      signoffs[event.index] = signoffs[event.index].copyWith(
        status: ClearanceSignoffStatus.waived,
      );
    }
    _card = _card!.copyWith(signoffs: signoffs);
    emit(ClearanceCardLoaded(_card!));
  }

  void _onRemoveSignoff(RemoveSignoff event, Emitter<ClearanceCardState> emit) {
    if (_card == null) return;
    final signoffs = List<ClearanceSignoff>.from(_card!.signoffs);
    if (event.index >= 0 && event.index < signoffs.length) {
      signoffs.removeAt(event.index);
    }
    _card = _card!.copyWith(signoffs: signoffs);
    emit(ClearanceCardLoaded(_card!));
  }

  Future<void> _onSave(
      SaveClearanceCard event, Emitter<ClearanceCardState> emit) async {
    if (_card == null) return;
    // Snapshot attachment state before the API call — restored if the backend
    // save response omits the attachments map (returns {}).
    final savedAttachments = Map<String, String>.from(_card!.attachments);
    final savedSelections = Map<String, List<int>>.from(
      _card!.attachmentChecklistSelections
          .map((k, v) => MapEntry(k, List<int>.from(v))),
    );
    emit(ClearanceCardSaving(_card!));
    try {
      final data = await _api.saveClearanceCard(
        _card!.inspectionId,
        _card!.toSaveJson(),
      );
      final returned = QualityPrePourClearanceCard.fromJson(data);
      // The save endpoint does not reliably echo back attachment selections —
      // always preserve what the user set locally so nothing is reset to NO.
      _card = returned.copyWith(
        attachments: savedAttachments,
        attachmentChecklistSelections: savedSelections,
      );
      emit(ClearanceCardActionSuccess(
          message: 'Clearance card saved', card: _card!));
    } catch (e) {
      emit(ClearanceCardError(_friendlyError(e), technicalDetail: e.toString()));
    }
  }

  Future<void> _onSubmit(
      SubmitClearanceCard event, Emitter<ClearanceCardState> emit) async {
    if (_card == null) return;
    emit(ClearanceCardSaving(_card!));
    try {
      final data = await _api.submitClearanceCard(_card!.inspectionId);
      _card = QualityPrePourClearanceCard.fromJson(data);
      emit(ClearanceCardActionSuccess(
          message: 'Clearance card submitted for approval', card: _card!));
    } catch (e) {
      emit(ClearanceCardError(_friendlyError(e), technicalDetail: e.toString()));
    }
  }

  Future<void> _onApprove(
      ApproveClearanceCard event, Emitter<ClearanceCardState> emit) async {
    if (_card == null) return;
    final inspectionId = _card!.inspectionId;
    emit(ClearanceCardSaving(_card!));
    try {
      await _api.approveClearanceCard(inspectionId, remarks: event.remarks);
      // Re-fetch rather than trust the approve response's own shape — with
      // a multi-level workflow this call may have only advanced to the next
      // level (card still SUBMITTED) rather than fully approved it, and the
      // GET endpoint is the one guaranteed to return the fresh
      // approvalWorkflow (active level, levels[]) either way.
      final data = await _api.getClearanceCard(inspectionId);
      _card = QualityPrePourClearanceCard.fromJson(data);
      final isFinal = _card!.status == QualityCardStatus.approved;
      emit(ClearanceCardActionSuccess(
        message: isFinal ? 'Clearance card approved' : 'Level approved — next level is now active',
        card: _card!,
      ));
    } catch (e) {
      emit(ClearanceCardError(_friendlyError(e), technicalDetail: e.toString()));
    }
  }

  Future<void> _onReject(
      RejectClearanceCard event, Emitter<ClearanceCardState> emit) async {
    if (_card == null) return;
    final inspectionId = _card!.inspectionId;
    emit(ClearanceCardSaving(_card!));
    try {
      await _api.rejectClearanceCard(inspectionId, remarks: event.reason);
      final data = await _api.getClearanceCard(inspectionId);
      _card = QualityPrePourClearanceCard.fromJson(data);
      emit(ClearanceCardActionSuccess(
          message: 'Clearance card rejected', card: _card!));
    } catch (e) {
      emit(ClearanceCardError(_friendlyError(e), technicalDetail: e.toString()));
    }
  }

  void _onAddDocument(
      AddClearanceDocument event, Emitter<ClearanceCardState> emit) {
    if (_card == null) return;
    final current = List<ClearanceAttachmentDocument>.from(
      _card!.attachmentDocuments[event.lineKey] ?? [],
    );
    current.add(event.document);
    final updated = Map<String, List<ClearanceAttachmentDocument>>.from(
      _card!.attachmentDocuments,
    )..[event.lineKey] = current;
    _card = _card!.copyWith(attachmentDocuments: updated);
    emit(ClearanceCardLoaded(_card!));
  }

  Future<void> _onDeleteDocument(
      DeleteClearanceDocument event, Emitter<ClearanceCardState> emit) async {
    if (_card == null) return;
    try {
      await _api.deleteClearanceAttachment(
        inspectionId: _card!.inspectionId,
        attachmentId: event.documentId,
        lineKey: event.lineKey,
      );
      final current = List<ClearanceAttachmentDocument>.from(
        _card!.attachmentDocuments[event.lineKey] ?? [],
      )..removeWhere((d) => d.id == event.documentId);
      final updated = Map<String, List<ClearanceAttachmentDocument>>.from(
        _card!.attachmentDocuments,
      )..[event.lineKey] = current;
      _card = _card!.copyWith(attachmentDocuments: updated);
      emit(ClearanceCardLoaded(_card!));
    } catch (e) {
      emit(ClearanceCardError(_friendlyError(e), technicalDetail: e.toString()));
    }
  }

  /// Prefers the backend's own error message (release-strategy rejections,
  /// missing-field validation, wrong-state checks) over a generic string —
  /// those messages are already written for end users. See
  /// docs/mobile-handoff-quality-card-approval-release-strategy.md.
  String _friendlyError(Object e) {
    // SetuApiClient errors arrive as DioException wrapping the ApiException.
    if (e is DioException && e.error is ApiException) e = e.error!;
    if (e is DioException && e.response == null) {
      return 'No connection or weak signal. Check your network and try again.';
    }
    if (e is UnauthorizedException) {
      return 'Session expired. Please log in again.';
    }
    if (e is NetworkException) {
      return 'No connection. Check your network and try again.';
    }
    if (e is ForbiddenException) {
      return e.message == 'Forbidden'
          ? 'You are not assigned as an approver for this card.'
          : e.message;
    }
    if (e is BadRequestException) return e.message;
    if (e is ServerErrorException) {
      return e.message == 'Server error'
          ? 'The server hit an error loading this card. Please try again, or contact support if it keeps happening.'
          : 'Server error: ${e.message}';
    }
    if (e is TypeError || e is FormatException) {
      return 'Clearance card data could not be read by the mobile app. Please retry after updating the app.';
    }
    final msg = e.toString().toLowerCase();
    if (msg.contains('connection') || msg.contains('socket')) {
      return 'No connection. Check your network and try again.';
    }
    return 'An error occurred. Please try again.';
  }
}
