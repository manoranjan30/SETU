import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddFinishingTargetSchedule1782300000000 implements MigrationInterface {
  name = 'AddFinishingTargetSchedule1782300000000';
  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE finishing_activity ADD COLUMN IF NOT EXISTS category varchar(100) NOT NULL DEFAULT ''`);
    await q.query(`CREATE TABLE IF NOT EXISTS finishing_target_schedule (
      id serial PRIMARY KEY, "projectId" integer NOT NULL,
      "activityId" integer NOT NULL REFERENCES finishing_activity(id) ON DELETE CASCADE,
      "targetId" integer NOT NULL, "plannedFinish" date, "achievedFinish" date,
      "floorTargetId" integer REFERENCES eps_node(id) ON DELETE RESTRICT,
      "unitTargetId" integer REFERENCES quality_unit(id) ON DELETE RESTRICT,
      "roomTargetId" integer REFERENCES quality_room(id) ON DELETE RESTRICT,
      "updatedById" integer NOT NULL, revision integer NOT NULL DEFAULT 1,
      "updatedAt" timestamptz NOT NULL DEFAULT now(),
      UNIQUE ("projectId", "activityId", "targetId")
    )`);
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query('DROP TABLE IF EXISTS finishing_target_schedule');
    await q.query('ALTER TABLE finishing_activity DROP COLUMN IF EXISTS category');
  }
}
