import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddFinishingTracker1782000000000 implements MigrationInterface {
  name = 'AddFinishingTracker1782000000000';
  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE IF NOT EXISTS finishing_activity (
        id serial PRIMARY KEY, "projectId" integer NOT NULL REFERENCES eps_node(id),
        name varchar(160) NOT NULL, description text NOT NULL DEFAULT '',
        scope varchar(10) NOT NULL CHECK (scope IN ('FLOOR','UNIT','ROOM')),
        "roomTypes" jsonb NOT NULL DEFAULT '[]', weight integer NOT NULL DEFAULT 1 CHECK (weight > 0),
        sequence integer NOT NULL DEFAULT 0, "predecessorId" integer,
        "vendorId" integer, "engineerId" integer, "scheduleActivityId" integer,
        "plannedStart" date, "plannedFinish" date,
        "verificationRequired" boolean NOT NULL DEFAULT false, active boolean NOT NULL DEFAULT true,
        "createdAt" timestamptz NOT NULL DEFAULT now(), "updatedAt" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await q.query('CREATE INDEX IF NOT EXISTS idx_finishing_activity_project ON finishing_activity ("projectId")');
    await q.query(`
      CREATE TABLE IF NOT EXISTS finishing_progress (
        id serial PRIMARY KEY, "projectId" integer NOT NULL REFERENCES eps_node(id),
        "activityId" integer NOT NULL REFERENCES finishing_activity(id), "targetId" integer NOT NULL,
        "floorTargetId" integer REFERENCES eps_node(id) ON DELETE RESTRICT,
        "unitTargetId" integer REFERENCES quality_unit(id) ON DELETE RESTRICT,
        "roomTargetId" integer REFERENCES quality_room(id) ON DELETE RESTRICT,
        percent integer NOT NULL CHECK (percent BETWEEN 0 AND 100), status varchar(24) NOT NULL,
        remarks text NOT NULL DEFAULT '', "updatedById" integer NOT NULL, "updatedByName" varchar(200) NOT NULL,
        revision integer NOT NULL DEFAULT 1, "updatedAt" timestamptz NOT NULL DEFAULT now(),
        UNIQUE ("projectId", "activityId", "targetId")
      )
    `);
    await q.query(`
      CREATE TABLE IF NOT EXISTS finishing_progress_history (
        id serial PRIMARY KEY, "projectId" integer NOT NULL REFERENCES eps_node(id),
        "activityId" integer NOT NULL REFERENCES finishing_activity(id), "targetId" integer NOT NULL,
        percent integer NOT NULL CHECK (percent BETWEEN 0 AND 100), status varchar(24) NOT NULL,
        remarks text NOT NULL, "actorId" integer NOT NULL, "actorName" varchar(200) NOT NULL,
        revision integer NOT NULL, "createdAt" timestamptz NOT NULL DEFAULT now()
      )
    `);
    await q.query('CREATE INDEX IF NOT EXISTS idx_finishing_history_target ON finishing_progress_history ("projectId", "activityId", "targetId", "createdAt")');
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query('DROP TABLE IF EXISTS finishing_progress_history');
    await q.query('DROP TABLE IF EXISTS finishing_progress');
    await q.query('DROP TABLE IF EXISTS finishing_activity');
  }
}
