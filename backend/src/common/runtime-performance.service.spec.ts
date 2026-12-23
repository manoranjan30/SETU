import { RuntimePerformanceService } from './runtime-performance.service';

describe('Runtime performance telemetry', () => {
  const original = process.env.SETU_PERFORMANCE_MONITOR;
  afterEach(() => {
    if (original === undefined) delete process.env.SETU_PERFORMANCE_MONITOR;
    else process.env.SETU_PERFORMANCE_MONITOR = original;
  });
  it('is disabled by default and observes the actual pool without acquiring a connection', () => {
    process.env.SETU_PERFORMANCE_MONITOR = 'false';
    expect(new RuntimePerformanceService({} as any).getStatus()).toEqual({ enabled: false });
    process.env.SETU_PERFORMANCE_MONITOR = 'true';
    const monitor = new RuntimePerformanceService({ driver: { master: {
      totalCount: 15, idleCount: 3, waitingCount: 2, options: { max: 15 },
    } } } as any);
    const done = monitor.begin()!;
    expect(monitor.getStatus()).toMatchObject({ pool: { total: 15, idle: 3, waiting: 2, max: 15 }, requestsInFlight: 1 });
    done('GET', '/api/example/:id', 200);
    done('GET', '/api/example/:id', 200);
    expect(monitor.getStatus().requestsInFlight).toBe(0);
    expect((monitor as any).routes.get('GET /api/example/:id').count).toBe(1);
  });
});
