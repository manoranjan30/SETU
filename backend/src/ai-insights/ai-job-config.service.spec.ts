import {
  AiJobConfigService,
  effectiveOutputLimit,
} from './ai-job-config.service';

describe('WO mapping job limits', () => {
  it('persists and re-reads higher limits', async () => {
    let stored: any = null;
    const model = {
      id: 8,
      provider: 'openrouter',
      maxTokens: 6000,
      model: 'test',
      apiKey: 'test',
    };
    const db = {
      manager: {
        findOneBy: jest.fn(async (entity) =>
          entity.name === 'SystemSetting' ? stored : model,
        ),
      },
      getRepository: () => ({
        upsert: async (value: any) => {
          stored = value;
        },
      }),
    };
    const factory = {
      getProviderForConfig: jest.fn(async () => ({
        config: model,
        provider: {},
      })),
    };
    const service = new AiJobConfigService(db as any, factory as any);
    const settings = {
      modelConfigId: 8,
      enabled: true,
      maxRows: 75,
      maxCandidates: 6,
      maxInputChars: 80000,
      maxOutputTokens: 7000,
      reasoningMode: 'auto' as const,
      useProjectReferences: true,
    };
    expect(await service.save('WO_MAPPING', settings)).toEqual(settings);
    expect((await service.provider('WO_MAPPING')).limits).toEqual(settings);
    expect(await service.status('WO_MAPPING')).toMatchObject({
      outputLimit: 6000,
      modelMaxTokens: 6000,
    });
    expect(
      effectiveOutputLimit(
        { maxTokens: 100000, provider: 'openrouter' },
        { ...settings, maxOutputTokens: 100000 },
      ),
    ).toBe(100000);
  });
});
