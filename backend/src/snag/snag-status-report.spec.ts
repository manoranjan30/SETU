import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import { SnagService } from './snag.service';
import { SnagItemStatus } from './entities/snag-item.entity';
import { SnagPhotoType } from './entities/snag-photo.entity';

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEUlEQVR4AWP8DwQMQMDEAAUAPfgEADYYS7QAAAAASUVORK5CYII=',
  'base64',
);

describe('F-QA-09 snag status report', () => {
  it('embeds all photo batches and lays out large entries across pages', async () => {
    const root = mkdtempSync(join(tmpdir(), 'setu-snag-pdf-'));
    const previousRoot = process.env.UPLOAD_DIR;
    process.env.UPLOAD_DIR = root;
    try {
      const photos = [
        ...Array.from({ length: 7 }, () => SnagPhotoType.BEFORE),
        SnagPhotoType.AFTER,
        SnagPhotoType.CLOSURE,
      ].map((type, index) => {
        writeFileSync(join(root, `image ${index}.png`), png);
        return { type, fileUrl: `https://media.example.invalid/uploads/image%20${index}.png?cache=1` };
      });
      const item = {
        id: 1, verifierLevelOrder: 2, roomLabel: 'Bedroom', trade: 'Painting',
        status: SnagItemStatus.CLOSED, defectTitle: 'Paint finish',
        defectDescription: 'Long note about the paint finish. '.repeat(180), photos,
        raisedBy: { displayName: 'Raising Checker' },
        raisedAt: new Date('2026-12-14T04:30:00Z'),
        rectifiedBy: { displayName: 'Rectifier' },
        rectifiedAt: new Date('2026-12-14T05:30:00Z'),
        closedBy: { displayName: 'Closing Checker' },
        closedAt: new Date('2026-12-14T06:30:00Z'),
        rectificationHistory: [{
          rectifiedByName: 'Previous Rectifier', rectifiedAt: '2026-12-14T04:45:00Z',
          rejectedByName: 'Review Checker', rejectedAt: '2026-12-14T05:00:00Z',
          remarks: 'Recheck the paint finish',
        }],
      };
      const signer = { displayName: 'First level checker', designation: 'Contractor QC' };
      const round = {
        roundNumber: 1,
        items: [item, { ...item, id: 2, verifierLevelOrder: 1, photos: [], defectDescription: '' }],
        levelClosures: [{ levelOrder: 1, closedBy: signer, closedAt: new Date('2026-12-14T07:00:00Z') }],
      };
      const service = Object.assign(Object.create(SnagService.prototype), {
        snagListRepo: { findOne: jest.fn().mockResolvedValue({ rounds: [round] }) },
        projectProfileRepo: { findOne: jest.fn().mockResolvedValue(null) },
        qualityUnitRepo: { findOne: jest.fn().mockResolvedValue(null) },
      });
      const labels: string[] = [];
      const render = service.writeSnagActionAuditTable.bind(service);
      service.writeSnagActionAuditTable = (doc, ...args) => {
        const text = doc.text;
        doc.text = function (value, ...opts) { labels.push(value); return text.call(this, value, ...opts); };
        try { return render(doc, ...args); }
        finally { doc.text = text; }
      };
      const pdf = await PDFDocument.load(await service.generateStatusReportPdf(1, 1, 1));
      expect(pdf.getPageCount()).toBeGreaterThanOrEqual(3);
      expect(labels).toEqual(expect.arrayContaining([
        'Raised by / at', 'Rectified by / at', 'Closed by / at',
        'Raising Checker', 'Rectifier', 'Closing Checker',
        '2026-12-14 04:30:00 UTC', '2026-12-14 05:30:00 UTC', '2026-12-14 06:30:00 UTC',
        'Previous attempt: Previous Rectifier', 'Rejected by: Review Checker',
      ]));
      const images = pdf.context.enumerateIndirectObjects().filter(([, object]) =>
        object instanceof PDFRawStream && object.dict.get(PDFName.of('Subtype')) === PDFName.of('Image') &&
        !object.dict.get(PDFName.of('ColorSpace'))?.toString().includes('DeviceGray'),
      );
      expect(images).toHaveLength(photos.length);
    } finally {
      if (previousRoot === undefined) delete process.env.UPLOAD_DIR;
      else process.env.UPLOAD_DIR = previousRoot;
      rmSync(root, { recursive: true });
    }
  });
});
