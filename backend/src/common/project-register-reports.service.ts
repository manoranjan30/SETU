import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import PDFDocument from 'pdfkit';
import { utils, write } from 'xlsx';
import { EpsNode, EpsNodeType } from '../eps/eps.entity';
import { expandPermissions } from '../auth/permission-config';
import { User } from '../users/user.entity';
import { AssignmentStatus, ProjectScopeType, UserProjectAssignment } from '../projects/entities/user-project-assignment.entity';
import { registerReports } from './project-register-reports.catalog';
import { ehsExpiryStatusSql, ehsReportingDay } from '../ehs/ehs-expiry-status';

type Cell = string | number | null;
type Filters = { from?: string; to?: string; q?: string; page?: string };
type Viewer = { id: number; roles?: string[]; isTempUser?: boolean; projectPermissions?: Record<number, string[]> };
export type RegisterSnapshot = {
  title: string; project: string; generatedAt: string; dateLabel: string;
  from: string; to: string; q: string; columns: string[]; rows: Cell[][]; total: number; page: number;
};
const pageSize = 25;
const maxExport = 10000;
const india = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});
const dateLabel = (iso: string) => iso.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$3-$2-$1');
const dateTimeLabel = (date: Date) => india.format(date).replace(/\//g, '-');

function parseDate(date?: string) {
  if (!date) return '';
  const parsed = new Date(date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new BadRequestException('Dates must be valid calendar dates in YYYY-MM-DD format');
  }
  return date;
}

function timestampBoundary(date: string, next: boolean) {
  return new Date(new Date(`${date}T00:00:00+05:30`).getTime() + (next ? 86400000 : 0));
}

function cellValue(value: unknown, kind?: string): Cell {
  if (value == null || value === '') return null;
  if (value instanceof Date) return dateTimeLabel(value);
  if (kind === 'date' && typeof value === 'string') return dateLabel(value);
  if (kind === 'number') {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return String(value);
}

function metadata(report: RegisterSnapshot) {
  return [
    ['Project', report.project], ['Report', report.title],
    ['Generated (IST)', dateTimeLabel(new Date(report.generatedAt))],
    ['Date filter', `${report.dateLabel}: ${dateLabel(report.from) || 'Any'} to ${dateLabel(report.to) || 'Any'}`],
    ['Search', report.q || 'None'], ['Rows', report.total],
  ];
}

export function registerExcel(report: RegisterSnapshot): Buffer {
  const book = utils.book_new();
  const rows = utils.aoa_to_sheet([report.columns, ...report.rows]);
  rows['!autofilter'] = { ref: rows['!ref']! };
  rows['!cols'] = report.columns.map((title, i) => ({
    wch: Math.min(48, Math.max(12, title.length + 2, ...report.rows.slice(0, 100).map((row) => String(row[i] ?? '').length + 2))),
  }));
  utils.book_append_sheet(book, rows, 'Register');
  const info = utils.aoa_to_sheet(metadata(report));
  info['!cols'] = [{ wch: 23 }, { wch: 64 }];
  utils.book_append_sheet(book, info, 'Report Details');
  return write(book, { type: 'buffer', bookType: 'xlsx' });
}

export async function registerPdf(report: RegisterSnapshot, options?: {size?: 'A3'|'A4'; weights?: number[]}): Promise<Buffer> {
  const doc = new PDFDocument({ size: options?.size || (report.columns.length > 10 ? 'A3' : 'A4'), layout: 'landscape', margin: 32, info: { Title: report.title } });
  const result = new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  const left = doc.page.margins.left;
  const totalWidth = doc.page.width - left - doc.page.margins.right;
  const bottom = doc.page.height - doc.page.margins.bottom;
  const scale = options?.weights?.length===report.columns.length?options.weights:report.columns.map((name) => /description|remarks|action|requirement|issue|point/i.test(name) ? 2 : 1);
  const widths = scale.map((factor) => totalWidth * factor / scale.reduce((a, b) => a + b, 0));
  let y = 32;
  let page = 0;
  const heading = () => {
    page++;
    doc.fillColor('#152731').font('Helvetica-Bold').fontSize(16).text(report.title, left, 32, { width: totalWidth });
    doc.font('Helvetica').fontSize(9).text(`${report.project}  |  Generated: ${dateTimeLabel(new Date(report.generatedAt))} IST  |  Page ${page}`, { width: totalWidth });
    doc.fontSize(8).text(`${report.dateLabel}: ${dateLabel(report.from) || 'Any'} to ${dateLabel(report.to) || 'Any'}  |  Rows: ${report.total}`, { width: totalWidth });
    if (report.q) doc.text(`Search: ${report.q}`, { width: totalWidth });
    y = doc.y + 10;
    doc.font('Helvetica-Bold').fontSize(8);
    const height = Math.max(...report.columns.map((name, i) => doc.heightOfString(name, { width: widths[i] - 8 }))) + 10;
    doc.rect(left, y, totalWidth, height).fill('#213844');
    let x = left;
    report.columns.forEach((name, i) => {
      doc.fillColor('white').text(name, x + 4, y + 5, { width: widths[i] - 8, height: height - 5 });
      x += widths[i];
    });
    y += height;
    doc.fillColor('#152731').font('Helvetica').fontSize(8);
  };
  const wrap = (value: Cell, width: number) => String(value ?? '-').split(/\r?\n/).flatMap((paragraph) => {
    const lines: string[] = [];
    let line = '';
    for (const word of paragraph.split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (doc.widthOfString(next) <= width) { line = next; continue; }
      if (line) lines.push(line);
      line = '';
      for (const char of word) {
        if (doc.widthOfString(line + char) > width && line) { lines.push(line); line = ''; }
        line += char;
      }
    }
    return [...lines, line];
  });
  heading();
  if (!report.rows.length) doc.text('No records match the selected filters.', left, y + 12);
  report.rows.forEach((row, index) => {
    const cells = row.map((value, i) => wrap(value, widths[i] - 8));
    const lines = Math.max(...cells.map((cell) => cell.length));
    for (let offset = 0; offset < lines;) {
      if (y + 20 > bottom) { doc.addPage(); heading(); }
      const count = Math.min(lines - offset, Math.floor((bottom - y - 8) / 11));
      const height = count * 11 + 8;
      doc.rect(left, y, totalWidth, height).fill(index % 2 ? '#f1f5f6' : '#ffffff');
      doc.fillColor('#152731');
      let x = left;
      cells.forEach((cell, i) => {
        cell.slice(offset, offset + count).forEach((line, j) =>
          doc.text(line, x + 4, y + 4 + j * 11, { lineBreak: false }),
        );
        x += widths[i];
      });
      y += height;
      offset += count;
    }
  });
  doc.end();
  return result;
}

@Injectable()
export class ProjectRegisterReportsService {
  constructor(private readonly db: DataSource) {}

  async snapshot(projectId: number, id: string, viewer: Viewer, filters: Filters, full: boolean): Promise<RegisterSnapshot> {
    const config = Object.hasOwn(registerReports, id) ? registerReports[id] : undefined;
    if (!config) throw new NotFoundException('Report not found');
    const exportPermission = full && id.endsWith('-observations')
      ? `${config.module.toUpperCase()}.SITE_OBS.EXPORT` : null;
    const allowed = (codes: string[]) =>
      codes.includes(config.permission) && (!exportPermission || codes.includes(exportPermission));
    if (viewer.isTempUser) {
      if (!allowed(viewer.projectPermissions?.[projectId] || [])) {
        throw new ForbiddenException('You do not have access to this report');
      }
    } else if (!viewer.roles?.includes('Admin')) {
      const member = await this.db.getRepository(UserProjectAssignment).findOne({
        where: { project: { id: projectId }, user: { id: viewer.id }, status: AssignmentStatus.ACTIVE },
        relations: ['roles', 'roles.permissions'],
      });
      if (member?.scopeType !== ProjectScopeType.FULL) throw new ForbiddenException('Full project access is required for a project register');
      const account = await this.db.getRepository(User).findOne({
        where: { id: viewer.id, isActive: true },
        relations: ['permissions', 'roles', 'roles.permissions'],
      });
      const codes = [
        ...(account?.permissions || []),
        ...[...(account?.roles || []), ...member.roles].flatMap((role) => role.permissions || []),
      ].map((permission) => permission.permissionCode);
      if (!account || !allowed(expandPermissions(codes))) throw new ForbiddenException('You do not have access to this report');
    }
    const project = await this.db.getRepository(EpsNode).findOneBy({ id: projectId, type: EpsNodeType.PROJECT });
    if (!project) throw new NotFoundException('Project not found');
    const from = parseDate(filters.from);
    const to = parseDate(filters.to);
    if (from && to && from > to) throw new BadRequestException('The end date must be on or after the start date');
    const q = (filters.q || '').trim().slice(0, 120);
    const page = Math.max(1, Math.min(1_000_000, Math.trunc(Number(filters.page) || 1)));
    const repo = this.db.getRepository(config.entity);
    const query = repo.createQueryBuilder('record');
    const generatedAt = new Date();
    query.setParameter('ehsAsOf', ehsReportingDay(generatedAt));
    Object.entries(config.joins || {}).forEach(([alias, relation]) => query.leftJoin(relation, alias));
    query.where(config.joins?.list ? 'list.projectId = :projectId' : 'record.projectId = :projectId', { projectId });
    if (config.where) query.andWhere(config.where);
    const dateColumn = `record.${config.date}`;
    const type = repo.metadata.findColumnWithPropertyName(config.date)?.type;
    const timestamp = type === Date || (typeof type === 'string' && /timestamp|datetime/i.test(type));
    const dateRangeColumn = timestamp ? dateColumn : `CAST(${dateColumn} AS date)`;
    if (from) query.andWhere(`${dateRangeColumn} >= :from`, { from: timestamp ? timestampBoundary(from, false) : from });
    if (to) query.andWhere(`${dateRangeColumn} ${timestamp ? '<' : '<='} :to`, { to: timestamp ? timestampBoundary(to, true) : to });
    const columns = config.columns.map(([, field, kind]) => {
      if (field === '$expiryStatus') return ehsExpiryStatusSql('record', id === 'ehs-machinery');
      if (field === '$siteStatus') return "CASE WHEN record.isActive IS FALSE THEN 'Inactive' ELSE 'Active' END";
      const names = field.split('|').map((part) => part.includes('.') ? part : `record.${part}`);
      if (names.length > 1) return `COALESCE(${names.map((name) => `NULLIF(${name}, '')`).join(', ')})`;
      const name = names[0];
      return kind === 'date' && repo.metadata.findColumnWithPropertyName(field + 'NotApplicable')
        ? `CASE WHEN record.${field}NotApplicable THEN 'N/A' ELSE CAST(${name} AS text) END` : name;
    });
    if (q) query.andWhere(`CONCAT_WS(' ', ${columns.map((column) => `CAST(${column} AS text)`).join(', ')}) ILIKE :term`, {
      term: `%${q.replace(/[\\%_]/g, '\\$&')}%`,
    });
    const total = await query.getCount();
    if (full && total > maxExport) throw new BadRequestException('This report exceeds 10,000 rows. Narrow the filters before downloading.');
    columns.forEach((column, i) => i ? query.addSelect(column, `c${i}`) : query.select(column, 'c0'));
    query.orderBy(dateColumn, 'DESC', 'NULLS LAST').addOrderBy('record.id', 'DESC');
    if (!full) query.offset((page - 1) * pageSize).limit(pageSize);
    else query.limit(maxExport + 1);
    const records = await query.getRawMany<Record<string, unknown>>();
    if (full && records.length > maxExport) throw new BadRequestException('This report exceeds 10,000 rows. Narrow the filters before downloading.');
    return {
      title: config.title, project: project.name, generatedAt: generatedAt.toISOString(),
      dateLabel: config.dateLabel, from, to, q, total: full ? records.length : total, page,
      columns: config.columns.map(([label]) => label),
      rows: records.map((row) => config.columns.map(([, , kind], i) => cellValue(row[`c${i}`], kind))),
    };
  }
}
