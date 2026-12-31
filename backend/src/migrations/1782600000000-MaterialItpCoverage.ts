import { MigrationInterface, QueryRunner } from 'typeorm';

export class MaterialItpCoverage1782600000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`ALTER TABLE quality_material_test_obligations
      ADD COLUMN IF NOT EXISTS "samplingKey" text,
      ADD COLUMN IF NOT EXISTS "coveredReceiptIds" jsonb NOT NULL DEFAULT '[]',
      ADD COLUMN IF NOT EXISTS "alertState" jsonb`);
    await q.query(`CREATE UNIQUE INDEX IF NOT EXISTS material_sampling_key
      ON quality_material_test_obligations ("checkpointId","samplingKey")
      WHERE "samplingKey" IS NOT NULL`);
  }
  async down(q: QueryRunner) {
    await q.query('DROP INDEX IF EXISTS material_sampling_key');
    await q.query(`ALTER TABLE quality_material_test_obligations DROP COLUMN "samplingKey",
      DROP COLUMN "coveredReceiptIds", DROP COLUMN "alertState"`);
  }
}
