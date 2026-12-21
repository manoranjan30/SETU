import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddFinishingRoomNames1782200000000 implements MigrationInterface {
  name = 'AddFinishingRoomNames1782200000000';
  async up(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE finishing_activity ADD COLUMN IF NOT EXISTS "roomNames" jsonb');
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query('ALTER TABLE finishing_activity DROP COLUMN IF EXISTS "roomNames"');
  }
}
