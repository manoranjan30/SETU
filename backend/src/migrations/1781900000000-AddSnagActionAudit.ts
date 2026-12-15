import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddSnagActionAudit1781900000000 implements MigrationInterface {
  name = 'AddSnagActionAudit1781900000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "snag_item"
        ADD COLUMN IF NOT EXISTS "raised_synced_at" timestamptz,
        ADD COLUMN IF NOT EXISTS "rectified_synced_at" timestamptz,
        ADD COLUMN IF NOT EXISTS "closed_synced_at" timestamptz,
        ADD COLUMN IF NOT EXISTS "rectification_history" jsonb NOT NULL DEFAULT '[]'::jsonb
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "snag_item"
        DROP COLUMN IF EXISTS "rectification_history",
        DROP COLUMN IF EXISTS "closed_synced_at",
        DROP COLUMN IF EXISTS "rectified_synced_at",
        DROP COLUMN IF EXISTS "raised_synced_at"
    `);
  }
}
