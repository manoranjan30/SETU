import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddFinishingScheduleHistory1782400000000 implements MigrationInterface {
  name = 'AddFinishingScheduleHistory1782400000000';
  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE IF NOT EXISTS finishing_schedule_history (
      id serial PRIMARY KEY, "projectId" integer NOT NULL,
      "activityId" integer NOT NULL REFERENCES finishing_activity(id) ON DELETE CASCADE,
      "targetId" integer NOT NULL, "before" jsonb NOT NULL, "after" jsonb NOT NULL,
      "actorId" integer NOT NULL, "actorName" varchar(200) NOT NULL,
      "createdAt" timestamptz NOT NULL DEFAULT now()
    )`);
    await q.query('CREATE INDEX IF NOT EXISTS idx_finishing_schedule_history_target ON finishing_schedule_history ("projectId", "activityId", "targetId", id)');
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query('DROP TABLE IF EXISTS finishing_schedule_history');
  }
}
