import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { SystemSetting } from '../common/entities/system-setting.entity';
import { AiModelConfig } from './entities/ai-model-config.entity';
import { AiProviderFactory } from './providers/ai-provider.factory';

export const AI_JOBS = ['INSIGHTS', 'WO_MAPPING'] as const;
export type AiJob = (typeof AI_JOBS)[number];
export interface AiJobConfig {
  modelConfigId: number | null;
  enabled: boolean;
  maxRows: number;
  maxCandidates: number;
  maxInputChars: number;
  maxOutputTokens: number;
  reasoningMode?: 'auto' | 'off' | 'low' | 'high' | 'provider';
  useProjectReferences?: boolean;
}
const defaults: AiJobConfig = {
  modelConfigId: null,
  enabled: false,
  maxRows: 12,
  maxCandidates: 6,
  maxInputChars: 18000,
  maxOutputTokens: 1200,
  reasoningMode: 'auto',
  useProjectReferences: true,
};
export function effectiveOutputLimit(
  config: Pick<AiModelConfig, 'maxTokens' | 'provider'> | null,
  limits: AiJobConfig,
) {
  return Math.min(
    config?.maxTokens || limits.maxOutputTokens,
    limits.maxOutputTokens,
    128000,
  );
}

@Injectable()
export class AiJobConfigService {
  constructor(
    private db: DataSource,
    private factory: AiProviderFactory,
  ) {}
  async get(job: AiJob): Promise<AiJobConfig> {
    this.validateJob(job);
    const row = await this.db.manager.findOneBy(SystemSetting, {
      key: `AI_JOB_${job}`,
    });
    return {
      ...defaults,
      ...(job === 'INSIGHTS' ? { enabled: true } : {}),
      ...(row ? JSON.parse(row.value) : {}),
    };
  }
  async list() {
    return Promise.all(
      AI_JOBS.map(async (job) => ({ job, ...(await this.get(job)) })),
    );
  }
  async status(job: AiJob) {
    const limits = await this.get(job);
    const config = limits.modelConfigId
      ? await this.db.manager.findOneBy(AiModelConfig, {
          id: limits.modelConfigId,
        })
      : null;
    const keyConfigured = !!(config?.apiKey ?? process.env.AI_API_KEY)?.trim();
    const issue = !limits.enabled
      ? 'Job disabled. Enable WO Mapping in AI Settings > Job Routing.'
      : !config
        ? 'No valid model selected. Save a dedicated model in Job Routing.'
        : config.provider === 'openrouter' && !keyConfigured
          ? 'API key missing. Configure the provider key.'
          : config.provider === 'openrouter' &&
              config.endpoint &&
              !/^https:\/\/openrouter\.ai\/api\/v1\/?$/.test(config.endpoint)
            ? 'Invalid OpenRouter endpoint. Use https://openrouter.ai/api/v1.'
            : null;
    return {
      enabled: limits.enabled,
      ready: !issue,
      issue,
      model: config?.model || null,
      provider: config?.provider || null,
      keyConfigured,
      modelConfigId: limits.modelConfigId,
      outputLimit: effectiveOutputLimit(config, limits),
      modelMaxTokens: config?.maxTokens ?? null,
    };
  }
  async save(job: AiJob, value: AiJobConfig) {
    this.validateJob(job);
    if (!value || typeof value !== 'object')
      throw new BadRequestException('Job configuration required.');
    if (
      typeof value.enabled !== 'boolean' ||
      ![
        ['maxRows', 1, 100],
        ['maxCandidates', 2, 30],
        ['maxInputChars', 2000, 100000],
        ['maxOutputTokens', 100, 128000],
      ].every(
        ([k, min, max]) =>
          Number.isInteger(value[k as keyof AiJobConfig]) &&
          Number(value[k as keyof AiJobConfig]) >= Number(min) &&
          Number(value[k as keyof AiJobConfig]) <= Number(max),
      )
    )
      throw new BadRequestException(
        'Invalid job limits: rows 1-100, candidates 2-30, input characters 2000-100000, output tokens 100-128000.',
      );
    if (
      value.modelConfigId !== null &&
      (!Number.isInteger(value.modelConfigId) ||
        !(await this.db.manager.findOneBy(AiModelConfig, {
          id: value.modelConfigId,
        })))
    )
      throw new BadRequestException('Choose an existing model configuration.');
    if (job === 'WO_MAPPING' && value.enabled && value.modelConfigId === null)
      throw new BadRequestException('Select an explicit model for WO mapping.');
    if (
      value.reasoningMode !== undefined &&
      !['auto', 'off', 'low', 'high', 'provider'].includes(value.reasoningMode)
    )
      throw new BadRequestException('Invalid reasoning mode.');
    if (
      value.useProjectReferences !== undefined &&
      typeof value.useProjectReferences !== 'boolean'
    )
      throw new BadRequestException('Invalid project reference setting.');
    const config: AiJobConfig = {
      modelConfigId: value.modelConfigId,
      enabled: value.enabled,
      maxRows: value.maxRows,
      maxCandidates: value.maxCandidates,
      maxInputChars: value.maxInputChars,
      maxOutputTokens: value.maxOutputTokens,
      reasoningMode: value.reasoningMode ?? 'auto',
      useProjectReferences: value.useProjectReferences ?? true,
    };
    await this.db.getRepository(SystemSetting).upsert(
      {
        key: `AI_JOB_${job}`,
        value: JSON.stringify(config),
        group: 'AI',
        description: `AI job configuration: ${job}`,
      },
      ['key'],
    );
    return this.get(job);
  }
  async provider(job: AiJob) {
    const limits = await this.get(job);
    if (!limits.enabled)
      throw new BadRequestException(
        'AI job is disabled. Configure it in AI Admin > Job Routing.',
      );
    const selected = limits.modelConfigId
      ? await this.factory.getProviderForConfig(limits.modelConfigId)
      : await this.factory.getActiveProvider();
    return { ...selected, limits };
  }
  private validateJob(job: AiJob) {
    if (!AI_JOBS.includes(job))
      throw new BadRequestException('Unknown AI job.');
  }
}
