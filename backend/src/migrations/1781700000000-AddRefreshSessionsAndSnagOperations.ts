import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddRefreshSessionsAndSnagOperations1781700000000
  implements MigrationInterface
{
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "auth_otp_challenges"
        ADD COLUMN IF NOT EXISTS "rememberMe" boolean NOT NULL DEFAULT false;
      CREATE TABLE IF NOT EXISTS "auth_refresh_token" (
        "token_hash" varchar(64) PRIMARY KEY,
        "user_id" integer NOT NULL REFERENCES "user"("id") ON DELETE CASCADE,
        "remember_me" boolean NOT NULL,
        "expires_at" timestamptz NOT NULL,
        "revoked_at" timestamptz,
        "rotated_at" timestamptz
      );
      CREATE INDEX IF NOT EXISTS "IDX_auth_refresh_token_user" ON "auth_refresh_token" ("user_id");
      CREATE TABLE IF NOT EXISTS "snag_create_operation" (
        "round_id" integer NOT NULL REFERENCES "snag_round"("id") ON DELETE CASCADE,
        "actor_id" integer NOT NULL,
        "operation_id" uuid NOT NULL,
        "fingerprint" varchar(64) NOT NULL,
        "item_id" integer REFERENCES "snag_item"("id") ON DELETE SET NULL,
        PRIMARY KEY ("round_id", "actor_id", "operation_id")
      );
      CREATE INDEX IF NOT EXISTS "IDX_snag_create_operation_item" ON "snag_create_operation" ("item_id");
    `);
    await queryRunner.query(`
      CREATE FUNCTION setu_revoke_login_sessions() RETURNS trigger LANGUAGE plpgsql AS $setu_revoke$
      BEGIN
        UPDATE "auth_refresh_token" SET "revoked_at" = now()
          WHERE "user_id" = NEW."id" AND "revoked_at" IS NULL;
        UPDATE "auth_otp_challenges" SET "consumedAt" = now()
          WHERE "userId" = NEW."id" AND "consumedAt" IS NULL;
        RETURN NEW;
      END;
      $setu_revoke$;
    `);
    await queryRunner.query(`
      CREATE TRIGGER setu_revoke_login_sessions
        AFTER UPDATE OF "passwordHash", "isActive" ON "user"
        FOR EACH ROW WHEN (
          OLD."passwordHash" IS DISTINCT FROM NEW."passwordHash" OR
          (OLD."isActive" AND NOT NEW."isActive")
        ) EXECUTE FUNCTION setu_revoke_login_sessions();
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TRIGGER IF EXISTS setu_revoke_login_sessions ON "user";
      DROP FUNCTION IF EXISTS setu_revoke_login_sessions();
      DROP TABLE IF EXISTS "snag_create_operation";
      DROP TABLE IF EXISTS "auth_refresh_token";
      ALTER TABLE "auth_otp_challenges" DROP COLUMN IF EXISTS "rememberMe";
    `);
  }
}
