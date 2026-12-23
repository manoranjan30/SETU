import { DataSource, QueryRunner } from 'typeorm';
import { CacheInvalidationSubscriber, mayChangeReadModel } from './cache-invalidation.subscriber';
import { RedisCacheService } from './redis-cache.service';

describe('Committed cache invalidation', () => {
  const setup = () => {
    const db = { subscribers: [] } as unknown as DataSource;
    const cache = { invalidateAll: jest.fn(), getStatus: () => ({ enabled: true }) };
    const subscriber = new CacheInvalidationSubscriber(db, cache as unknown as RedisCacheService);
    const runner = { isTransactionActive: false } as QueryRunner;
    const query = (sql: string, success = true) => subscriber.afterQuery({
      query: sql, success, queryRunner: runner,
    } as any);
    return { db, cache, subscriber, runner, query };
  };

  it('detects raw writes and ignores read-only and log queries', () => {
    expect(mayChangeReadModel('WITH tree AS (SELECT id FROM eps_node) SELECT * FROM tree')).toBe(false);
    expect(mayChangeReadModel('INSERT INTO "audit_logs" ("id") VALUES (1)', 'INSERT')).toBe(false);
    expect(mayChangeReadModel('INSERT INTO "audit_logs_extra" VALUES (1)', 'INSERT')).toBe(true);
    expect(mayChangeReadModel('INSERT INTO "auth_refresh_token" VALUES (1)', 'INSERT')).toBe(false);
    expect(mayChangeReadModel('UPDATE "auth_otp_challenges" SET x=1', 'UPDATE')).toBe(false);
    expect(mayChangeReadModel('UPDATE "user" SET "isActive"=false', 'UPDATE')).toBe(true);
    expect(mayChangeReadModel('WITH changed AS (UPDATE x SET a=1 RETURNING *) SELECT * FROM changed')).toBe(true);
    expect(mayChangeReadModel('SELECT sync_finishing_planning_activity(1, 2, $1)')).toBe(true);
  });

  it('invalidates autocommitted writes and ignores failed writes', () => {
    const { query, cache } = setup();
    query('UPDATE activity SET x=1', false);
    query('SELECT * FROM activity');
    expect(cache.invalidateAll).not.toHaveBeenCalled();
    query('UPDATE activity SET x=1');
    expect(cache.invalidateAll).toHaveBeenCalledTimes(1);
  });

  it('rotates once after outer commit, not during nested transactions', () => {
    const { query, runner, subscriber, cache } = setup();
    runner.isTransactionActive = true;
    query('UPDATE activity SET x=1');
    query('DELETE FROM snag_item');
    subscriber.afterTransactionCommit({ queryRunner: runner } as any);
    expect(cache.invalidateAll).not.toHaveBeenCalled();
    runner.isTransactionActive = false;
    subscriber.afterTransactionCommit({ queryRunner: runner } as any);
    expect(cache.invalidateAll).toHaveBeenCalledTimes(1);
  });

  it('clears rolled back changes and unregisters on shutdown', () => {
    const { query, runner, subscriber, cache, db } = setup();
    subscriber.onModuleInit();
    expect(db.subscribers).toContain(subscriber);
    runner.isTransactionActive = true;
    query('UPDATE activity SET x=1');
    runner.isTransactionActive = false;
    subscriber.afterTransactionRollback({ queryRunner: runner } as any);
    subscriber.afterTransactionCommit({ queryRunner: runner } as any);
    expect(cache.invalidateAll).not.toHaveBeenCalled();
    subscriber.onModuleDestroy();
    expect(db.subscribers).toEqual([]);
  });
});
