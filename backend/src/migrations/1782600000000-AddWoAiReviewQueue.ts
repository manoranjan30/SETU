import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddWoAiReviewQueue1782600000000 implements MigrationInterface {
  name = 'AddWoAiReviewQueue1782600000000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE IF NOT EXISTS "wo_ai_review" (
      "projectId" integer NOT NULL REFERENCES "eps_node"("id") ON DELETE CASCADE,
      "workOrderItemId" integer NOT NULL REFERENCES "work_order_items"("id") ON DELETE CASCADE,
      "status" varchar(20) NOT NULL,
      "activityId" integer,
      "reason" text NOT NULL,
      "origin" varchar(20) NOT NULL,
      "updatedBy" integer NOT NULL,
      "updatedAt" timestamp NOT NULL DEFAULT now(),
      PRIMARY KEY ("projectId", "workOrderItemId")
    )`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query('DROP TABLE IF EXISTS "wo_ai_review"');
  }
}
