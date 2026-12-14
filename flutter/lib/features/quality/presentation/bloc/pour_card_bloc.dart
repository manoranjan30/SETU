import 'package:dio/dio.dart';
import 'package:equatable/equatable.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:setu_mobile/core/api/api_exceptions.dart';
import 'package:setu_mobile/core/api/setu_api_client.dart';
import 'package:setu_mobile/features/quality/data/models/quality_models.dart';

// ==================== EVENTS ====================

abstract class PourCardEvent extends Equatable {
  const PourCardEvent();
  @override
  List<Object?> get props => [];
}

class LoadPourCard extends PourCardEvent {
  final int inspectionId;
  const LoadPourCard(this.inspectionId);
  @override
  List<Object?> get props => [inspectionId];
}

class AddPourEntry extends PourCardEvent {
  const AddPourEntry();
}

class RemovePourEntry extends PourCardEvent {
  final int index;
  const RemovePourEntry(this.index);
  @override
  List<Object?> get props => [index];
}

class UpdatePourEntry extends PourCardEvent {
  final int index;
  final PourCardEntry entry;
  const UpdatePourEntry(this.index, this.entry);
  @override
  List<Object?> get props => [index, entry];
}

/// Commits one entry's edits and immediately persists the whole card as a
/// draft — the entry detail screen's "Save" action dispatches this so a
/// per-entry save always doubles as an autosave, instead of relying on the
/// UI to fire two separate events in the right order.
class SavePourEntry extends PourCardEvent {
  final int index;
  final PourCardEntry entry;
  const SavePourEntry(this.index, this.entry);
  @override
  List<Object?> get props => [index, entry];
}

class UpdatePourCardHeader extends PourCardEvent {
  final String? elementName;
  final String? locationText;
  final String? remarks;
  final String? concreteGrade;
  final String? mixDesignApprovalRef;
  final String? specimenCode;
  const UpdatePourCardHeader({
    this.elementName,
    this.locationText,
    this.remarks,
    this.concreteGrade,
    this.mixDesignApprovalRef,
    this.specimenCode,
  });
  @override
  List<Object?> get props => [elementName, locationText, remarks];
}

class SavePourCard extends PourCardEvent {
  const SavePourCard();
}

class SubmitPourCard extends PourCardEvent {
  const SubmitPourCard();
}

class ApprovePourCard extends PourCardEvent {
  final String? remarks;
  const ApprovePourCard({this.remarks});
  @override
  List<Object?> get props => [remarks];
}

class RejectPourCard extends PourCardEvent {
  final String reason;
  const RejectPourCard(this.reason);
  @override
  List<Object?> get props => [reason];
}

// ==================== STATES ====================

abstract class PourCardState extends Equatable {
  const PourCardState();
  @override
  List<Object?> get props => [];
}

class PourCardInitial extends PourCardState {
  const PourCardInitial();
}

class PourCardLoading extends PourCardState {
  const PourCardLoading();
}

class PourCardLoaded extends PourCardState {
  final QualityPourCard card;
  const PourCardLoaded(this.card);
  @override
  List<Object?> get props => [card];
}

class PourCardSaving extends PourCardState {
  final QualityPourCard card;
  const PourCardSaving(this.card);
  @override
  List<Object?> get props => [card];
}

class PourCardActionSuccess extends PourCardState {
  final String message;
  final QualityPourCard card;
  const PourCardActionSuccess({required this.message, required this.card});
  @override
  List<Object?> get props => [message, card];
}

class PourCardError extends PourCardState {
  final String message;

  /// Raw `e.toString()` behind [message] — [message] is a friendly,
  /// end-user string, but for a genuinely unhandled backend exception
  /// (500 with no useful body) that friendly string is necessarily vague.
  /// This is shown in a collapsible "Technical details" section on the
  /// error screen so the user can actually report something specific
  /// instead of a bare "An error occurred."
  final String? technicalDetail;
  const PourCardError(this.message, {this.technicalDetail});
  @override
  List<Object?> get props => [message, technicalDetail];
}

// ==================== BLOC ====================

class PourCardBloc extends Bloc<PourCardEvent, PourCardState> {
  final SetuApiClient _api;

  PourCardBloc({required SetuApiClient apiClient})
      : _api = apiClient,
        super(const PourCardInitial()) {
    on<LoadPourCard>(_onLoad);
    on<AddPourEntry>(_onAddEntry);
    on<RemovePourEntry>(_onRemoveEntry);
    on<UpdatePourEntry>(_onUpdateEntry);
    on<SavePourEntry>(_onSaveEntry);
    on<UpdatePourCardHeader>(_onUpdateHeader);
    on<SavePourCard>(_onSave);
    on<SubmitPourCard>(_onSubmit);
    on<ApprovePourCard>(_onApprove);
    on<RejectPourCard>(_onReject);
  }

  QualityPourCard? _currentCard;

  Future<void> _onLoad(LoadPourCard event, Emitter<PourCardState> emit) async {
    emit(const PourCardLoading());
    try {
      final data = await _api.getPourCard(event.inspectionId);
      _currentCard = QualityPourCard.fromJson(data);
      emit(PourCardLoaded(_currentCard!));
    } catch (e) {
      emit(PourCardError(_friendlyError(e), technicalDetail: e.toString()));
    }
  }

  void _onAddEntry(AddPourEntry event, Emitter<PourCardState> emit) {
    if (_currentCard == null) return;
    final entries = List<PourCardEntry>.from(_currentCard!.entries)
      ..add(const PourCardEntry());
    _currentCard = _currentCard!.copyWith(entries: _withRunningTotals(entries));
    emit(PourCardLoaded(_currentCard!));
  }

  void _onRemoveEntry(RemovePourEntry event, Emitter<PourCardState> emit) {
    if (_currentCard == null) return;
    final entries = List<PourCardEntry>.from(_currentCard!.entries);
    if (event.index >= 0 && event.index < entries.length) {
      entries.removeAt(event.index);
    }
    _currentCard = _currentCard!.copyWith(entries: _withRunningTotals(entries));
    emit(PourCardLoaded(_currentCard!));
  }

  void _onUpdateEntry(UpdatePourEntry event, Emitter<PourCardState> emit) {
    if (_currentCard == null) return;
    final entries = List<PourCardEntry>.from(_currentCard!.entries);
    if (event.index >= 0 && event.index < entries.length) {
      entries[event.index] = event.entry;
    }
    _currentCard = _currentCard!.copyWith(entries: _withRunningTotals(entries));
    emit(PourCardLoaded(_currentCard!));
  }

  /// Commits [event.entry] into the entry list, recomputes the running
  /// cumulative-quantity column, and immediately persists the card as a
  /// draft — one entry save always doubles as an autosave of the whole card.
  Future<void> _onSaveEntry(
      SavePourEntry event, Emitter<PourCardState> emit) async {
    if (_currentCard == null) return;
    final entries = List<PourCardEntry>.from(_currentCard!.entries);
    if (event.index >= 0 && event.index < entries.length) {
      entries[event.index] = event.entry;
    }
    _currentCard = _currentCard!.copyWith(entries: _withRunningTotals(entries));

    emit(PourCardSaving(_currentCard!));
    try {
      final data = await _api.savePourCard(
        _currentCard!.inspectionId,
        _currentCard!.toSaveJson(),
      );
      _currentCard = QualityPourCard.fromJson(data);
      emit(PourCardActionSuccess(
        message: 'Entry saved',
        card: _currentCard!,
      ));
    } catch (e) {
      emit(PourCardError(_friendlyError(e), technicalDetail: e.toString()));
    }
  }

  /// Recomputes each entry's [PourCardEntry.cumulativeQtyM3] as a running
  /// sum of [PourCardEntry.quantityM3] in list order, so the "Cumulative
  /// Qty" PDF column is always correct without asking the user to add it up
  /// by hand.
  List<PourCardEntry> _withRunningTotals(List<PourCardEntry> entries) {
    final result = <PourCardEntry>[];
    double running = 0;
    for (final e in entries) {
      running += e.quantityM3 ?? 0;
      result.add(e.copyWith(cumulativeQtyM3: running));
    }
    return result;
  }

  void _onUpdateHeader(
      UpdatePourCardHeader event, Emitter<PourCardState> emit) {
    if (_currentCard == null) return;
    _currentCard = _currentCard!.copyWith(
      elementName: event.elementName ?? _currentCard!.elementName,
      locationText: event.locationText ?? _currentCard!.locationText,
      remarks: event.remarks ?? _currentCard!.remarks,
    );
    emit(PourCardLoaded(_currentCard!));
  }

  Future<void> _onSave(SavePourCard event, Emitter<PourCardState> emit) async {
    if (_currentCard == null) return;
    emit(PourCardSaving(_currentCard!));
    try {
      final data = await _api.savePourCard(
        _currentCard!.inspectionId,
        _currentCard!.toSaveJson(),
      );
      _currentCard = QualityPourCard.fromJson(data);
      emit(PourCardActionSuccess(
        message: 'Pour card draft saved',
        card: _currentCard!,
      ));
    } catch (e) {
      emit(PourCardError(_friendlyError(e), technicalDetail: e.toString()));
    }
  }

  Future<void> _onSubmit(
      SubmitPourCard event, Emitter<PourCardState> emit) async {
    if (_currentCard == null) return;
    emit(PourCardSaving(_currentCard!));
    try {
      final data = await _api.submitPourCard(_currentCard!.inspectionId);
      _currentCard = QualityPourCard.fromJson(data);
      emit(PourCardActionSuccess(
        message: 'Pour card submitted for approval',
        card: _currentCard!,
      ));
    } catch (e) {
      emit(PourCardError(_friendlyError(e), technicalDetail: e.toString()));
    }
  }

  Future<void> _onApprove(
      ApprovePourCard event, Emitter<PourCardState> emit) async {
    if (_currentCard == null) return;
    final inspectionId = _currentCard!.inspectionId;
    emit(PourCardSaving(_currentCard!));
    try {
      await _api.approvePourCard(inspectionId, remarks: event.remarks);
      // Re-fetch rather than trust the approve response's own shape — with
      // a multi-level workflow this call may have only advanced to the next
      // level (card still SUBMITTED) rather than fully approved it, and the
      // GET endpoint is the one guaranteed to return the fresh
      // approvalWorkflow (active level, levels[]) either way.
      final data = await _api.getPourCard(inspectionId);
      _currentCard = QualityPourCard.fromJson(data);
      final isFinal = _currentCard!.status == QualityCardStatus.approved;
      emit(PourCardActionSuccess(
        message: isFinal
            ? 'Pour card approved'
            : 'Level approved — next level is now active',
        card: _currentCard!,
      ));
    } catch (e) {
      emit(PourCardError(_friendlyError(e), technicalDetail: e.toString()));
    }
  }

  Future<void> _onReject(
      RejectPourCard event, Emitter<PourCardState> emit) async {
    if (_currentCard == null) return;
    final inspectionId = _currentCard!.inspectionId;
    emit(PourCardSaving(_currentCard!));
    try {
      await _api.rejectPourCard(inspectionId, remarks: event.reason);
      final data = await _api.getPourCard(inspectionId);
      _currentCard = QualityPourCard.fromJson(data);
      emit(PourCardActionSuccess(
        message: 'Pour card rejected',
        card: _currentCard!,
      ));
    } catch (e) {
      emit(PourCardError(_friendlyError(e), technicalDetail: e.toString()));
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
    if (e is NotFoundException) return 'Pour card not found.';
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
      return 'Pour card data could not be read by the mobile app. Please retry after updating the app.';
    }
    final msg = e.toString().toLowerCase();
    if (msg.contains('connection') || msg.contains('socket')) {
      return 'No connection. Check your network and try again.';
    }
    return 'An error occurred. Please try again.';
  }
}
