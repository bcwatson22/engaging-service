import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { Env } from '../config/env.schema';
import { SecretGuard } from '../render/secret.guard';
import { AskIndexService } from './ask-index.service.ts';
import { AskController } from './ask.controller.ts';
import { RunStore } from './run.store.ts';
import { createVectorIndex, vectorIndex } from './vector-index.ts';

/* The ask box's index, kept in step with the CV, the READMEs and the merged
   PRs. ScheduleModule is registered once in AppModule; the nightly @Cron here
   is discovered by it. Redis comes from the global RedisModule. */
@Module({
  controllers: [AskController],
  providers: [
    AskIndexService,
    RunStore,
    SecretGuard,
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
