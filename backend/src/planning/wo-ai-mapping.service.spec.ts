import { BadRequestException } from '@nestjs/common';
import { WoAiMappingService } from './wo-ai-mapping.service';
import { AiProviderError } from '../ai-insights/providers/ai-provider-error';

describe('WO AI review boundary', () => {
  const location = { tower: 'A', floor: '1', towerKey: '1', floorKey: '11' };
  const source = {
    id: 1,
    description: 'Steel reinforcement',
    boq: 'Rebar',
    measurement: 'Slab',
    path: 'A/1',
    location,
    remaining: 10,
    mapped: 0,
    uom: 'kg',
    eligible: true,
    existing: [],
  };
  const candidate = {
    id: 2,
    name: 'Slab reinforcement',
    code: 'A2',
    path: 'A/1',
    location,
  };
  function setup(configOverrides: Record<string, unknown> = {}) {
    const complete = jest.fn().mockResolvedValue({
      text: JSON.stringify({
        rows: [{ id: 1, activityId: 2, reason: 'Same floor and scope' }],
      }),
      modelUsed: 'test',
      tokensUsed: 120,
    });
    const jobs = {
      get: jest.fn().mockResolvedValue({ enabled: true, maxRows: 2 }),
      provider: jest.fn().mockResolvedValue({
        provider: { complete },
        config: { model: 'test', maxTokens: 1000, ...configOverrides },
        limits: {
          maxRows: 2,
          maxCandidates: 3,
          maxInputChars: 10000,
          maxOutputTokens: 200,
        },
      }),
    };
    const queue = new Map<number, any>();
    const db = {
      transaction: jest.fn(),
      manager: { findBy: jest.fn(async () => [...queue.values()]) },
      getRepository: jest.fn(() => ({
        upsert: jest.fn(async (rows) => {
          for (const row of rows) queue.set(row.workOrderItemId, row);
        }),
      })),
    };
    const service = new WoAiMappingService(db as any, jobs as any, {} as any);
    jest.spyOn(service as any, 'access').mockResolvedValue(undefined);
    const context = jest
      .spyOn(service as any, 'context')
      .mockResolvedValue({ sources: [source], candidates: [candidate] });
    return { service, complete, context, db, queue, jobs };
  }
  it('saves verified tower quantities on the selected floor only and rejects stale retries', async () => {
    const { service, context, db } = setup();
    const tower = { ...source, location: { ...location, floor: null, floorKey: null, towerWide: true } };
    const target = { ...candidate, location: { ...location, unitKey: '101' } };
    const manager = {
      getRepository: () => ({ createQueryBuilder: () => ({
        where() { return this; }, orderBy() { return this; }, setLock() { return this; }, getMany: async () => [],
      }) }),
      create: (_entity, data) => data,
      save: jest.fn(async data => ({ ...data, id: 8 })),
      delete: jest.fn(),
    };
    db.transaction.mockImplementation(fn => fn(manager));
    (service as any).planning.updateActivityFinancials = jest.fn();
    context.mockResolvedValue({ sources: [tower], candidates: [target],
      itemMap: new Map([[1, { id: 1, workOrder: { id: 10 } }]]),
      activityById: new Map([[2, { projectId: 11 }]]) });
    const row = { workOrderItemId: 1, activityId: 2, quantity: 4, expectedRemaining: 10,
      expectedPath: target.path, expectedLocation: JSON.stringify(target.location),
      expectedSource: JSON.stringify([tower.description, tower.path, tower.boq, tower.measurement, tower.uom, tower.location]),
      verified: true, reason: 'Drawing 3D-01' };
    const confirm = (data: typeof row) => service.confirm(7, { id: 1 }, [data]);
    await expect(confirm({ ...row, quantity: 11 })).rejects.toThrow(BadRequestException);
    await expect(confirm({ ...row, verified: false })).rejects.toThrow(BadRequestException);
    await expect(confirm({ ...row, expectedPath: 'old schedule' })).rejects.toThrow(BadRequestException);
    await expect(service.confirm(7, { id: 1 }, [row, { ...row, workOrderItemId: 2 }])).rejects.toThrow(BadRequestException);
    await expect(confirm(row)).resolves.toEqual({ created: 1, ids: [8] });
    expect(manager.save).toHaveBeenCalledWith(expect.objectContaining({ executionEpsNodeId: 101, plannedQuantity: 4 }));
    tower.remaining = 6;
    await expect(confirm(row)).rejects.toThrow(BadRequestException);
    expect(manager.save).toHaveBeenCalledTimes(1);
    tower.remaining = 10;
    context.mockResolvedValue({ sources: [tower, { ...tower, id: 2 }], candidates: [target],
      itemMap: new Map([1, 2].map(id => [id, { id, workOrder: { id: 10 } }])),
      activityById: new Map([[2, { projectId: 11 }]]) });
    const second = { ...row, workOrderItemId: 2 };
    await expect(service.confirm(7, { id: 1 }, [row, { ...second, verified: false }])).rejects.toThrow(BadRequestException);
    await expect(service.confirm(7, { id: 1 }, [row, second])).resolves.toMatchObject({ created: 2 });
  });
  it('returns a bounded proposal without writing a mapping', async () => {
    const { service, complete, db } = setup();
    const result = await service.suggest(7, { id: 1 }, [1]);
    expect(result.rows[0].activityId).toBe(2);
    expect(result.tokens).toBe(120);
    expect(complete.mock.calls[0][0].maxTokens).toBe(200);
    expect(db.transaction).not.toHaveBeenCalled();
  });
  it('requests a scope recommendation but never offers cross-floor targets', async () => {
    const { service, complete, context } = setup();
    context.mockResolvedValue({
      sources: [source],
      candidates: [
        {
          ...candidate,
          location: { ...location, floor: '10', floorKey: '110' },
        },
      ],
    });
    const result = await service.suggest(7, { id: 1 }, [1]);
    expect(result.rows[0].activityId).toBeNull();
    expect(
      JSON.parse(complete.mock.calls[0][0].userPrompt)[0].candidates,
    ).toEqual([]);
  });
  it('rejects oversized requests before inference', async () => {
    const { service, complete } = setup();
    await expect(service.suggest(7, { id: 1 }, [1, 2, 3])).rejects.toThrow(
      BadRequestException,
    );
    expect(complete).not.toHaveBeenCalled();
  });
  it('exposes provider billing failures with a trace and no writes', async () => {
    const { service, complete, db } = setup();
    complete.mockRejectedValue(new AiProviderError(402, 'HTTP_ERROR'));
    await expect(service.suggest(7, { id: 1 }, [1])).rejects.toThrow(
      /credits or budget/,
    );
    expect(db.transaction).not.toHaveBeenCalled();
  });
  it('requests reasoning off for DeepSeek 1214 without increasing the configured budget', async () => {
    const { service, complete, db } = setup({
      provider: 'openrouter',
      model: 'deepseek/deepseek-v4.1-flash-1214',
    });
    const result = await service.suggest(7, { id: 1 }, [1]);
    expect(complete).toHaveBeenCalledWith(
      expect.objectContaining({
        reasoningEffort: 'none',
        maxTokens: 200,
        strictJson: true,
      }),
    );
    expect(result.rows[0].activityId).toBe(2);
    expect(result.trace.find((e) => e.stage === 'MODEL')?.message).toContain(
      'reasoning none',
    );
    expect(db.transaction).not.toHaveBeenCalled();
  });
  it('reports reasoning-only exhaustion specifically and never retries or writes', async () => {
    const { service, complete, db } = setup({
      provider: 'openrouter',
      model: 'deepseek/deepseek-v4.1-flash-1214',
    });
    complete.mockResolvedValue({
      text: '',
      modelUsed: 'deepseek/deepseek-v4.1-flash-1214',
      finishReason: 'length',
      outputTokens: 200,
      reasoningTokens: 200,
      tokensUsed: 400,
    });
    await expect(service.suggest(7, { id: 1 }, [1])).rejects.toThrow(
      /entire 200-token output budget on reasoning/,
    );
    expect(complete).toHaveBeenCalledTimes(1);
    expect(db.transaction).not.toHaveBeenCalled();
  });
  it('distinguishes truncated visible JSON from reasoning-only exhaustion', async () => {
    const { service, complete, db } = setup();
    complete.mockResolvedValue({
      text: '{"rows":[',
      modelUsed: 'test',
      finishReason: 'length',
      outputTokens: 200,
      reasoningTokens: 0,
    });
    await expect(service.suggest(7, { id: 1 }, [1])).rejects.toThrow(
      /Increase both model Max Tokens and WO Mapping Output Token Cap/,
    );
    expect(complete).toHaveBeenCalledTimes(1);
    expect(db.transaction).not.toHaveBeenCalled();
  });
  it('defers abstentions persistently and never sends them to the provider a second time', async () => {
    const { service, complete, queue } = setup();
    complete.mockResolvedValue({
      text: JSON.stringify({
        rows: [{ id: 1, activityId: null, reason: 'Ambiguous scope' }],
      }),
      modelUsed: 'test',
      tokensUsed: 20,
    });
    await service.suggest(7, { id: 1 }, [1]);
    expect(queue.get(1)).toMatchObject({
      status: 'DEFERRED',
      reason: 'Ambiguous scope',
      projectId: 7,
    });
    const result = await service.suggest(7, { id: 2 }, [1]);
    expect(result.tokens).toBe(0);
    expect(result.rows[0].activityId).toBeNull();
    expect(complete).toHaveBeenCalledTimes(1);
  });
  it('retains proposed results without repeating a paid request', async () => {
    const { service, complete, queue } = setup();
    await service.suggest(7, { id: 1 }, [1]);
    expect(queue.get(1).status).toBe('PROPOSED');
    const result = await service.suggest(7, { id: 2 }, [1]);
    expect(result.rows[0].activityId).toBe(2);
    expect(complete).toHaveBeenCalledTimes(1);
  });
  it('uses a verified cross-tower example without calling AI', async () => {
    const { service, complete, context, db } = setup();
    const b = { tower: 'B', floor: '1', towerKey: '2', floorKey: '21' };
    context.mockResolvedValue({
      sources: [
        source,
        {
          ...source,
          id: 3,
          location: b,
          path: 'B/1',
          remaining: 0,
          existing: [{ activityId: 4, quantity: 10 }],
        },
      ],
      candidates: [
        candidate,
        { ...candidate, id: 4, location: b, path: 'B/1' },
      ],
    });
    const result = await service.suggest(7, { id: 1 }, [1]);
    expect(result.rows[0]).toMatchObject({ activityId: 2, origin: 'LEARNED' });
    expect(complete).not.toHaveBeenCalled();
    expect(db.transaction).not.toHaveBeenCalled();
  });
  it('keeps rows that do not fit the current output budget in the new queue', async () => {
    const { service, complete, context, queue, jobs } = setup();
    jobs.provider.mockResolvedValue({
      provider: { complete },
      config: { model: 'test', maxTokens: 1000 },
      limits: {
        maxRows: 2,
        maxCandidates: 3,
        maxInputChars: 10000,
        maxOutputTokens: 100,
      },
    });
    context.mockResolvedValue({
      sources: [source, { ...source, id: 3 }],
      candidates: [candidate],
    });
    const result = await service.suggest(7, { id: 1 }, [1, 3]);
    expect(JSON.parse(complete.mock.calls[0][0].userPrompt)).toHaveLength(1);
    expect(queue.has(3)).toBe(false);
    expect(result.rows[1].reason).toContain('Remains in the new queue');
  });
  it('rechecks deferred rows against new saved links without sending them to AI', async () => {
    const { service, complete, context, queue } = setup();
    queue.set(1, {
      workOrderItemId: 1,
      status: 'DEFERRED',
      activityId: null,
      reason: 'Ambiguous',
      origin: 'AI',
    });
    const b = { tower: 'B', floor: '1', towerKey: '2', floorKey: '21' };
    context.mockResolvedValue({
      sources: [
        source,
        {
          ...source,
          id: 3,
          location: b,
          path: 'B/1',
          remaining: 0,
          existing: [{ activityId: 4, quantity: 10 }],
        },
      ],
      candidates: [
        candidate,
        { ...candidate, id: 4, location: b, path: 'B/1' },
      ],
    });
    const result = await service.suggest(7, { id: 1 }, [1]);
    expect(result.rows[0]).toMatchObject({ activityId: 2, origin: 'LEARNED' });
    expect(queue.get(1).status).toBe('PROPOSED');
    expect(complete).not.toHaveBeenCalled();
  });
  it('persists a missing activity scope recommendation without creating a link', async () => {
    const { service, complete, context, queue, db } = setup();
    context.mockResolvedValue({ sources: [source], candidates: [] });
    complete.mockResolvedValue({
      text: JSON.stringify({
        rows: [
          {
            id: 1,
            activityId: null,
            reason: 'Missing schedule activity',
            recommendedScope: 'Slab rebar fixing',
          },
        ],
      }),
    });
    await service.suggest(7, { id: 1 }, [1]);
    expect(queue.get(1)).toMatchObject({
      status: 'PROPOSED',
      activityId: null,
      reason: expect.stringContaining('Slab rebar fixing'),
    });
    expect(db.transaction).not.toHaveBeenCalled();
  });
  it('resolves a scope-only answer to a real local schedule target', async () => {
    const { service, complete, queue } = setup();
    complete.mockResolvedValue({
      text: JSON.stringify({
        rows: [
          {
            id: 1,
            activityId: null,
            recommendedScope: 'Slab reinforcement',
            reason: 'Equivalent scope',
          },
        ],
      }),
    });
    await service.suggest(7, { id: 1 }, [1]);
    expect(queue.get(1)).toMatchObject({ status: 'PROPOSED', activityId: 2 });
  });
  it('repairs stored scope-only recommendations without paying the model again', async () => {
    const { service, complete, queue, db } = setup();
    queue.set(1, {
      projectId: 7,
      workOrderItemId: 1,
      status: 'PROPOSED',
      origin: 'AI',
      activityId: null,
      reason: 'Suggested scope: Slab reinforcement. Equivalent scope',
    });
    expect(
      (await service.resolveQueuedRecommendations(7, { id: 1 })).count,
    ).toBe(1);
    expect(queue.get(1).activityId).toBe(2);
    expect(complete).not.toHaveBeenCalled();
    expect(db.transaction).not.toHaveBeenCalled();
  });
  it('uses authorized foreign mappings as scope evidence, not foreign targets', async () => {
    const { service, complete, jobs, queue } = setup();
    jobs.provider.mockResolvedValue({
      provider: { complete },
      config: { model: 'test', maxTokens: 1000 },
      limits: {
        maxRows: 2,
        maxCandidates: 3,
        maxInputChars: 10000,
        maxOutputTokens: 200,
        useProjectReferences: true,
      },
    });
    jest.spyOn(service as any, 'referenceContexts').mockResolvedValue([
      {
        sources: [
          {
            ...source,
            id: 999,
            remaining: 0,
            existing: [{ activityId: 888, quantity: 10 }],
          },
        ],
        candidates: [{ ...candidate, id: 888 }],
      },
    ]);
    await service.suggest(7, { id: 1 }, [1]);
    const row = JSON.parse(complete.mock.calls[0][0].userPrompt)[0];
    expect(row.references).toHaveLength(1);
    expect(row.candidates.map((c) => c[0])).toEqual([2]);
    expect(queue.get(1)).toMatchObject({ origin: 'REFERENCE', activityId: 2 });
  });
  it('scans an entire selected block without AI requests or mapping writes', async () => {
    const { service, complete, context, db, queue } = setup();
    const a = { ...location, blockKey: 'a' };
    const b = {
      tower: 'B',
      floor: '1',
      towerKey: '2',
      floorKey: '21',
      blockKey: 'b',
    };
    context.mockResolvedValue({
      sources: [
        { ...source, location: a },
        {
          ...source,
          id: 3,
          location: b,
          path: 'B/1',
          remaining: 0,
          existing: [{ activityId: 4, quantity: 10 }],
        },
      ],
      candidates: [
        { ...candidate, location: a },
        { ...candidate, id: 4, location: b, path: 'B/1' },
      ],
    });
    expect(
      (await service.discoverConfident(7, { id: 1 }, { blockKey: 'b' })).count,
    ).toBe(0);
    expect(
      (await service.discoverConfident(7, { id: 1 }, { blockKey: 'a' })).count,
    ).toBe(1);
    expect(queue.get(1)).toMatchObject({ origin: 'LEARNED', activityId: 2 });
    expect(complete).not.toHaveBeenCalled();
    expect(db.transaction).not.toHaveBeenCalled();
  });

  describe('automatic tower runs', () => {
    const scope = { blockKey: 'a', towerKey: '1', floorKey: '11' };
    const a = { ...location, blockKey: 'a', block: 'Block A' };
    const waitFor = async (service: WoAiMappingService, state: string) => {
      for (let i = 0; i < 100; i++) {
        const run = await service.blockRunStatus(7, { id: 1 });
        if (run?.state === state) return run;
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      throw new Error(`Run did not reach ${state}`);
    };
    it('resolves a tower-wide parent by unique WBS scope without crossing towers', async () => {
      const { service, context, queue, complete } = setup();
      const tower = { ...a, towerWide: true, floor: null, floorKey: null };
      const foundation = { ...candidate, name: 'Foundation', path: 'Structure / Sub Structure Works', location: tower };
      context.mockResolvedValue({
        sources: [{ ...source, location: tower, description: 'PCC & Plum Concrete' }],
        candidates: [foundation, { ...foundation, id: 3, location: { ...tower, towerKey: '2' } }],
      });
      queue.set(1, { workOrderItemId: 1, status: 'PROPOSED', activityId: null, reason: 'PCC' });
      complete.mockResolvedValueOnce({ text: JSON.stringify({ rows: [
        { id: 1, activityId: 2, reason: 'Check foundation scope' },
      ] }) });
      await service.startBlockRun(7, { id: 1 }, { ...scope, floorKey: '', retryIds: [1], parentSearch: true });
      await waitFor(service, 'COMPLETED');
      expect(JSON.parse(complete.mock.calls[0][0].userPrompt).activities.map(c => c[0])).toEqual([2]);
      expect(queue.get(1).activityId).toBe(2);
    });
    it('keeps rejected parent results unresolved without displaying rejected candidates', async () => {
      const { service, context, queue, complete } = setup();
      context.mockResolvedValue({
        sources: [{ ...source, location: a, description: 'Bore packing' }],
        candidates: [2, 3].map(id => ({ ...candidate, id, location: a, name: '1st floor', path: 'Waterproofing' })),
      });
      queue.set(1, { workOrderItemId: 1, status: 'PROPOSED', activityId: null, reason: 'Missing activity' });
      complete.mockResolvedValueOnce({ text: JSON.stringify({ rows: [{ id: 1, activityId: null, reason: 'Check scope' }] }) });
      await service.startBlockRun(7, { id: 1 }, { ...scope, retryIds: [1], parentSearch: true });
      expect(await waitFor(service, 'COMPLETED')).toMatchObject({ recommendations: 0, scopeOnly: 1, noCandidates: 0, noTarget: 1 });
      expect(queue.get(1)).toMatchObject({ status: 'PROPOSED', activityId: null });
      expect(queue.get(1).reason).not.toContain('Candidates:');
    });
    it('shows live review options for an unresolved item without writing a recommendation', async () => {
      const { service, context, queue, jobs, complete } = setup();
      jobs.get.mockResolvedValue({ maxCandidates: 20 });
      Object.assign(jobs, { status: jest.fn().mockResolvedValue({ ready: true }) });
      context.mockResolvedValue({
        sources: [{ ...source, location: a, description: 'First Floor', boq: '3C / Kitchen Granite Platform' }],
        candidates: [
          { ...candidate, location: a, name: '1st floor', path: 'Kitchen fit out' },
          { ...candidate, id: 3, location: a, name: '1st floor', path: 'Kitchen pipe works' },
          { ...candidate, id: 4, location: { ...a, floorKey: '12' }, name: '2nd floor', path: 'Kitchen fit out' },
        ],
      });
      queue.set(1, { workOrderItemId: 1, status: 'PROPOSED', activityId: null, reason: 'Missing platform' });
      const result = await service.catalog(7, { id: 1 });
      expect(result.sources[0].reviewOptions).toEqual([2]);
      expect(queue.get(1).activityId).toBeNull();
      expect(complete).not.toHaveBeenCalled();
    });
    it('sends the executable kitchen package to the router and records its recommendation', async () => {
      const { service, context, queue, complete } = setup();
      context.mockResolvedValue({
        sources: [{ ...source, location: a, description: 'First Floor', boq: '3C / Kitchen Granite Platform' }],
        candidates: [
          { ...candidate, location: a, name: '1st floor', path: 'Kitchen fit out' },
          { ...candidate, id: 3, location: a, name: '1st floor', path: 'Kitchen pipe works' },
        ],
      });
      queue.set(1, { workOrderItemId: 1, status: 'PROPOSED', activityId: null, reason: 'Missing platform' });
      await service.startBlockRun(7, { id: 1 }, { ...scope, retryIds: [1], parentSearch: true });
      expect(await waitFor(service, 'COMPLETED')).toMatchObject({ recommendations: 1, scopeOnly: 0 });
      expect(JSON.parse(complete.mock.calls[0][0].userPrompt).activities.map(c => c[0])).toEqual([2, 3]);
      expect(queue.get(1).activityId).toBe(2);
    });
    it('sends every in-scope WBS across requests beyond the normal shortlist cap', async () => {
      const { service, context, queue, complete } = setup();
      const candidates = Array.from({ length: 100 }, (_, i) => ({
        ...candidate, id: i + 2, location: a, name: '1st floor',
        path: 'Tower A / Internal finishes / ' + 'Detail '.repeat(12) + i,
      }));
      context.mockResolvedValue({
        sources: [{ ...source, location: a, description: 'Specialist installation' }],
        candidates: [...candidates, { ...candidate, id: 102, location: { ...a, floorKey: '12' } }],
      });
      queue.set(1, { workOrderItemId: 1, status: 'PROPOSED', activityId: null, reason: 'Missing' });
      const seen = new Set<number>();
      complete.mockImplementation(async ({ userPrompt, systemPrompt }) => {
        expect(userPrompt.length + systemPrompt.length).toBeLessThanOrEqual(10000);
        const { activities } = JSON.parse(userPrompt);
        for (const [id, , path] of activities) {
          expect(path).toBe(candidates[id - 2].path);
          seen.add(id);
        }
        return { text: JSON.stringify({ rows: [{ id: 1, activityId: activities.at(-1)[0], reason: 'Review assembly' }] }) };
      });
      await service.startBlockRun(7, { id: 1 }, { ...scope, retryIds: [1], parentSearch: true });
      await waitFor(service, 'COMPLETED');
      expect(seen).toEqual(new Set(candidates.map(c => c.id)));
      expect(complete.mock.calls.length).toBeGreaterThan(1);
      expect(queue.get(1)).toMatchObject({ activityId: 101, status: 'PROPOSED' });
    });
    it('respects a null model decision even for a unique package', async () => {
      const { service, context, queue, complete } = setup();
      context.mockResolvedValue({
        sources: [{ ...source, location: a, description: 'Skirting' }],
        candidates: [{ ...candidate, location: a, name: 'Floor finishes' }],
      });
      queue.set(1, { workOrderItemId: 1, status: 'PROPOSED', activityId: null, reason: 'Missing skirting' });
      complete.mockResolvedValueOnce({ text: JSON.stringify({ rows: [{ id: 1, activityId: null, reason: 'Scope needs verification' }] }) });
      await service.startBlockRun(7, { id: 1 }, { ...scope, retryIds: [1], parentSearch: true });
      const run = await waitFor(service, 'COMPLETED');
      expect(run.recommendations).toBe(0);
      expect(queue.get(1)).toMatchObject({ activityId: null, status: 'PROPOSED' });
      expect(complete.mock.calls[0][0].systemPrompt).toContain('planning engineer mode');
    });
    it('asks the router for a parent using only same-floor candidates', async () => {
      const { service, context, queue, complete } = setup();
      context.mockResolvedValue({
        sources: [{ ...source, location: a, description: 'Bore packing' }],
        candidates: [
          { ...candidate, location: a, name: '1st floor', path: 'Waterproofing' },
          { ...candidate, id: 3, location: { ...a, floorKey: '12' } },
        ],
      });
      queue.set(1, { workOrderItemId: 1, status: 'PROPOSED', activityId: null, reason: 'Bore packing' });
      await service.startBlockRun(7, { id: 1 }, { ...scope, retryIds: [1], parentSearch: true });
      await waitFor(service, 'COMPLETED');
      const request = complete.mock.calls[0][0];
      expect(request.systemPrompt).toContain('Parent search');
      expect(JSON.parse(request.userPrompt).activities.map(c => c[0])).toEqual([2]);
      expect(queue.get(1).reason).toMatch(/^Parent suggestion:/);
      expect(queue.get(1).activityId).toBe(2);
    });
    it('retries only selected unresolved items without clearing their old results on failure', async () => {
      const { service, context, queue, complete } = setup();
      const row = { ...source, location: a, workOrder: 'WO1' };
      context.mockResolvedValue({
        sources: [row, { ...row, id: 2 }, { ...row, id: 3 }, { ...row, id: 4 },
          { ...row, id: 5, mapped: 2, existing: [{ activityId: 2, quantity: 2 }] },
          { ...row, id: 6, location: { ...a, floorKey: '12' } },
          { ...row, id: 7, location: { ...a, towerKey: '2' } },
          { ...row, id: 8, workOrder: 'WO2' }],
        candidates: [{ ...candidate, location: a }],
      });
      for (const id of [1, 2, 3, 4, 5, 6, 7, 8]) queue.set(id, {
        workOrderItemId: id, status: id === 1 || id === 4 ? 'PROPOSED' : 'DEFERRED',
        activityId: id === 4 ? 2 : null, reason: 'old',
      });
      const start = (retryIds: number[]) => service.startBlockRun(7, { id: 1 }, { ...scope, workOrder: 'WO1', retryIds });
      for (const id of [4, 5, 6, 7, 8]) await expect(start([id])).rejects.toThrow(BadRequestException);
      complete.mockRejectedValueOnce(new Error('Provider down'));
      const run = await start([1, 2]);
      await waitFor(service, 'FAILED');
      expect(JSON.parse(complete.mock.calls[0][0].userPrompt).map(r => r.id)).toEqual([1, 2]);
      expect(queue.get(1).reason).toBe('old');
      expect(queue.get(2).reason).toBe('old');
      complete.mockResolvedValueOnce({ text: JSON.stringify({ rows: [1, 2].map(id => ({ id, activityId: 2, reason: 'matched' })) }) });
      await service.controlBlockRun(7, { id: 1 }, run.id, 'resume');
      await waitFor(service, 'COMPLETED');
      expect(queue.get(1).activityId).toBe(2);
      expect(queue.get(2).activityId).toBe(2);
      expect(queue.get(3).reason).toBe('old');
    });
    it('processes only eligible new block rows and carries budget-overflow rows into the next batch', async () => {
      const { service, context, queue, complete, jobs, db } = setup();
      context.mockResolvedValue({
        sources: [
          { ...source, location: a },
          { ...source, id: 3, location: a },
          { ...source, id: 4, location: a },
          { ...source, id: 5, location: a, eligible: false },
          { ...source, id: 6, location: { ...a, blockKey: 'b' } },
          { ...source, id: 7, location: { ...a, towerKey: '2' } },
          { ...source, id: 8, location: { ...a, floorKey: '12' } },
          { ...source, id: 9, location: a, mapped: 2, existing: [{ activityId: 2, quantity: 2 }] },
        ],
        candidates: [{ ...candidate, location: a }],
      });
      queue.set(4, { workOrderItemId: 4, status: 'DEFERRED', origin: 'AI' });
      jobs.provider.mockResolvedValue({
        provider: { complete },
        config: { model: 'test', maxTokens: 1000 },
        limits: {
          maxRows: 2,
          maxCandidates: 3,
          maxInputChars: 10000,
          maxOutputTokens: 100,
        },
      });
      complete.mockImplementation(async (req) => ({
        text: JSON.stringify({
          rows: JSON.parse(req.userPrompt).map((r) => ({
            id: r.id,
            activityId: 2,
            reason: 'match',
          })),
        }),
        tokensUsed: 30,
        inputTokens: 20,
        outputTokens: 10,
        reasoningTokens: 4,
        costUsd: 0.001,
      }));
      await service.startBlockRun(7, { id: 1 }, scope);
      const end = await waitFor(service, 'COMPLETED');
      expect(end).toMatchObject({
        total: 2,
        processed: 2,
        pending: 0,
        batches: 2,
        recommendations: 2,
        tokens: 60,
        inputTokens: 40,
        outputTokens: 20,
        reasoningTokens: 8,
        costUsd: 0.002,
        providerCalls: 2,
      });
      expect(
        complete.mock.calls.map((call) =>
          JSON.parse(call[0].userPrompt).map((r) => r.id),
        ),
      ).toEqual([[1], [3]]);
      expect(db.transaction).not.toHaveBeenCalled();
    });
    it('pauses after the current batch and resumes without repeating it', async () => {
      const { service, context, complete, jobs } = setup();
      jobs.get.mockResolvedValue({ enabled: true, maxRows: 1 });
      context.mockResolvedValue({
        sources: [
          { ...source, location: a },
          { ...source, id: 3, location: a },
        ],
        candidates: [{ ...candidate, location: a }],
      });
      let resolveFirst: (value: any) => void = () => {};
      let started: () => void = () => {};
      const entered = new Promise<void>((resolve) => {
        started = resolve;
      });
      complete.mockImplementationOnce(() => {
        started();
        return new Promise((resolve) => {
          resolveFirst = resolve;
        });
      });
      complete.mockResolvedValue({
        text: JSON.stringify({
          rows: [{ id: 3, activityId: 2, reason: 'match' }],
        }),
        tokensUsed: 20,
      });
      const run = await service.startBlockRun(7, { id: 1 }, scope);
      await entered;
      await expect(
        service.controlBlockRun(7, { id: 2 }, run.id, 'pause'),
      ).rejects.toThrow(/Only the user/);
      expect(
        (await service.controlBlockRun(7, { id: 1 }, run.id, 'pause')).state,
      ).toBe('PAUSING');
      resolveFirst({
        text: JSON.stringify({
          rows: [{ id: 1, activityId: 2, reason: 'match' }],
        }),
        tokensUsed: 10,
      });
      expect(await waitFor(service, 'PAUSED')).toMatchObject({
        processed: 1,
        pending: 1,
        tokens: 10,
      });
      expect(complete).toHaveBeenCalledTimes(1);
      await service.controlBlockRun(7, { id: 1 }, run.id, 'resume');
      expect(await waitFor(service, 'COMPLETED')).toMatchObject({
        processed: 2,
        pending: 0,
        tokens: 30,
      });
      expect(complete).toHaveBeenCalledTimes(2);
    });
    it('stops on a truncated response, accounts for usage, and requires explicit resume', async () => {
      const { service, context, complete } = setup();
      context.mockResolvedValue({
        sources: [{ ...source, location: a }],
        candidates: [{ ...candidate, location: a }],
      });
      complete.mockResolvedValueOnce({
        text: '',
        finishReason: 'length',
        tokensUsed: 200,
        outputTokens: 200,
        reasoningTokens: 200,
        costUsd: 0.002,
      });
      const run = await service.startBlockRun(7, { id: 1 }, scope);
      expect(await waitFor(service, 'FAILED')).toMatchObject({
        processed: 0,
        pending: 1,
        tokens: 200,
        providerCalls: 1,
        costUsd: 0.002,
      });
      expect(complete).toHaveBeenCalledTimes(1);
      await service.controlBlockRun(7, { id: 1 }, run.id, 'resume');
      expect(await waitFor(service, 'COMPLETED')).toMatchObject({
        processed: 1,
        pending: 0,
        tokens: 320,
        providerCalls: 2,
      });
    });
  });
});
