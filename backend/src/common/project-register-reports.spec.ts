import { PDFDocument } from 'pdf-lib';
import { read } from 'xlsx';
import { ProjectRegisterReportsService, registerExcel, registerPdf, type RegisterSnapshot } from './project-register-reports.service';

const snapshot: RegisterSnapshot = {
  title: 'Manhours', project: 'Test Project', generatedAt: '2026-12-16T05:00:00Z',
  dateLabel: 'Reporting month', from: '2026-12-01', to: '2026-12-31', q: 'Contractor',
  columns: ['Description', 'Safe manhours'], rows: [['A long description '.repeat(1100), 123.5]],
  total: 1, page: 1,
};

describe('Project register reports', () => {
  it('generates a paginated PDF without dropping long records', async () => {
    const pdf = await PDFDocument.load(await registerPdf(snapshot));
    expect(pdf.getPageCount()).toBeGreaterThan(1);
  });

  it('writes Excel numbers, filter headers and timestamp metadata', () => {
    const workbook = read(registerExcel(snapshot));
    expect(workbook.Sheets.Register.B2).toMatchObject({ t: 'n', v: 123.5 });
    expect(workbook.Sheets.Register['!autofilter']?.ref).toBe('A1:B2');
    expect(workbook.Sheets['Report Details'].B3.v).toContain('16-12-2026, 10:30:00');
    expect(workbook.Sheets['Report Details'].B4.v).toContain('01-12-2026 to 31-12-2026');
  });

  it('projects calculated machinery status, not the stored status, in report search and rows', async () => {
    const query: any = {
      where: jest.fn().mockReturnThis(), setParameter: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(), select: jest.fn().mockReturnThis(),
      addSelect: jest.fn().mockReturnThis(), orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(), offset: jest.fn().mockReturnThis(), limit: jest.fn().mockReturnThis(),
      getCount: jest.fn().mockResolvedValue(1),
      getRawMany: jest.fn().mockResolvedValue([{ c0: 'Concrete bucket', c1: 'CB 04', c3: '2026-04-01', c4: '2026-10-01', c5: 'Expired', c6: 'Active' }]),
    };
    const service = new ProjectRegisterReportsService({ getRepository: () => ({
      findOneBy: jest.fn().mockResolvedValue({ name: 'Equinox 5' }),
      metadata: { findColumnWithPropertyName: () => ({ type: 'date' }) },
      createQueryBuilder: () => query,
    }) } as any);
    const report = await service.snapshot(7, 'ehs-machinery', { id: 1, roles: ['Admin'] }, { q: 'Expired' }, false);
    expect(query.addSelect).toHaveBeenCalledWith(expect.stringContaining("THEN 'Expired'"), 'c5');
    expect(query.andWhere).toHaveBeenCalledWith(expect.stringContaining("THEN 'Expired'"), { term: '%Expired%' });
    expect(report.rows[0].slice(3, 7)).toEqual(['01-04-2026', '01-10-2026', 'Expired', 'Active']);
  });

  it('rejects permissions from another project, including vendor accounts', async () => {
    const service = new ProjectRegisterReportsService({} as any);
    await expect(service.snapshot(9, 'quality-rfis', {
      id: 4, isTempUser: true, projectPermissions: { 8: ['QUALITY.INSPECTION.READ'] },
    }, {}, false)).rejects.toMatchObject({ status: 403 });
    await expect(service.snapshot(9, '__proto__', { id: 4 }, {}, false)).rejects.toMatchObject({ status: 404 });
    await expect(service.snapshot(9, 'quality-observations', {
      id: 4, isTempUser: true, projectPermissions: { 9: ['QUALITY.SITE_OBS.READ'] },
    }, {}, true)).rejects.toMatchObject({ status: 403 });
  });
});
