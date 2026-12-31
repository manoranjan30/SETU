import 'package:flutter_test/flutter_test.dart';
import 'package:setu_mobile/features/quality/data/material_receipt_parser.dart';

const cementInvoice = '''
SRI LAKSHMI BUILDING MATERIALS PVT LTD
No 12, Hosur Road, Bengaluru GSTIN 29ABCDE1234F1Z5
TAX INVOICE
Invoice No: SLB/26-27/0456   Date: 28/12/2026
Description of Goods: ULTRATECH OPC 53 GRADE CEMENT
Batch No: 2612A47
Week No: 51/2026
Qty: 400 Bags
Rate 410.00 Amount 164000.00
''';

const steelInvoice = '''
KUMAR STEELS
Delivery Challan No. DC-8812
Item: TMT BAR 12MM Fe 550D
Heat No: H2245891
Mfg Date: 02-12-2026
Net Weight: 12.480 MT
''';

void main() {
  const itps = [
    ItpMaterial(id: 7, materialName: 'OPC 53 Grade Cement', defaultUom: 'Bags', alternateUoms: ['MT']),
    ItpMaterial(id: 9, materialName: 'TMT Bar', materialCode: 'TMT', defaultUom: 'MT'),
  ];

  test('cement invoice: number, batch, week, qty, ITP material, brand', () {
    final r = parseMaterialReceipt(cementInvoice, itps: itps);
    expect(r[ReceiptKeys.challanNumber].value, 'SLB/26-27/0456');
    expect(r[ReceiptKeys.challanNumber].confidence, ReceiptFieldConfidence.high);
    expect(r[ReceiptKeys.batchNumber].value, '2612A47');
    expect(r[ReceiptKeys.packingWeekNo].value, '51/2026');
    expect(r[ReceiptKeys.quantity].value, '400');
    expect(r[ReceiptKeys.uom].value, 'Bags');
    expect(r.itp?.id, 7);
    expect(r[ReceiptKeys.materialName].value, 'OPC 53 Grade Cement');
    expect(r[ReceiptKeys.grade].value, 'OPC 53');
    expect(r[ReceiptKeys.brand].value, 'UltraTech');
    // Seller name from the top line, flagged for checking.
    expect(r[ReceiptKeys.supplier].value, 'SRI LAKSHMI BUILDING MATERIALS PVT LTD');
    expect(r[ReceiptKeys.supplier].confidence, ReceiptFieldConfidence.low);
  });

  test('steel challan: heat no, mfg date, Fe grade, MT', () {
    final r = parseMaterialReceipt(steelInvoice, itps: itps);
    expect(r[ReceiptKeys.challanNumber].value, 'DC-8812');
    expect(r[ReceiptKeys.batchNumber].value, 'H2245891');
    expect(r[ReceiptKeys.manufactureDate].value, '2026-12-02');
    expect(r[ReceiptKeys.grade].value, 'Fe550D');
    expect(r[ReceiptKeys.quantity].value, '12.480');
    expect(r[ReceiptKeys.uom].value, 'MT');
    expect(r.itp?.id, 9);
  });

  test('earlier project values fix OCR typos and raise confidence', () {
    const ocr = '''
SRI LAKSHMl BUILDlNG MATERIALS PVT LTD
Batch No: 77
''';
    final r = parseMaterialReceipt(ocr,
        history: const ReceiptHistory(suppliers: ['Sri Lakshmi Building Materials Pvt Ltd']));
    expect(r[ReceiptKeys.supplier].value, 'Sri Lakshmi Building Materials Pvt Ltd');
    expect(r[ReceiptKeys.supplier].confidence, isNot(ReceiptFieldConfidence.none));
  });

  test('nothing readable leaves fields empty', () {
    final r = parseMaterialReceipt('~~ blurred ~~');
    expect(r.fields.values.where((f) => f.found), isEmpty);
  });

  test('dates and similarity helpers', () {
    expect(normalizeDate('5 Jan 27'), '2027-01-05');
    expect(normalizeDate('31/13/2026'), isNull);
    expect(similarity('ULTRATECH CEMENI', 'UltraTech Cement'), greaterThan(0.8));
  });
}
