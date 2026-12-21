import { MigrationInterface, QueryRunner } from 'typeorm';

export class FinishingProgressCompletionAndLinks1782500000000 implements MigrationInterface {
  name = 'FinishingProgressCompletionAndLinks1782500000000';
  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE finishing_activity ADD COLUMN IF NOT EXISTS "planningLinks" jsonb NOT NULL DEFAULT '{}'`);
    await q.query(`ALTER TABLE finishing_progress ADD COLUMN IF NOT EXISTS "completedOn" date`);
    await q.query(`ALTER TABLE finishing_progress ADD COLUMN IF NOT EXISTS "completedTargetDate" date`);
    await q.query(`UPDATE finishing_progress p SET "completedTargetDate"=COALESCE((SELECT s."plannedFinish" FROM finishing_target_schedule s WHERE s."projectId"=p."projectId" AND s."activityId"=p."activityId" AND s."targetId"=p."targetId"),a."plannedFinish") FROM finishing_activity a WHERE a.id=p."activityId" AND p.percent=100 AND p."completedOn" IS NULL`);
    await q.query(`UPDATE finishing_progress p SET "completedOn" = COALESCE(
      (SELECT MIN((h."createdAt" AT TIME ZONE 'Asia/Kolkata')::date) FROM finishing_progress_history h
       WHERE h."projectId"=p."projectId" AND h."activityId"=p."activityId" AND h."targetId"=p."targetId" AND h.percent=100
       AND h.revision > COALESCE((SELECT MAX(r.revision) FROM finishing_progress_history r WHERE r."projectId"=p."projectId" AND r."activityId"=p."activityId" AND r."targetId"=p."targetId" AND r.percent<100),0)),
      (p."updatedAt" AT TIME ZONE 'Asia/Kolkata')::date) WHERE p.percent=100 AND p."completedOn" IS NULL`);
    await q.query(`CREATE OR REPLACE FUNCTION sync_finishing_planning_activity(source_id integer, actor_id integer, actor_name text) RETURNS integer LANGUAGE plpgsql AS $$
      DECLARE src activity%ROWTYPE; item record; prior finishing_progress%ROWTYPE; saved finishing_progress%ROWTYPE; p integer; st varchar; target_date date; changed integer:=0;
      BEGIN
        SELECT * INTO src FROM activity WHERE id=source_id;
        IF NOT FOUND THEN RETURN 0; END IF;
        IF NOT EXISTS (SELECT 1 FROM finishing_activity a WHERE a."projectId"=src."projectId" AND a.active AND EXISTS (SELECT 1 FROM jsonb_each_text(a."planningLinks") j WHERE j.value=source_id::text)) THEN RETURN 0; END IF;
        PERFORM pg_advisory_xact_lock(640018,src."projectId");
        p:=CASE WHEN src."percentComplete">=100 THEN 100 WHEN src."percentComplete">0 THEN GREATEST(1,LEAST(99,round(src."percentComplete")::integer)) ELSE 0 END;
        FOR item IN SELECT a.id AS aid,a.scope,a."plannedFinish" AS baseline,j.key::integer AS tid FROM finishing_activity a CROSS JOIN LATERAL jsonb_each_text(a."planningLinks") j WHERE a."projectId"=src."projectId" AND a.active AND j.value=source_id::text LOOP
          IF (item.scope='FLOOR' AND NOT EXISTS (SELECT 1 FROM eps_node WHERE id=item.tid)) OR (item.scope='UNIT' AND NOT EXISTS (SELECT 1 FROM quality_unit WHERE id=item.tid)) OR (item.scope='ROOM' AND NOT EXISTS (SELECT 1 FROM quality_room WHERE id=item.tid)) THEN CONTINUE; END IF;
          SELECT * INTO prior FROM finishing_progress WHERE "projectId"=src."projectId" AND "activityId"=item.aid AND "targetId"=item.tid;
          IF prior.status='NOT_APPLICABLE' THEN CONTINUE; END IF;
          IF prior.id IS NOT NULL AND prior.percent=p AND (p<>100 OR prior."completedOn" IS NOT DISTINCT FROM COALESCE(src."finishDateActual",prior."completedOn")) THEN CONTINUE; END IF;
          st:=CASE WHEN p=100 THEN 'COMPLETED' WHEN p=0 THEN 'NOT_STARTED' ELSE 'IN_PROGRESS' END;
          SELECT "plannedFinish" INTO target_date FROM finishing_target_schedule WHERE "projectId"=src."projectId" AND "activityId"=item.aid AND "targetId"=item.tid;
          INSERT INTO finishing_progress ("projectId","activityId","targetId","floorTargetId","unitTargetId","roomTargetId",percent,status,remarks,"updatedById","updatedByName",revision,"updatedAt","completedOn","completedTargetDate") VALUES
          (src."projectId",item.aid,item.tid,CASE WHEN item.scope='FLOOR' THEN item.tid END,CASE WHEN item.scope='UNIT' THEN item.tid END,CASE WHEN item.scope='ROOM' THEN item.tid END,p,st,'Linked Planning activity '||src."activityCode",actor_id,left(actor_name,200),1,now(),CASE WHEN p=100 THEN COALESCE(src."finishDateActual",(now() AT TIME ZONE 'Asia/Kolkata')::date) END,CASE WHEN p=100 THEN COALESCE(target_date,item.baseline) END)
          ON CONFLICT ("projectId","activityId","targetId") DO UPDATE SET percent=EXCLUDED.percent,status=CASE WHEN finishing_progress.status='VERIFIED' AND EXCLUDED.percent=100 THEN 'VERIFIED' ELSE EXCLUDED.status END,remarks=EXCLUDED.remarks,"updatedById"=EXCLUDED."updatedById","updatedByName"=EXCLUDED."updatedByName",revision=finishing_progress.revision+1,"updatedAt"=now(),"completedOn"=EXCLUDED."completedOn","completedTargetDate"=CASE WHEN finishing_progress.percent=100 AND EXCLUDED.percent=100 THEN finishing_progress."completedTargetDate" ELSE EXCLUDED."completedTargetDate" END RETURNING * INTO saved;
          INSERT INTO finishing_progress_history ("projectId","activityId","targetId",percent,status,remarks,"actorId","actorName",revision) VALUES (saved."projectId",saved."activityId",saved."targetId",saved.percent,saved.status,saved.remarks,actor_id,left(actor_name,200),saved.revision);
          changed:=changed+1;
        END LOOP;
        RETURN changed;
      END $$`);
    await q.query(`CREATE OR REPLACE FUNCTION finishing_planning_progress_trigger() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM sync_finishing_planning_activity(NEW.id,0,'Planning progress (automatic)'); RETURN NEW; EXCEPTION WHEN OTHERS THEN RAISE WARNING 'Finishing automatic sync failed for activity %: %',NEW.id,SQLERRM; RETURN NEW; END $$`);
    await q.query('DROP TRIGGER IF EXISTS trg_finishing_planning_progress ON activity');
    await q.query(`CREATE TRIGGER trg_finishing_planning_progress AFTER UPDATE OF "percentComplete", "finishDateActual" ON activity FOR EACH ROW WHEN (OLD."percentComplete" IS DISTINCT FROM NEW."percentComplete" OR OLD."finishDateActual" IS DISTINCT FROM NEW."finishDateActual") EXECUTE FUNCTION finishing_planning_progress_trigger()`);
  }
  async down(q: QueryRunner): Promise<void> {
    await q.query('DROP TRIGGER IF EXISTS trg_finishing_planning_progress ON activity');
    await q.query('DROP FUNCTION IF EXISTS finishing_planning_progress_trigger()');
    await q.query('DROP FUNCTION IF EXISTS sync_finishing_planning_activity(integer,integer,text)');
    await q.query('ALTER TABLE finishing_progress DROP COLUMN IF EXISTS "completedOn"');
    await q.query('ALTER TABLE finishing_progress DROP COLUMN IF EXISTS "completedTargetDate"');
    await q.query('ALTER TABLE finishing_activity DROP COLUMN IF EXISTS "planningLinks"');
  }
}
