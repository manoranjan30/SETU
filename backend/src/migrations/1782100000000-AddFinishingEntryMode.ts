import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddFinishingEntryMode1782100000000 implements MigrationInterface {
  name = 'AddFinishingEntryMode1782100000000';
  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE finishing_activity ADD COLUMN IF NOT EXISTS "entryMode" varchar(12) NOT NULL DEFAULT 'PERCENTAGE' CHECK ("entryMode" IN ('PERCENTAGE', 'STATUS'))`);
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE finishing_activity DROP COLUMN IF EXISTS "entryMode"');
  }
}
