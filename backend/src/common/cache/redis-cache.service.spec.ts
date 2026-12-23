import { RedisCacheService } from './redis-cache.service';

describe('Redis read cache', () => {
  const original = process.env.REDIS_CACHE_ENABLED;
  afterEach(() => {
    if (original === undefined) delete process.env.REDIS_CACHE_ENABLED;
    else process.env.REDIS_CACHE_ENABLED = original;
  });
  const setup = (enabled = true) => {
    process.env.REDIS_CACHE_ENABLED = String(enabled);
    const service = new RedisCacheService();
    const store = new Map<string, string>();
    const client = {
      status: 'ready',
      get: jest.fn(async (key: string) => store.get(key) ?? null),
      set: jest.fn(async (key: string, value: string) => {
        store.set(key, value);
      }),
    };
    (service as any).client = client;
    return { service, client, store };
  };
  it('does not use Redis when disabled or disconnected', async () => {
    const { service, client } = setup(false);
    expect(await service.remember('s', 'k', 30, async () => [1])).toEqual([1]);
    expect(client.get).not.toHaveBeenCalled();
    const next = setup();
    next.client.status = 'reconnecting';
    expect(await next.service.remember('s', 'k', 30, async () => [2])).toEqual([
      2,
    ]);
    expect(next.client.get).not.toHaveBeenCalled();
  });
  it('isolates project keys and caches repeated reads', async () => {
    const { service } = setup();
    const load = jest.fn(async () => ['a']);
    expect(await service.remember('project:1', 'steps', 30, load)).toEqual([
      'a',
    ]);
    expect(await service.remember('project:1', 'steps', 30, load)).toEqual([
      'a',
    ]);
    expect(
      await service.remember('project:2', 'steps', 30, async () => ['b']),
    ).toEqual(['b']);
    expect(load).toHaveBeenCalledTimes(1);
    expect(service.getStatus()).toMatchObject({
      hits: 1,
      misses: 2,
      writes: 2,
    });
  });
  it('invalidates even when Redis is unavailable at write time', async () => {
    const { service, client } = setup();
    await service.remember('p', 'steps', 30, async () => ['old']);
    client.status = 'reconnecting';
    service.invalidate('p');
    client.status = 'ready';
    expect(
      await service.remember('p', 'steps', 30, async () => ['new']),
    ).toEqual(['new']);
  });
  it('deduplicates concurrent fills without resurrecting an invalidated value', async () => {
    const { service, client } = setup();
    let done: (v: string) => void = () => {};
    const load = jest.fn(
      () =>
        new Promise<string>((resolve) => {
          done = resolve;
        }),
    );
    const one = service.remember('p', 'k', 30, load);
    const two = service.remember('p', 'k', 30, load);
    await Promise.resolve();
    expect(load).toHaveBeenCalledTimes(1);
    expect(client.get).toHaveBeenCalledTimes(1);
    service.invalidateAll();
    done('old');
    expect(await Promise.all([one, two])).toEqual(['old', 'old']);
    expect(client.set).not.toHaveBeenCalled();
    expect(await service.remember('p', 'k', 30, async () => 'new')).toBe('new');
  });
  it('falls back on cache read/write failures and does not swallow DB errors', async () => {
    const { service, client } = setup();
    client.get.mockRejectedValueOnce(new Error('offline'));
    client.set.mockRejectedValueOnce(new Error('offline'));
    expect(await service.remember('p', 'k', 30, async () => [1])).toEqual([1]);
    expect(service.getStatus().errors).toBe(2);
    await expect(
      service.remember('p', 'k', 30, async () => {
        throw new Error('db failed');
      }),
    ).rejects.toThrow('db failed');
  });
  it('isolates feature flags and project inputs and invalidates all read models', async () => {
    const previous = process.env.REDIS_CACHE_PLANNING;
    try {
      const { service, client } = setup();
      process.env.REDIS_CACHE_PLANNING = 'false';
      expect(await service.read('planning', 'stats', 1, 15, async () => 'live')).toBe('live');
      expect(client.get).not.toHaveBeenCalled();
      process.env.REDIS_CACHE_PLANNING = 'true';
      expect(await service.read('planning', 'stats', 1, 15, async () => 'old')).toBe('old');
      expect(await service.read('planning', 'stats', 2, 15, async () => 'other')).toBe('other');
      service.invalidateAll();
      expect(await service.read('planning', 'stats', 1, 15, async () => 'new')).toBe('new');
      expect(service.getStatus().invalidations).toBe(1);
    } finally {
      if (previous === undefined) delete process.env.REDIS_CACHE_PLANNING;
      else process.env.REDIS_CACHE_PLANNING = previous;
    }
  });
  it('coalesces live reads only while pending, and never joins an older revision', async () => {
    const previous = process.env.SETU_COALESCE_READS;
    process.env.SETU_COALESCE_READS = 'true';
    try {
      const { service, client } = setup();
      let finish!: (value: string) => void;
      const load = jest.fn(() => new Promise<string>(resolve => { finish = resolve; }));
      const first = service.liveRead('schedule', 7, load);
      const second = service.liveRead('schedule', 7, load);
      await Promise.resolve();
      expect(load).toHaveBeenCalledTimes(1);
      service.invalidateAll();
      expect(await service.liveRead('schedule', 7, async () => 'new')).toBe('new');
      finish('old');
      expect(await Promise.all([first, second])).toEqual(['old', 'old']);
      expect(await service.liveRead('schedule', 7, async () => 'fresh')).toBe('fresh');
      expect(client.get).not.toHaveBeenCalled();
      expect(client.set).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.SETU_COALESCE_READS;
      else process.env.SETU_COALESCE_READS = previous;
    }
  });
  it('classifies Redis command timeouts without exposing errors or blocking SQL fallback', async () => {
    const { service, client } = setup();
    client.get.mockRejectedValueOnce(new Error('Command timed out'));
    client.set.mockRejectedValueOnce(new Error('offline'));
    expect(await service.remember('p', 'k', 30, async () => [1])).toEqual([1]);
    expect(service.getStatus()).toMatchObject({ errors: 2, readErrors: 1, writeErrors: 1, timeouts: 1 });
  });
});
