import 'dart:io';

import 'package:dio/dio.dart';
import 'package:equatable/equatable.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:setu_mobile/core/api/api_exceptions.dart';
import 'package:setu_mobile/core/api/setu_api_client.dart';
import 'package:setu_mobile/features/ehs/data/ehs_registers.dart';

class EhsRegisterState extends Equatable {
  final bool loading;
  final bool saving;
  final List<Map<String, dynamic>> items;
  final String? error;

  /// One-shot success text for a snackbar ("Inspection added").
  final String? message;

  const EhsRegisterState({
    this.loading = false,
    this.saving = false,
    this.items = const [],
    this.error,
    this.message,
  });

  EhsRegisterState copyWith({
    bool? loading,
    bool? saving,
    List<Map<String, dynamic>>? items,
    String? error,
    String? message,
  }) =>
      EhsRegisterState(
        loading: loading ?? this.loading,
        saving: saving ?? this.saving,
        items: items ?? this.items,
        error: error,
        message: message,
      );

  @override
  List<Object?> get props => [loading, saving, items, error, message];
}

/// Online list / add / edit / delete for one EHS register (manhours,
/// inspections, legal, …). Calls the same endpoints as the web app; the
/// server re-checks every permission.
class EhsRegisterCubit extends Cubit<EhsRegisterState> {
  final SetuApiClient _api;
  final int projectId;
  final EhsRegister register;

  EhsRegisterCubit({
    required SetuApiClient apiClient,
    required this.projectId,
    required this.register,
  })  : _api = apiClient,
        super(const EhsRegisterState(loading: true));

  Future<void> load() async {
    emit(state.copyWith(loading: true));
    try {
      final items = await _api.getEhsRegister(projectId, register.path);
      if (isClosed) return;
      emit(state.copyWith(loading: false, items: items));
    } catch (e) {
      if (isClosed) return;
      emit(state.copyWith(loading: false, error: describeEhsError(e, loading: true)));
    }
  }

  /// Creates (when [existing] is null) or updates a record from form
  /// [values]. Returns true on success so the form can close.
  Future<bool> save(Map<String, dynamic> values, {Map<String, dynamic>? existing}) async {
    final problem = register.validate(values);
    if (problem != null) {
      emit(state.copyWith(error: problem));
      return false;
    }
    emit(state.copyWith(saving: true));
    try {
      var body = register.payload(values);
      if (register.id == 'manhours') {
        final month = (values['month'] as String).trim();
        body = ehsComputeManhours(body, await _api.getEhsLaborStats(projectId, month));
      }
      final id = _id(existing);
      if (existing == null || register.editViaCreate || id == null) {
        await _api.createEhsRegisterItem(projectId, register.path, body);
      } else {
        await _api.updateEhsRegisterItem(register.path, id, body);
      }
      if (isClosed) return true;
      emit(state.copyWith(
          saving: false,
          message: '${register.singular} ${existing == null ? 'added' : 'updated'}'));
      await load();
      return true;
    } catch (e) {
      if (!isClosed) emit(state.copyWith(saving: false, error: describeEhsError(e)));
      return false;
    }
  }

  Future<void> delete(Map<String, dynamic> item) async {
    final id = _id(item);
    if (id == null) return;
    emit(state.copyWith(saving: true));
    try {
      await _api.deleteEhsRegisterItem(register.path, id);
      if (isClosed) return;
      emit(state.copyWith(saving: false, message: '${register.singular} deleted'));
      await load();
    } catch (e) {
      if (!isClosed) emit(state.copyWith(saving: false, error: describeEhsError(e)));
    }
  }

  /// Uploads a document for this register and returns the four document
  /// fields to put on the record. Throws [EhsDocumentError] with a
  /// user-facing message.
  Future<Map<String, dynamic>> uploadDocument({
    required String path,
    required String fileName,
  }) async {
    final type = register.documentType;
    if (type == null) throw const EhsDocumentError('This register has no documents.');
    final mime = ehsDocumentMime(fileName);
    if (mime == null) {
      throw const EhsDocumentError('Only PDF, JPG, PNG or WEBP files can be attached.');
    }
    final size = await File(path).length();
    if (size > ehsDocumentMaxBytes) {
      throw const EhsDocumentError('The file is larger than 10 MB.');
    }
    try {
      final r = await _api.uploadEhsDocument(
        projectId: projectId,
        recordType: type,
        filePath: path,
        fileName: fileName,
        mimeType: mime,
      );
      if ((r['documentUrl'] as String?)?.isNotEmpty != true) {
        throw const EhsDocumentError('Upload failed. Please retry.');
      }
      return {
        'documentUrl': r['documentUrl'],
        'documentOriginalName': r['documentOriginalName'] ?? fileName,
        'documentMimeType': r['documentMimeType'] ?? mime,
        'documentSize': r['documentSize'] ?? size,
      };
    } on EhsDocumentError {
      rethrow;
    } catch (e) {
      throw EhsDocumentError(describeEhsError(e));
    }
  }

  static int? _id(Map<String, dynamic>? r) {
    final v = r?['id'];
    return v is int ? v : int.tryParse('$v');
  }
}

class EhsDocumentError implements Exception {
  final String message;
  const EhsDocumentError(this.message);
  @override
  String toString() => message;
}

/// Short message for a failed EHS call (API errors arrive wrapped in a
/// DioException).
String describeEhsError(Object e, {bool loading = false}) {
  if (e is DioException && e.error is ApiException) e = e.error!;
  if (e is ApiException) {
    if (e.statusCode == 403) {
      return loading
          ? 'You do not have permission to view this register.'
          : 'You do not have permission for this action.';
    }
    if (e.statusCode == 401) return 'Session expired. Please log in again.';
    if (e is NetworkException) return 'No connection. This needs internet — please retry.';
    if (e.message.isNotEmpty) return e.message;
  }
  if (e is DioException) return 'No connection. This needs internet — please retry.';
  return loading ? 'Could not load data. Please retry.' : 'Could not save. Please retry.';
}
