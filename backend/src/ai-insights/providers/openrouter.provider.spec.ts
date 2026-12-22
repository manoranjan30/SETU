import { OpenRouterProvider } from './openrouter.provider';
import { AiProviderError } from './ai-provider-error';
import { AiModelConfig } from '../entities/ai-model-config.entity';

describe('OpenRouter diagnostics', () => {
  const provider = new OpenRouterProvider({
    apiKey: 'test-secret',
    model: 'google/gemini-3.1-flash-lite',
  } as AiModelConfig);
  afterEach(() => jest.restoreAllMocks());
  it('reports provider credits error without revealing provider payload', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify({ error: { message: 'test-secret' } }), {
          status: 402,
        }),
      );
    await expect(
      provider.complete({ userPrompt: 'Test' }),
    ).rejects.toMatchObject({
      status: 402,
      message:
        'Insufficient provider credits or budget (402). Check OpenRouter billing.',
    });
  });
  it('reports token usage, cost and generation id', async () => {
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(
        new Response(
          JSON.stringify({
            id: 'gen-1',
            model: 'test',
            choices: [{ message: { content: '{}' }, finish_reason: 'stop' }],
            usage: {
              total_tokens: 20,
              prompt_tokens: 12,
              completion_tokens: 8,
              cost: 0.00001,
              completion_tokens_details: { reasoning_tokens: 2 },
            },
          }),
          { status: 200 },
        ),
      );
    await expect(
      provider.complete({
        userPrompt: 'Test',
        maxTokens: 1200,
        strictJson: true,
        reasoningEffort: 'minimal',
      }),
    ).resolves.toMatchObject({
      tokensUsed: 20,
      inputTokens: 12,
      outputTokens: 8,
      reasoningTokens: 2,
      costUsd: 0.00001,
      generationId: 'gen-1',
    });
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body));
    expect(body.max_tokens).toBe(1200);
    expect(body.provider.require_parameters).toBe(true);
  });
  it('recognizes provider-side errors in HTTP success responses', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(
        new Response(JSON.stringify({ error: { code: 429 } }), { status: 200 }),
      );
    await expect(
      provider.complete({ userPrompt: 'Test' }),
    ).rejects.toBeInstanceOf(AiProviderError);
  });
  it('sends explicit reasoning none to OpenRouter for compatible models', async () => {
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: '{}' }, finish_reason: 'stop' }],
          }),
          { status: 200 },
        ),
      );
    const deepseek = new OpenRouterProvider({
      apiKey: 'test-secret',
      model: 'deepseek/deepseek-v4.1-flash-1214',
    } as AiModelConfig);
    await deepseek.complete({
      userPrompt: 'Test',
      maxTokens: 1200,
      strictJson: true,
      reasoningEffort: 'none',
    });
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toMatchObject({
      model: 'deepseek/deepseek-v4.1-flash-1214',
      max_tokens: 1200,
      reasoning: { effort: 'none' },
      provider: { require_parameters: true },
    });
  });
  it('allows the dedicated mapping job to opt into higher output limits', async () => {
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockImplementation(
        async () =>
          new Response(
            JSON.stringify({
              choices: [{ message: { content: '{}' }, finish_reason: 'stop' }],
            }),
            { status: 200 },
          ),
      );
    await provider.complete({
      userPrompt: 'Test',
      maxTokens: 16000,
      outputTokenCeiling: 16000,
      reasoningEffort: 'high',
    });
    await provider.complete({ userPrompt: 'Test', maxTokens: 16000 });
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toMatchObject({
      max_tokens: 16000,
      reasoning: { effort: 'high' },
    });
    expect(
      JSON.parse(String(fetchMock.mock.calls[1][1]?.body)).max_tokens,
    ).toBe(8192);
  });
});
