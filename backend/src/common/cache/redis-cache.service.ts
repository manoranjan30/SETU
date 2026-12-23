import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import Redis from 'ioredis';

type CacheStats = {
  hits: number;
  misses: number;
  bypasses: number;
  errors: number;
  writes: number;
};
export type CacheFeature = 'design' | 'concrete-grades' | 'dashboard' | 'eps' | 'planning' | 'progress' | 'quality' | 'ehs' | 'snag' | 'templates' | 'finishing';
const featureFlags: Record<CacheFeature, string> = {
  design: 'REDIS_CACHE_DESIGN',
  'concrete-grades': 'REDIS_CACHE_CONCRETE_GRADES',
  dashboard: 'REDIS_CACHE_DASHBOARD',
  eps: 'REDIS_CACHE_EPS',
  planning: 'REDIS_CACHE_PLANNING',
  progress: 'REDIS_CACHE_PROGRESS',
  quality: 'REDIS_CACHE_QUALITY',
  ehs: 'REDIS_CACHE_EHS',
  snag: 'REDIS_CACHE_SNAG',
  templates: 'REDIS_CACHE_TEMPLATES',
  finishing: 'REDIS_CACHE_FINISHING',
};

/**
 * Optional read cache for the current single API instance. Never use this for
 * authorization, workflow decisions, or transactional reads.
 */
@Injectable()
export class RedisCacheService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisCacheService.name);
  private readonly enabled = process.env.REDIS_CACHE_ENABLED === 'true';
  private readonly namespace = `setu:read:v1:${randomUUID()}`;
  private readonly generations = new Map<string, string>();
  private revision = randomUUID();
  private invalidations = 0;
  private readonly commandTimeoutMs = Math.floor(Math.max(150, Math.min(1000, Number(process.env.REDIS_COMMAND_TIMEOUT_MS) || 350)));
  private readErrors = 0;
  private writeErrors = 0;
  private timeouts = 0;
  private coalesced = 0;
  private oversized = 0;
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private readonly stats: CacheStats = {
    hits: 0,
    misses: 0,
    bypasses: 0,
    errors: 0,
    writes: 0,
  };
  private client?: Redis;
  private lastWarning = 0;

  onModuleInit() {
    if (!this.enabled) return;
    const host = process.env.REDIS_HOST || 'redis';
    const port = Number(process.env.REDIS_PORT || 6379);
    const password = process.env.REDIS_PASSWORD;
    if (!password || !Number.isInteger(port) || port < 1 || port > 65535) {
      this.logger.warn(
        'Redis cache bypassed: missing password or invalid port.',
      );
      return;
    }
    try {
      this.client = new Redis({
        host,
        port,
        password,
        lazyConnect: true,
        enableOfflineQueue: false,
        maxRetriesPerRequest: 0,
        connectTimeout: 1000,
        commandTimeout: this.commandTimeoutMs,
        autoResendUnfulfilledCommands: false,
        retryStrategy: (attempt) => Math.min(300 * attempt, 5000),
      });
      this.client.on('error', () => this.warn());
      void this.client.connect().catch(() => this.warn());
    } catch {
      this.warn();
    }
  }

  onModuleDestroy() {
    this.client?.disconnect();
  }

  getStatus() {
    return {
      enabled: this.enabled,
      connected: this.client?.status === 'ready',
      designEnabled: this.isEnabledFor('design'),
      concreteGradesEnabled: this.isEnabledFor('concrete-grades'),
      features: Object.fromEntries(Object.keys(featureFlags).map(feature=>[feature,this.isEnabledFor(feature as CacheFeature)])),
      invalidations: this.invalidations,
      commandTimeoutMs: this.commandTimeoutMs,
      readErrors: this.readErrors,
      writeErrors: this.writeErrors,
      timeouts: this.timeouts,
      coalesced: this.coalesced,
      oversized: this.oversized,
      inFlight: this.inFlight.size,
      ...this.stats,
    };
  }

  isEnabledFor(feature: CacheFeature) {
    return this.enabled && process.env[featureFlags[feature]] === 'true';
  }

  invalidateAll() {
    if (!this.enabled) return;
    this.revision = randomUUID();
    this.generations.clear();
    this.invalidations++;
  }

  // Call only after the existing access checks. Inputs are hashed to keep
  // keys bounded and prevent accidental exposure of user/scope information.
  read<T>(feature: CacheFeature, scope: string, inputs: unknown, ttl: number, load: () => Promise<T>): Promise<T> {
    if (!this.isEnabledFor(feature)) return load();
    const key = createHash('sha256').update(JSON.stringify(inputs) ?? 'null').digest('hex');
    return this.remember(`${feature}:${scope}`,key,ttl,load);
  }

  /**
   * A generation is local to this process, so old keys cannot reappear after
   * an invalidation even if Redis is disconnected or an older load finishes late.
   * Multi-instance caching is deliberately not enabled by this first rollout.
   */
  invalidate(scope: string) {
    if (this.enabled) this.generations.set(scope, randomUUID());
  }

  // Only concurrent HTTP reads share a load. No retained operational data.
  // A committed write changes the revision and prevents new requests joining an old load.
  async liveRead<T>(scope: string, inputs: unknown, load: () => Promise<T>): Promise<T> {
    if (!this.enabled || process.env.SETU_COALESCE_READS !== 'true') return load();
    const key = 'live:' + this.revision + ':' + scope + ':' +
      createHash('sha256').update(JSON.stringify(inputs) ?? 'null').digest('hex');
    const existing = this.inFlight.get(key);
    if (existing) {
      this.coalesced++;
      return existing as Promise<T>;
    }
    const pending = Promise.resolve().then(load);
    this.inFlight.set(key, pending);
    try {
      return await pending;
    } finally {
      this.inFlight.delete(key);
    }
  }

  async remember<T>(
    scope: string,
    key: string,
    ttlSeconds: number,
    load: () => Promise<T>,
  ): Promise<T> {
    if (!this.enabled || this.client?.status !== 'ready') {
      this.stats.bypasses++;
      return this.liveRead('cache-fallback:' + scope, [key, this.generations.get(scope)], load);
    }
    const client = this.client;
    if (!this.generations.has(scope)) this.generations.set(scope, randomUUID());
    const generation = this.generations.get(scope)!;
    const revision = this.revision;
    const current = () => revision === this.revision && generation === this.generations.get(scope);
    const cacheKey = `${this.namespace}:${revision}:${scope}:${generation}:${key}`;
    const existing = this.inFlight.get(cacheKey);
    if (existing) {
      this.coalesced++;
      return existing as Promise<T>;
    }
    const pending = (async () => {
      try {
        const value = await client.get(cacheKey);
        if (value !== null && current()) {
          const parsed = JSON.parse(value) as T;
          this.stats.hits++;
          return parsed;
        }
      } catch (error) {
        this.recordError('read', error);
      }
      if (!current()) return load();
      this.stats.misses++;
      const result = await load();
      if (
        current() &&
        client.status === 'ready'
      ) {
        try {
          const serialized = JSON.stringify(result);
          // Keep large or unavailable payloads out of the shared memory budget.
          if (
            serialized !== undefined &&
            Buffer.byteLength(serialized) <= 1024 * 1024
          ) {
            const ttl = Math.max(1, Math.min(300, Math.floor(ttlSeconds)));
            await client.set(cacheKey, serialized, 'EX', ttl);
            this.stats.writes++;
          } else {
            this.oversized++;
          }
        } catch (error) {
          this.recordError('write', error);
        }
      }
      return result;
    })();
    this.inFlight.set(cacheKey, pending);
    try {
      return await pending;
    } finally {
      this.inFlight.delete(cacheKey);
    }
  }

  private recordError(operation: 'read' | 'write', error: unknown) {
    this.stats.errors++;
    if (operation === 'read') this.readErrors++;
    else this.writeErrors++;
    const timeout = error instanceof Error && /timed?\s*out|timeout/i.test(error.message);
    if (timeout) this.timeouts++;
    this.warn();
  }

  private warn() {
    const now = Date.now();
    if (now - this.lastWarning >= 30000) {
      this.lastWarning = now;
      this.logger.warn(
        'Redis cache temporarily unavailable; using PostgreSQL.',
      );
    }
  }
}
