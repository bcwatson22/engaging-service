import { randomUUID } from 'node:crypto';

import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';

import type { Env } from '../config/env.schema';
import { buildCorpus } from './corpus.ts';
import type { Scope } from './corpus.types.ts';
import { RunStore } from './run.store.ts';
import { type IndexClient, type Run, syncCorpus } from './sync.ts';
import { vectorIndex } from './vector-index.ts';

type Options = { scope?: Scope; force?: boolean };

type Outcome = Run | 'busy' | 'failed';

/* 03:40 UTC daily. Away from the weekly integrity check and link sweep at
   midnight, and off the quarter-hours the stream backstop ticks on, so the
   outbound requests of two jobs never land together on a machine sized for
   one. A PR merged today is answerable tomorrow, which is soon enough for a
   portfolio. */
const schedule = '40 3 * * *';

/* When to look at the CV again after a Hygraph publish: 30 seconds, then 1,
   2, 4 and 8 minutes after it. The site revalidates on the same webhook, and
   nothing here can tell when it has finished, so the run retries until the
   CV's chunks change or the tries run out. A publish that changes nothing
   visible ends quietly after the last. The worker solves the same problem for
   renders by hashing the live page, but that waiting lives in Go and there is
   nothing to reuse from here.

   Each try is one page fetch, one Vector range and three Redis commands, so a
   publish costs at most 5 operations and 15 commands. */
const retryGaps = [30_000, 30_000, 60_000, 120_000, 240_000];

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

@Injectable()
export class AskIndexService implements OnModuleDestroy {
  private readonly logger = new Logger(AskIndexService.name);

  /* The pending CV retry, if a publish is being followed. In memory, so a
     restart loses it; the nightly run is the backstop for that. */
  private retry: NodeJS.Timeout | undefined;

  /* Bumped by every publish, so a try already running when the next publish
     arrives does not schedule a follow-up of its own alongside the new set. */
  private publish = 0;

  constructor(
    @Inject(vectorIndex) private readonly index: IndexClient,
    private readonly runs: RunStore,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /* One run: read the sources in scope, then bring the index in step with
     them. Refuses rather than waits when another run holds the lock, because
     whatever is running already covers what this one would have done, or
     will be followed by a run that does. */
  async reindex({ scope = 'all', force = false }: Options = {}): Promise<
    Run | 'busy'
  > {
    const runId = randomUUID();

    if (!(await this.runs.acquire(runId))) {
      this.logger.log(`Index run (${scope}) skipped: another is in progress`);

      return 'busy';
    }

    try {
      const corpus = await buildCorpus(
        {
          fetch,
          token: this.config.get('GITHUB_TOKEN', { infer: true }),
          siteUrl: this.config.get('SITE_URL', { infer: true }),
          now: () => new Date(),
        },
        scope,
      );
      const { run } = await syncCorpus(this.index, corpus, { scope, force });

      await this.runs.record(run);

      if (run.upserted + run.deleted > 0) await this.runs.bumpVersion();

      /* Counts only; a failed source's reason is in the corpus, and is the
         one thing worth a warning. */
      for (const source of corpus.sources)
        if (!source.ok)
          this.logger.warn(`Could not read ${source.key}: ${source.reason}`);

      this.logger.log(
        `Index run (${scope}): ${run.upserted} upserted, ${run.unchanged} unchanged, ${run.deleted} deleted, ${run.withheld} withheld, ${run.flagged.length} flagged`,
      );

      return run;
    } finally {
      await this.runs.release(runId);
    }
  }

  /* Never throws: a run that fails is logged and left for the next one, as
     the link sweep does. Everything outside reindex goes through here. */
  private async attempt(options: Options): Promise<Outcome> {
    try {
      return await this.reindex(options);
    } catch (error) {
      this.logger.error(`Index run failed: ${messageOf(error)}`);

      return 'failed';
    }
  }

  @Cron(schedule, { name: 'ask-index' })
  async nightly(): Promise<void> {
    await this.attempt({});
  }

  /* For POST /ask/reindex. Returns at once: a full run takes far longer than
     a caller should wait, and its outcome is in the log and the run record. */
  start(force: boolean): void {
    void this.attempt({ force });
  }

  /* For the Hygraph webhook. A second publish while one is being followed
     starts the tries again, rather than running two sets side by side. */
  afterPublish(): void {
    this.cancelRetry();
    this.publish += 1;
    this.scheduleCv(0, this.publish);
  }

  onModuleDestroy(): void {
    this.cancelRetry();
  }

  private cancelRetry(): void {
    clearTimeout(this.retry);
    this.retry = undefined;
  }

  private scheduleCv(attempt: number, publish: number): void {
    this.retry = setTimeout(() => {
      void this.followPublish(attempt, publish);
    }, retryGaps[attempt]);

    /* A pending try must not hold the process open through a deploy's
       shutdown. */
    this.retry.unref();
  }

  private async followPublish(attempt: number, publish: number): Promise<void> {
    this.retry = undefined;

    const outcome = await this.attempt({ scope: 'cv' });
    const changed =
      typeof outcome === 'object' && outcome.upserted + outcome.deleted > 0;
    const superseded = publish !== this.publish;

    if (!changed && !superseded && attempt + 1 < retryGaps.length)
      this.scheduleCv(attempt + 1, publish);
  }
}

export { retryGaps, schedule };
export type { Options, Outcome };
