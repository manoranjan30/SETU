import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { DataSource } from 'typeorm';

type PoolCounts = { total: number; idle: number; waiting: number; max: number | null };
type RequestStats = { count: number; errors: number; totalMs: number; maxMs: number };

@Injectable()
export class RuntimePerformanceService implements OnModuleInit, OnModuleDestroy {
  private readonly enabled = process.env.SETU_PERFORMANCE_MONITOR === 'true';
  private readonly logger = new Logger(RuntimePerformanceService.name);
  private readonly histogram = monitorEventLoopDelay({ resolution: 20 });
  private previousUtilization = performance.eventLoopUtilization();
  private timer?: NodeJS.Timeout;
  private ticks = 0;
  private inFlight = 0;
  private peakInFlight = 0;
  private peakWaiting = 0;
  private peakBusy = 0;
  private routes = new Map<string, RequestStats>();
  private lastWindow: Record<string, unknown> | null = null;

  constructor(private readonly db: DataSource) {}

  onModuleInit() {
    if (!this.enabled) return;
    this.histogram.enable();
    this.timer = setInterval(() => this.sample(), 1000);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.histogram.disable();
  }

  private pool(): PoolCounts | null {
    // TypeORM PostgreSQL driver 0.3.x exposes the pg Pool as master.
    const p = (this.db.driver as { master?: any }).master;
    if (!p || ![p.totalCount, p.idleCount, p.waitingCount].every(Number.isFinite)) return null;
    return { total: p.totalCount, idle: p.idleCount, waiting: p.waitingCount, max: Number.isFinite(p.options?.max) ? p.options.max : null };
  }

  begin() {
    if (!this.enabled) return undefined;
    const started = performance.now();
    this.inFlight++;
    this.peakInFlight = Math.max(this.peakInFlight, this.inFlight);
    let finished = false;
    return (method: string, route: string, status: number) => {
      if (finished) return;
      finished = true;
      this.inFlight--;
      // Only route templates, never raw query strings, credentials or user ids.
      const key = method + ' ' + route;
      if (!this.routes.has(key) && this.routes.size >= 128) return;
      const stats = this.routes.get(key) || { count: 0, errors: 0, totalMs: 0, maxMs: 0 };
      const elapsed = performance.now() - started;
      stats.count++;
      if (status >= 500 || status === 0) stats.errors++;
      stats.totalMs += elapsed;
      stats.maxMs = Math.max(stats.maxMs, elapsed);
      this.routes.set(key, stats);
    };
  }

  getStatus() {
    return {
      enabled: this.enabled,
      ...(this.enabled ? {
        pool: this.pool(),
        requestsInFlight: this.inFlight,
        lastWindow: this.lastWindow,
      } : {}),
    };
  }

  private sample() {
    const pool = this.pool();
    if (pool) {
      this.peakWaiting = Math.max(this.peakWaiting, pool.waiting);
      this.peakBusy = Math.max(this.peakBusy, pool.total - pool.idle);
    }
    if (++this.ticks < 10) return;
    this.ticks = 0;
    const now = performance.eventLoopUtilization();
    const utilization = performance.eventLoopUtilization(now, this.previousUtilization);
    this.previousUtilization = now;
    const ms = (ns: number) => Math.round(ns / 1e6 * 100) / 100;
    this.lastWindow = {
      timestamp: new Date().toISOString(),
      seconds: Math.round((utilization.active + utilization.idle) / 1000 * 10) / 10,
      eventLoopP95Ms: ms(this.histogram.percentile(95)),
      eventLoopP99Ms: ms(this.histogram.percentile(99)),
      eventLoopMaxMs: ms(this.histogram.max),
      eventLoopUtilizationPct: Math.round(utilization.utilization * 10000) / 100,
      poolPeakWaiting: this.peakWaiting,
      poolPeakBusy: this.peakBusy,
      peakRequestsInFlight: this.peakInFlight,
      completedRequests: [...this.routes.values()].reduce((sum, row) => sum + row.count, 0),
      rssMiB: Math.round(process.memoryUsage().rss / 1048576),
      heapUsedMiB: Math.round(process.memoryUsage().heapUsed / 1048576),
    };
    const slowRoutes = [...this.routes.entries()].map(([route, stats]) => ({
      route, count: stats.count, errors: stats.errors,
      avgMs: Math.round(stats.totalMs / stats.count), maxMs: Math.round(stats.maxMs),
    })).sort((a, b) => b.avgMs - a.avgMs).slice(0, 8);
    if (slowRoutes.length || this.inFlight || this.peakWaiting) {
      this.logger.log(JSON.stringify({ ...this.lastWindow, pool, slowRoutes }));
    }
    this.histogram.reset();
    this.routes.clear();
    this.peakWaiting = 0;
    this.peakBusy = 0;
    this.peakInFlight = this.inFlight;
  }
}
