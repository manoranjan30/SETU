import 'package:equatable/equatable.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:setu_mobile/core/api/setu_api_client.dart';
import 'package:setu_mobile/features/ehs/data/models/ehs_dashboard_models.dart';
import 'package:setu_mobile/features/ehs/presentation/bloc/ehs_register_cubit.dart';

// EHS Hub "Overview" tab — the KPI summary (`GET /ehs/:projectId/summary`).
// The registers (manhours, training, legal, …) each load, add, edit and
// delete through their own EhsRegisterCubit.

abstract class EhsDashboardEvent extends Equatable {
  const EhsDashboardEvent();
  @override
  List<Object?> get props => [];
}

class LoadEhsDashboard extends EhsDashboardEvent {
  final int projectId;
  const LoadEhsDashboard(this.projectId);
  @override
  List<Object?> get props => [projectId];
}

abstract class EhsDashboardState extends Equatable {
  const EhsDashboardState();
  @override
  List<Object?> get props => [];
}

class EhsDashboardInitial extends EhsDashboardState {
  const EhsDashboardInitial();
}

class EhsDashboardLoading extends EhsDashboardState {
  const EhsDashboardLoading();
}

class EhsDashboardLoaded extends EhsDashboardState {
  final int projectId;
  final EhsSummary? summary;
  const EhsDashboardLoaded({required this.projectId, this.summary});
  @override
  List<Object?> get props => [projectId, summary];
}

class EhsDashboardError extends EhsDashboardState {
  final String message;
  const EhsDashboardError(this.message);
  @override
  List<Object?> get props => [message];
}

class EhsDashboardBloc extends Bloc<EhsDashboardEvent, EhsDashboardState> {
  final SetuApiClient _api;

  EhsDashboardBloc({required SetuApiClient apiClient})
      : _api = apiClient,
        super(const EhsDashboardInitial()) {
    on<LoadEhsDashboard>(_onLoad);
  }

  Future<void> _onLoad(LoadEhsDashboard event, Emitter<EhsDashboardState> emit) async {
    emit(const EhsDashboardLoading());
    try {
      final data = await _api.getEhsSummary(event.projectId);
      emit(EhsDashboardLoaded(
        projectId: event.projectId,
        summary: data.isNotEmpty ? EhsSummary.fromJson(data) : null,
      ));
    } catch (e) {
      emit(EhsDashboardError(describeEhsError(e, loading: true)));
    }
  }
}
