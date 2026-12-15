import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddSnagProcessActivityDescription1781800000000
  implements MigrationInterface
{
  name = 'AddSnagProcessActivityDescription1781800000000';

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE "snag_process_activity" ADD COLUMN IF NOT EXISTS "description" text',
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'ALTER TABLE "snag_process_activity" DROP COLUMN IF EXISTS "description"',
    );
  }
}
