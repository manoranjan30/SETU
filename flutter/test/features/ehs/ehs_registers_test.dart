import 'package:flutter_test/flutter_test.dart';
import 'package:mockito/mockito.dart';
import 'package:setu_mobile/features/ehs/data/ehs_registers.dart';
import 'package:setu_mobile/features/ehs/presentation/bloc/ehs_register_cubit.dart';

import '../../helpers/mocks.mocks.dart';

EhsRegister reg(String id) => ehsRegisters.firstWhere((r) => r.id == id);

void main() {
  group('permissions', () {
    test('manhours: separate read/create/update/delete codes', () {
      final a = reg('manhours').access(
          (c) => c == 'EHS.MANHOUR.READ' || c == 'EHS.MANHOUR.UPDATE');
      expect([a.canRead, a.canCreate, a.canUpdate, a.canDelete], [true, false, true, false]);
    });

    test('legal: READ views only, MANAGE edits', () {
      final viewer = reg('legal').access((c) => c == 'EHS.LEGAL.READ');
      expect([viewer.canRead, viewer.canCreate, viewer.canUpdate], [true, false, false]);
      final manager = reg('legal').access((c) => c == 'EHS.LEGAL.MANAGE');
      expect([manager.canRead, manager.canCreate, manager.canUpdate, manager.canDelete],
          [true, true, true, true]);
    });

    test('vehicles hidden without VEHICLE.MANAGE (dashboard read is not enough)', () {
      expect(reg('vehicles').access((c) => c == 'EHS.DASHBOARD.READ').canRead, isFalse);
    });

    test('performance cannot be deleted (no backend route)', () {
      expect(reg('performance').access((_) => true).canDelete, isFalse);
    });
  });

  group('form ↔ payload', () {
    test('edit keeps N/A flags and sends null dates; only entity columns', () {
      final r = reg('legal');
      final record = {
        'id': 7,
        'requirement': 'Labour License',
        'responsibility': 'Contractor',
        'certifiedDate': '2026-01-10',
        'certifiedDateNotApplicable': false,
        'expiryDate': null,
        'expiryDateNotApplicable': true,
        'complianceStatus': 'Not Applicable',
        'documentUrl': '/uploads/ehs/legal/1/a.pdf',
        'createdAt': '2026-01-10T00:00:00Z',
      };
      final p = r.payload(r.formValues(record));
      expect(p['expiryDateNotApplicable'], isTrue);
      expect(p['expiryDate'], isNull);
      expect(p['certifiedDate'], '2026-01-10');
      expect(p['certifiedDateNotApplicable'], isFalse);
      // Server-managed fields and the uploaded document are left untouched.
      expect(p.keys, isNot(contains('id')));
      expect(p.keys, isNot(contains('complianceStatus')));
      expect(p.keys, isNot(contains('documentUrl')));
      expect(p.keys, isNot(contains('createdAt')));
    });

    test('month is edited as YYYY-MM and sent as YYYY-MM-01', () {
      final r = reg('inspections');
      final v = r.formValues({'inspectionName': 'Scaffold', 'month': '2026-11-01', 'dueDate': '2026-11-20'});
      expect(v['month'], '2026-11');
      expect(r.payload(v)['month'], '2026-11-01');
    });

    test('required fields validated; N/A satisfies a required date', () {
      final r = reg('vehicles');
      final v = r.formValues()
        ..['vehicleNumber'] = 'KA01AB1234'
        ..['vehicleType'] = 'Tipper';
      expect(r.validate(v), contains('Fitness'));
      v
        ..['fitnessCertDateNotApplicable'] = true
        ..['insuranceDate'] = '2027-01-01'
        ..['pollutionDate'] = '2027-01-01';
      expect(r.validate(v), isNull);
    });
  });

  group('documents', () {
    test('only legal, machinery, vehicles, competency take documents', () {
      expect(
          {for (final r in ehsRegisters) if (r.documentType != null) r.id: r.documentType},
          {'legal': 'legal', 'machinery': 'machinery', 'vehicles': 'vehicle', 'competencies': 'competency'});
    });

    test('untouched document is not sent (stored file kept)', () {
      final r = reg('machinery');
      final v = r.formValues({'equipmentName': 'Crane', 'documentUrl': '/uploads/ehs/machinery/1/a.pdf'});
      expect(v['documentUrl'], '/uploads/ehs/machinery/1/a.pdf');
      expect(r.payload(v).containsKey('documentUrl'), isFalse);
    });

    test('new / replaced document is sent with all four fields', () {
      final r = reg('vehicles');
      final v = r.formValues()
        ..addAll({
          'documentUrl': '/uploads/ehs/vehicle/1/rc.pdf',
          'documentOriginalName': 'rc.pdf',
          'documentMimeType': 'application/pdf',
          'documentSize': 1234,
          ehsDocChangedKey: true,
        });
      final p = r.payload(v);
      expect(p['documentUrl'], '/uploads/ehs/vehicle/1/rc.pdf');
      expect(p['documentOriginalName'], 'rc.pdf');
      expect(p['documentMimeType'], 'application/pdf');
      expect(p['documentSize'], 1234);
      expect(p.keys, isNot(contains(ehsDocChangedKey)));
    });

    test('removed document is sent as nulls', () {
      final r = reg('legal');
      final v = r.formValues({'documentUrl': '/uploads/x.pdf', 'documentOriginalName': 'x.pdf'});
      for (final k in ehsDocumentKeys) {
        v[k] = null;
      }
      v[ehsDocChangedKey] = true;
      final p = r.payload(v);
      expect(p.containsKey('documentUrl'), isTrue);
      expect(p['documentUrl'], isNull);
    });

    test('allowed file types match the backend', () {
      expect(ehsDocumentMime('Cert.PDF'), 'application/pdf');
      expect(ehsDocumentMime('a.jpeg'), 'image/jpeg');
      expect(ehsDocumentMime('a.webp'), 'image/webp');
      expect(ehsDocumentMime('a.docx'), isNull);
      expect(ehsDocumentMime('a.heic'), isNull);
    });
  });

  test('manhours calculated like the web app', () {
    final body = ehsComputeManhours(
      {'month': '2026-11-01', 'staffMale': 4, 'staffFemale': 1, 'avgWorkHours': 8.0, 'ltiDeductions': 10.0, 'remarks': null},
      {'totalWorkerManDays': 500, 'workingDays': 25},
    );
    // (5 staff × 25 days + 500 worker man-days) × 8 h = 5000
    expect(body['totalManpower'], 625);
    expect(body['totalManhours'], 5000);
    expect(body['safeManhours'], 4990);
    expect(body['workingDays'], 25);
    expect(body['remarks'], 'Auto-calculated');
  });

  test('expiry status uses the earliest applicable date and 30-day window', () {
    final today = DateTime(2026, 12, 27);
    expect(ehsExpiryStatus(['2026-12-01'], today: today), 'Expired');
    expect(ehsExpiryStatus(['2027-01-20', '2028-01-01'], today: today), 'Expiring Soon');
    expect(ehsExpiryStatus(['2027-06-01'], today: today), 'Valid');
    expect(ehsExpiryStatus([], today: today), 'Not Applicable');
    expect(ehsExpiryStatus(['2020-01-01'], active: false, today: today), 'Inactive');
  });

  group('EhsRegisterCubit', () {
    late MockSetuApiClient api;
    setUp(() {
      api = MockSetuApiClient();
      when(api.getEhsRegister(any, any)).thenAnswer((_) async => []);
    });

    test('new record → POST; existing → PUT by id', () async {
      final c = EhsRegisterCubit(apiClient: api, projectId: 5, register: reg('inspections'));
      final values = reg('inspections').formValues()
        ..['inspectionName'] = 'Scaffold'
        ..['dueDate'] = '2026-12-30';
      expect(await c.save(values), isTrue);
      verify(api.createEhsRegisterItem(5, 'inspections', any)).called(1);

      expect(await c.save(values, existing: {'id': 9}), isTrue);
      verify(api.updateEhsRegisterItem('inspections', 9, any)).called(1);
      await c.close();
    });

    test('performance edit is a POST upsert (backend has no PUT)', () async {
      final r = reg('performance');
      final c = EhsRegisterCubit(apiClient: api, projectId: 5, register: r);
      final values = r.formValues({'id': 3, 'month': '2026-10-01', 'ehsRating': 8, 'housekeepingRating': 7});
      expect(await c.save(values, existing: {'id': 3}), isTrue);
      verify(api.createEhsRegisterItem(5, 'performance', any)).called(1);
      verifyNever(api.updateEhsRegisterItem(any, any, any));
      await c.close();
    });

    test('invalid form is not sent', () async {
      final c = EhsRegisterCubit(apiClient: api, projectId: 5, register: reg('inspections'));
      expect(await c.save(reg('inspections').formValues()), isFalse);
      verifyNever(api.createEhsRegisterItem(any, any, any));
      expect(c.state.error, contains('Inspection Name'));
      await c.close();
    });
  });
}
