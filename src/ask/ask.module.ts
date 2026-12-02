import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { Env } from '../config/env.schema';
import { SecretGuard } from '../render/secret.guard';
import { AnswerCacheStore } from './answer-cache.store.ts';
import { anthropicClient, createAnthropicClient } from './anthropic-client.ts';
import { AskIndexService } from './ask-index.service.ts';
import { AskLimitsStore } from './ask-limits.store.ts';
import { AskController } from './ask.controller.ts';
import { AskService } from './ask.service.ts';
import { RunStore } from './run.store.ts';
import { SpendStore } from './spend.store.ts';
import { createVectorIndex, vectorIndex } from './vector-index.ts';

/* The ask box: POST /ask, and the index it answers from, kept in step with
   the CV, the READMEs and the merged PRs. ScheduleModule is registered once in AppModule; the nightly @Cron here
   is discovered by it. Redis comes from the global RedisModule. */
@Module({
  controllers: [AskController],
  providers: [
    AskIndexService,
    AskService,
    AskLimitsStore,
    SpendStore,
    AnswerCacheStore,
    RunStore,
    SecretGuard,
    {
      provide: anthropicClient,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        createAnthropicClient(config.get('ANTHROPIC_API_KEY', { infer: true })),
    },
    {
      provide: vectorIndex,
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) =>
        createVectorIndex(
          config.get('UPSTASH_VECTOR_REST_URL', { infer: true }),
          config.get('UPSTASH_VECTOR_REST_TOKEN', { infer: true }),
        ),
    },
  ],
  /* AskIndexService for the Hygraph webhook, which re-indexes the CV after a
     publish. */
  exports: [AskIndexService],
})
export class AskModule {}
