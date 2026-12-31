import { MigrationInterface, QueryRunner } from 'typeorm';

export class MaterialItpLifecycle1782700000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`ALTER TABLE quality_material_itp_templates
      ADD COLUMN IF NOT EXISTS "defaultUom" varchar(50),
      ADD COLUMN IF NOT EXISTS "alternateUoms" jsonb NOT NULL DEFAULT '[]',
      ADD COLUMN IF NOT EXISTS "lifecycleHistory" jsonb NOT NULL DEFAULT '[]'`);
    await q.query('ALTER TABLE quality_material_receipts ALTER COLUMN "itpTemplateId" DROP NOT NULL');
  }
  async down(q: QueryRunner) {
    await q.query('ALTER TABLE quality_material_receipts ALTER COLUMN "itpTemplateId" SET NOT NULL');
    await q.query('ALTER TABLE quality_material_itp_templates DROP COLUMN "defaultUom", DROP COLUMN "alternateUoms", DROP COLUMN "lifecycleHistory"');
  }
}
