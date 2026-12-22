import { Logger } from '@nestjs/common';
import { AiModelConfig } from '../entities/ai-model-config.entity';
import { AiProviderError } from './ai-provider-error';
import {
  IAiProvider,
  AiCompletionRequest,
  AiCompletionResponse,
} from './ai-provider.interface';

/**
 * OpenRouter provider — compatible with any OpenAI-format endpoint.
 * Also used for plain OpenAI (just set a different baseUrl).
 *
 * Uses the native `fetch` available in Node 18+ so there is no extra
 * dependency.  OpenRouter also supports `openai` npm package but native fetch
 * keeps the bundle lean.
 */
export class OpenRouterProvider implements IAiProvider {
  private readonly logger = new Logger(OpenRouterProvider.name);
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly defaultModel: string;

  constructor(config: AiModelConfig) {
    // API key: prefer DB record, fall back to env var
    this.apiKey = config.apiKey ?? process.env.AI_API_KEY ?? '';
    this.baseUrl =
      config.endpoint?.replace(/\/$/, '') ?? 'https://openrouter.ai/api/v1';
    this.defaultModel = config.model;

    if (!this.apiKey) {
      this.logger.warn(
        'No API key configured for OpenRouter provider. ' +
          'Get a free key at https://openrouter.ai/keys and save it in Admin → AI Settings.',
      );
    }
  }

  async complete(req: AiCompletionRequest): Promise<AiCompletionResponse> {
    if (!this.apiKey.trim()) throw new AiProviderError(401, 'MISSING_KEY');
    const model = req.modelOverride ?? this.defaultModel;
    const messages: { role: string; content: string }[] = [];

    if (req.systemPrompt) {
      messages.push({ role: 'system', content: req.systemPrompt });
    }
    messages.push({ role: 'user', content: req.userPrompt });

    const body = {
      model,
      messages,
      max_tokens: Math.min(
        req.maxTokens ?? 4096,
        req.outputTokenCeiling ?? 8192,
        128000,
      ),
      temperature: req.temperature ?? 0.2,
      // Tell the model to respond with JSON where possible
      response_format: { type: 'json_object' },
      ...(req.reasoningEffort && this.baseUrl === 'https://openrouter.ai/api/v1'
        ? { reasoning: { effort: req.reasoningEffort } }
        : {}),
      ...(req.strictJson && this.baseUrl === 'https://openrouter.ai/api/v1'
        ? { provider: { require_parameters: true } }
        : {}),
    };

    this.logger.debug(
      `OpenRouter call → model=${model} tokens=${body.max_tokens}`,
    );

    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        signal: AbortSignal.timeout(req.outputTokenCeiling && (req.outputTokenCeiling > 8192 || req.reasoningEffort === 'high') ? 180000 : 60000),
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
          // OpenRouter-specific headers for app attribution
          'HTTP-Referer': process.env.APP_URL ?? 'https://setu.app',
          'X-Title': 'SETU Construction PM',
        },
        body: JSON.stringify(body),
      });
    } catch (error) {
      throw new AiProviderError(
        0,
        error instanceof Error &&
          ['TimeoutError', 'AbortError'].includes(error.name)
          ? 'TIMEOUT'
          : 'NETWORK',
      );
    }

    if (!response.ok) {
      await response.body?.cancel();
      throw new AiProviderError(
        response.status,
        'HTTP_ERROR',
        response.headers.get('retry-after') || undefined,
      );
    }

    const data = (await response.json()) as {
      choices: {
        message?: { content?: unknown };
        text?: string;
        finish_reason?: string;
      }[];
      model: string;
      usage?: {
        total_tokens: number;
        prompt_tokens?: number;
        completion_tokens?: number;
        cost?: number;
        completion_tokens_details?: { reasoning_tokens?: number };
      };
      id?: string;
      error?: { code?: number };
      output_text?: string;
    };

    if (data.error)
      throw new AiProviderError(
        Number(data.error.code) || 502,
        'RESPONSE_ERROR',
      );
    const text = this.extractText(data).trim();

    return {
      text,
      modelUsed: data.model ?? model,
      tokensUsed: data.usage?.total_tokens ?? null,
      finishReason: data.choices?.[0]?.finish_reason ?? null,
      inputTokens: data.usage?.prompt_tokens ?? null,
      outputTokens: data.usage?.completion_tokens ?? null,
      reasoningTokens:
        data.usage?.completion_tokens_details?.reasoning_tokens ?? null,
      costUsd: data.usage?.cost ?? null,
      generationId: data.id ?? null,
      raw: data,
    };
  }

  private extractText(data: {
    choices?: Array<{ message?: { content?: unknown }; text?: string }>;
    output_text?: string;
  }): string {
    const messageContent = data.choices?.[0]?.message?.content;
    if (typeof messageContent === 'string') return messageContent;

    if (Array.isArray(messageContent)) {
      const parts = messageContent
        .map((part) => {
          if (typeof part === 'string') return part;
          if (part && typeof part === 'object') {
            const record = part as Record<string, unknown>;
            if (typeof record.text === 'string') return record.text;
            if (typeof record.content === 'string') return record.content;
          }
          return '';
        })
        .filter(Boolean);
      if (parts.length > 0) return parts.join('\n');
    }

    if (typeof data.output_text === 'string' && data.output_text.trim()) {
      return data.output_text;
    }

    if (typeof data.choices?.[0]?.text === 'string') {
      return data.choices[0].text;
    }

    return '';
  }
}
