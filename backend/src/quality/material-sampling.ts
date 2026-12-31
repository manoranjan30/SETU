import type { QualityMaterialItpCheckpoint } from './entities/quality-material-itp-checkpoint.entity';
import type { QualityMaterialReceipt } from './entities/quality-material-receipt.entity';

export function sampling(c: QualityMaterialItpCheckpoint, r: QualityMaterialReceipt) {
  const norm = (s?: string | null) => s?.trim().toLowerCase().replace(/\s+/g, ' ') || '';
  const grade = norm(r.grade);
  const grades = c.applicableGrades?.map(norm) || [];
  if (grades.length && grade && !grades.includes(grade)) return null;
  const source = norm(r.manufacturer);
  const day = r.receivedDate;
  const kind = c.frequencyType;
  const shared = ['SOURCE_DAY','SOURCE_WEEK','SOURCE','SOURCE_MONTHS','BRAND_MONTHS','LOT','BATCH'].includes(kind);
  const identity = kind === 'BRAND_MONTHS' ? norm(r.brand) : source;
  const batch = kind === 'LOT' ? norm(r.lotNumber) : kind === 'BATCH' ? norm(r.batchNumber) : '';
  const missing = grades.length && !grade ? 'grade' : shared && !identity ? 'source / manufacturer' :
    ['LOT','BATCH'].includes(kind) && !batch ? 'lot or batch' : '';
  const date = new Date(day + 'T00:00:00Z');
  if (kind === 'SOURCE_WEEK') date.setUTCDate(date.getUTCDate() - (date.getUTCDay()+6)%7);
  const window = kind === 'SOURCE_DAY' || kind === 'SOURCE_WEEK' ? date.toISOString().slice(0,10) :
    kind.endsWith('_MONTHS') ? Math.floor((date.getUTCFullYear()*12+date.getUTCMonth())/(c.frequencyValue || 1)) : '';
  return {
    key: JSON.stringify(shared && !missing ? [kind, identity, grade, batch, window] : ['receipt',r.id]),
    missing,
  };
}
