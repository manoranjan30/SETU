// Evaluate date-only certificates against the project reporting day, not the host timezone.
export const ehsExpiryStatusSql = (alias: string, hasSiteStatus: boolean) => `CASE
  WHEN ${hasSiteStatus ? `${alias}.isActive IS FALSE OR ` : ''}${alias}.expiryDateNotApplicable IS TRUE THEN 'Not Applicable'
  WHEN ${alias}.expiryDate < CAST(:ehsAsOf AS date) THEN 'Expired'
  WHEN ${alias}.expiryDate <= CAST(:ehsAsOf AS date) + 30 THEN 'Expiring Soon'
  ELSE 'Valid'
END`;

export const ehsReportingDay = (now: Date) =>
  new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
