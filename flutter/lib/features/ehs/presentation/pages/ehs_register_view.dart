import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:setu_mobile/core/api/setu_api_client.dart';
import 'package:setu_mobile/features/ehs/data/ehs_registers.dart';
import 'package:setu_mobile/features/ehs/presentation/bloc/ehs_register_cubit.dart';
import 'package:setu_mobile/injection_container.dart';
import 'package:setu_mobile/shared/utils/date_picker_util.dart';

/// One EHS register (tab body): list, pull-to-refresh, and — depending on
/// [access] — Add (FAB), Edit (tap a card) and Delete (card menu).
class EhsRegisterView extends StatelessWidget {
  final int projectId;
  final EhsRegister register;
  final EhsAccess access;

  const EhsRegisterView({
    super.key,
    required this.projectId,
    required this.register,
    required this.access,
  });

  @override
  Widget build(BuildContext context) {
    return BlocProvider(
      create: (_) => EhsRegisterCubit(
        apiClient: sl<SetuApiClient>(),
        projectId: projectId,
        register: register,
      )..load(),
      child: _RegisterBody(register: register, access: access),
    );
  }
}

class _RegisterBody extends StatefulWidget {
  final EhsRegister register;
  final EhsAccess access;
  const _RegisterBody({required this.register, required this.access});

  @override
  State<_RegisterBody> createState() => _RegisterBodyState();
}

class _RegisterBodyState extends State<_RegisterBody>
    with AutomaticKeepAliveClientMixin {
  @override
  bool get wantKeepAlive => true;

  EhsRegister get r => widget.register;

  @override
  Widget build(BuildContext context) {
    super.build(context);
    return BlocConsumer<EhsRegisterCubit, EhsRegisterState>(
      listenWhen: (_, s) => s.message != null || (s.error != null && s.items.isNotEmpty),
      listener: (context, s) {
        final ok = s.message != null;
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(
          content: Text(s.message ?? s.error!),
          backgroundColor: ok ? Colors.green.shade700 : Colors.red.shade700,
        ));
      },
      builder: (context, s) {
        final cubit = context.read<EhsRegisterCubit>();
        Widget body;
        if (s.loading && s.items.isEmpty) {
          body = const Center(child: CircularProgressIndicator());
        } else if (s.items.isEmpty) {
          body = _Empty(
            text: s.error ?? 'No ${r.title.toLowerCase()} records yet',
            isError: s.error != null,
            onRetry: cubit.load,
          );
        } else {
          body = ListView.builder(
            padding: const EdgeInsets.fromLTRB(12, 12, 12, 88),
            itemCount: s.items.length,
            itemBuilder: (context, i) => _RecordCard(
              register: r,
              record: s.items[i],
              onEdit: widget.access.canUpdate ? () => _openForm(context, s.items[i]) : null,
              onDelete: widget.access.canDelete ? () => _confirmDelete(context, s.items[i]) : null,
            ),
          );
        }
        return Scaffold(
          backgroundColor: Colors.transparent,
          body: Stack(children: [
            RefreshIndicator(onRefresh: cubit.load, child: body),
            if (s.saving || (s.loading && s.items.isNotEmpty))
              const Positioned(top: 0, left: 0, right: 0, child: LinearProgressIndicator()),
          ]),
          floatingActionButton: widget.access.canCreate
              ? FloatingActionButton.extended(
                  heroTag: 'ehs_add_${r.id}',
                  onPressed: s.saving ? null : () => _openForm(context, null),
                  icon: const Icon(Icons.add),
                  label: Text('Add ${r.singular}'),
                )
              : null,
        );
      },
    );
  }

  Future<void> _openForm(BuildContext context, Map<String, dynamic>? record) async {
    final cubit = context.read<EhsRegisterCubit>();
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      shape: const RoundedRectangleBorder(
          borderRadius: BorderRadius.vertical(top: Radius.circular(16))),
      builder: (_) => BlocProvider.value(
        value: cubit,
        child: EhsRecordForm(register: r, record: record),
      ),
    );
  }

  Future<void> _confirmDelete(BuildContext context, Map<String, dynamic> record) async {
    final cubit = context.read<EhsRegisterCubit>();
    final yes = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text('Delete ${r.singular.toLowerCase()}?'),
        content: Text('"${r.titleOf(record)}" will be removed. This cannot be undone.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: Colors.red.shade700),
            onPressed: () => Navigator.pop(ctx, true),
            child: const Text('Delete'),
          ),
        ],
      ),
    );
    if (yes == true) await cubit.delete(record);
  }
}

class _RecordCard extends StatelessWidget {
  final EhsRegister register;
  final Map<String, dynamic> record;
  final VoidCallback? onEdit;
  final VoidCallback? onDelete;

  const _RecordCard({
    required this.register,
    required this.record,
    this.onEdit,
    this.onDelete,
  });

  @override
  Widget build(BuildContext context) {
    final status = register.statusOf(record);
    final sc = ehsStatusColor(status);
    final alert = status == 'Expired' || status == 'Expiring Soon' || status == 'Overdue';
    return Card(
      elevation: 0,
      margin: const EdgeInsets.only(bottom: 8),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(10),
        side: BorderSide(color: alert ? sc.withValues(alpha: 0.5) : Colors.grey.shade200),
      ),
      child: InkWell(
        borderRadius: BorderRadius.circular(10),
        onTap: onEdit,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(12, 10, 4, 10),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(
                padding: const EdgeInsets.all(8),
                decoration: BoxDecoration(
                  color: register.color.withValues(alpha: 0.10),
                  borderRadius: BorderRadius.circular(8),
                ),
                child: Icon(register.icon, size: 18, color: register.color),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(register.titleOf(record),
                        style: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600)),
                    const SizedBox(height: 3),
                    Text(register.subtitleOf(record),
                        style: TextStyle(fontSize: 11.5, color: Colors.grey.shade700)),
                    if (status != null && status.isNotEmpty) ...[
                      const SizedBox(height: 6),
                      Container(
                        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                        decoration: BoxDecoration(
                          color: sc.withValues(alpha: 0.12),
                          borderRadius: BorderRadius.circular(4),
                        ),
                        child: Text(status,
                            style: TextStyle(fontSize: 10.5, fontWeight: FontWeight.w700, color: sc)),
                      ),
                    ],
                  ],
                ),
              ),
              if (onEdit != null || onDelete != null)
                PopupMenuButton<String>(
                  tooltip: 'Actions',
                  icon: const Icon(Icons.more_vert, size: 20),
                  onSelected: (v) => v == 'edit' ? onEdit?.call() : onDelete?.call(),
                  itemBuilder: (_) => [
                    if (onEdit != null)
                      const PopupMenuItem(
                          value: 'edit',
                          child: ListTile(
                              dense: true, leading: Icon(Icons.edit_outlined), title: Text('Edit'))),
                    if (onDelete != null)
                      PopupMenuItem(
                          value: 'delete',
                          child: ListTile(
                              dense: true,
                              leading: Icon(Icons.delete_outline, color: Colors.red.shade700),
                              title: Text('Delete', style: TextStyle(color: Colors.red.shade700)))),
                  ],
                ),
            ],
          ),
        ),
      ),
    );
  }
}

class _Empty extends StatelessWidget {
  final String text;
  final bool isError;
  final Future<void> Function() onRetry;
  const _Empty({required this.text, required this.isError, required this.onRetry});

  @override
  Widget build(BuildContext context) {
    return ListView(
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.all(32),
      children: [
        const SizedBox(height: 60),
        Icon(isError ? Icons.cloud_off_outlined : Icons.inbox_outlined,
            size: 48, color: Colors.grey.shade400),
        const SizedBox(height: 12),
        Text(text, textAlign: TextAlign.center, style: TextStyle(color: Colors.grey.shade700)),
        const SizedBox(height: 12),
        Center(
          child: TextButton.icon(
              onPressed: onRetry, icon: const Icon(Icons.refresh, size: 16), label: const Text('Refresh')),
        ),
      ],
    );
  }
}

/// Add / edit form built from the register's field list.
class EhsRecordForm extends StatefulWidget {
  final EhsRegister register;
  final Map<String, dynamic>? record;
  const EhsRecordForm({super.key, required this.register, this.record});

  @override
  State<EhsRecordForm> createState() => _EhsRecordFormState();
}

class _EhsRecordFormState extends State<EhsRecordForm> {
  late final Map<String, dynamic> _values;
  final _ctrls = <String, TextEditingController>{};
  String? _error;

  bool get _editing => widget.record != null;

  @override
  void initState() {
    super.initState();
    _values = widget.register.formValues(widget.record);
    for (final f in widget.register.fields) {
      if (f.type != EhsFieldType.toggle && f.type != EhsFieldType.choice) {
        _ctrls[f.key] = TextEditingController(text: '${_values[f.key] ?? ''}')
          ..addListener(() => _values[f.key] = _ctrls[f.key]!.text);
      }
    }
  }

  @override
  void dispose() {
    for (final c in _ctrls.values) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _submit() async {
    final cubit = context.read<EhsRegisterCubit>();
    final problem = widget.register.validate(_values);
    if (problem != null) {
      setState(() => _error = problem);
      return;
    }
    setState(() => _error = null);
    final ok = await cubit.save(Map.of(_values), existing: widget.record);
    if (!mounted) return;
    if (ok) {
      Navigator.pop(context);
    } else {
      setState(() => _error = cubit.state.error ?? 'Could not save. Please retry.');
    }
  }

  @override
  Widget build(BuildContext context) {
    final r = widget.register;
    final saving = context.select((EhsRegisterCubit c) => c.state.saving);
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.of(context).viewInsets.bottom),
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(16, 20, 16, 20),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text('${_editing ? 'Edit' : 'Add'} ${r.singular}',
                style: const TextStyle(fontSize: 16, fontWeight: FontWeight.bold)),
            if (r.id == 'manhours') ...[
              const SizedBox(height: 6),
              Text(
                'Worker man-days and working days are taken from the labour register for the month; '
                'total and safe manhours are calculated as on the web.',
                style: TextStyle(fontSize: 11.5, color: Colors.grey.shade700),
              ),
            ],
            const SizedBox(height: 14),
            for (final f in r.fields) ...[
              _field(f),
              const SizedBox(height: 10),
            ],
            if (_error != null) ...[
              Text(_error!, style: TextStyle(color: Colors.red.shade700, fontSize: 12.5)),
              const SizedBox(height: 8),
            ],
            Row(
              mainAxisAlignment: MainAxisAlignment.end,
              children: [
                TextButton(
                    onPressed: saving ? null : () => Navigator.pop(context),
                    child: const Text('Cancel')),
                const SizedBox(width: 8),
                FilledButton.icon(
                  onPressed: saving ? null : _submit,
                  icon: saving
                      ? const SizedBox(
                          width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2))
                      : Icon(_editing ? Icons.save_outlined : Icons.add),
                  label: Text(_editing ? 'Save' : 'Add'),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Widget _field(EhsField f) {
    final label = f.required ? '${f.label} *' : f.label;
    final locked = _editing && f.lockOnEdit;
    switch (f.type) {
      case EhsFieldType.toggle:
        return SwitchListTile(
          contentPadding: EdgeInsets.zero,
          title: Text(f.label),
          value: _values[f.key] == true,
          onChanged: (v) => setState(() => _values[f.key] = v),
        );
      case EhsFieldType.choice:
        final current = '${_values[f.key] ?? ''}';
        // Keep a value saved from the web that isn't in our list.
        final options = [...f.options, if (current.isNotEmpty && !f.options.contains(current)) current];
        return DropdownButtonFormField<String>(
          initialValue: current.isEmpty ? null : current,
          decoration: InputDecoration(labelText: label, border: const OutlineInputBorder(), isDense: true),
          items: options
              .map((o) => DropdownMenuItem(value: o, child: Text(o.replaceAll('_', ' '))))
              .toList(),
          onChanged: (v) => setState(() => _values[f.key] = v),
        );
      case EhsFieldType.date:
        final na = f.notApplicableKey != null && _values[f.notApplicableKey!] == true;
        return Row(
          children: [
            Expanded(
              child: TextField(
                controller: _ctrls[f.key],
                readOnly: true,
                enabled: !na,
                onTap: () => pickDateInto(context, _ctrls[f.key]!),
                decoration: InputDecoration(
                  labelText: label,
                  border: const OutlineInputBorder(),
                  isDense: true,
                  suffixIcon: const Icon(Icons.calendar_today_outlined, size: 18),
                ),
              ),
            ),
            if (f.notApplicableKey != null) ...[
              const SizedBox(width: 4),
              Column(mainAxisSize: MainAxisSize.min, children: [
                Checkbox(
                  value: na,
                  onChanged: (v) => setState(() => _values[f.notApplicableKey!] = v == true),
                ),
                const Text('N/A', style: TextStyle(fontSize: 11)),
              ]),
            ],
          ],
        );
      case EhsFieldType.month:
        return TextField(
          controller: _ctrls[f.key],
          readOnly: true,
          enabled: !locked,
          onTap: () => _pickMonth(f.key),
          decoration: InputDecoration(
            labelText: label,
            helperText: locked ? 'Month can’t be changed — add a new month instead' : null,
            border: const OutlineInputBorder(),
            isDense: true,
            suffixIcon: const Icon(Icons.calendar_month_outlined, size: 18),
          ),
        );
      default:
        final numeric = f.type == EhsFieldType.integer || f.type == EhsFieldType.decimal;
        return TextField(
          controller: _ctrls[f.key],
          enabled: !locked,
          maxLines: f.type == EhsFieldType.multiline ? 3 : 1,
          keyboardType: numeric
              ? TextInputType.numberWithOptions(decimal: f.type == EhsFieldType.decimal)
              : TextInputType.text,
          decoration: InputDecoration(
            labelText: label,
            hintText: f.hint,
            border: const OutlineInputBorder(),
            isDense: true,
          ),
        );
    }
  }

  Future<void> _pickMonth(String key) async {
    final current = DateTime.tryParse('${_ctrls[key]!.text}-01') ?? DateTime.now();
    final picked = await showDatePicker(
      context: context,
      initialDate: current,
      firstDate: DateTime(2015),
      lastDate: DateTime(DateTime.now().year + 2, 12, 31),
      helpText: 'Pick any day in the month',
    );
    if (picked != null) {
      _ctrls[key]!.text =
          '${picked.year.toString().padLeft(4, '0')}-${picked.month.toString().padLeft(2, '0')}';
    }
  }
}
