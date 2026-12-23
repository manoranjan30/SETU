import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DataSource, EntitySubscriberInterface, QueryRunner, TransactionCommitEvent, TransactionRollbackEvent } from 'typeorm';
import { AfterQueryEvent } from 'typeorm/subscriber/event/QueryEvent';
import { RedisCacheService } from './redis-cache.service';

// A deliberately conservative invalidation policy for one API process.
// Audit and notification log inserts do not change the pilot read models.
export function mayChangeReadModel(sql: string, command?: string): boolean {
  const text = sql.trim();
  if (/^INSERT\s+INTO\s+(?:"public"\.)?"?(?:audit_logs|notification_log)"?(?=\s|\()/i.test(text)) return false;
  // Authentication tokens are always checked live and are not used by these read models.
  if (/^(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+(?:"public"\.)?"?(?:auth_refresh_token|auth_otp_challenges)"?(?=\s|\()/i.test(text)) return false;
  if (/^(?:START TRANSACTION|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE SAVEPOINT|SET\s+TRANSACTION)\b/i.test(text)) return false;
  if (/^(?:INSERT|UPDATE|DELETE|MERGE|TRUNCATE|ALTER|CREATE|DROP|CALL|DO|COPY)\b/i.test(text)) return true;
  if (/^WITH\b/i.test(text) && /\b(?:INSERT|UPDATE|DELETE|MERGE)\b/i.test(text)) return true;
  if (/\b(?:sync_finishing_planning_activity)\s*\(/i.test(text)) return true;
  return !!command && ['INSERT','UPDATE','DELETE','MERGE','TRUNCATE','CALL','DO','COPY'].includes(command);
}

@Injectable()
export class CacheInvalidationSubscriber implements EntitySubscriberInterface, OnModuleInit, OnModuleDestroy {
  private readonly dirty = new WeakSet<QueryRunner>();
  constructor(private readonly db: DataSource, private readonly cache: RedisCacheService) {}
  onModuleInit() {
    if (this.cache.getStatus().enabled) this.db.subscribers.push(this);
  }
  onModuleDestroy() {
    const index=this.db.subscribers.indexOf(this);
    if(index>=0)this.db.subscribers.splice(index,1);
  }
  afterQuery(event: AfterQueryEvent<unknown>) {
    if(!event.success || !mayChangeReadModel(event.query,event.rawResults?.command))return;
    if(event.queryRunner.isTransactionActive)this.dirty.add(event.queryRunner);
    else this.cache.invalidateAll();
  }
  afterTransactionCommit(event: TransactionCommitEvent) {
    if(!event.queryRunner.isTransactionActive && this.dirty.has(event.queryRunner)){
      this.dirty.delete(event.queryRunner);
      this.cache.invalidateAll();
    }
  }
  afterTransactionRollback(event: TransactionRollbackEvent) {
    if(!event.queryRunner.isTransactionActive)this.dirty.delete(event.queryRunner);
  }
}
