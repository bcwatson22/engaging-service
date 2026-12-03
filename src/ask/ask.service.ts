import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { Env } from '../config/env.schema';
import { AnswerCacheStore } from './answer-cache.store.ts';
import {
  type AnswerEvent,
  type StreamClient,
  answer,
  maxTokens,
  promptChars,
} from './answer.ts';
import { anthropicClient } from './anthropic-client.ts';
import { AskLimitsStore } from './ask-limits.store.ts';
import { costOf, reservationFor } from './cost.ts';
import { exampleFor } from './examples.ts';
import { type QueryClient, retrieve } from './retrieve.ts';
import { SpendStore } from './spend.store.ts';
import { vectorIndex } from './vector-index.ts';

/* Why a question was turned away before any answer started. `disabled`
   covers both the kill switch and the day's spend cap: either way the box
   shows its fallback links until tomorrow or until it is switched back on. */
type Rejection = 'disabled' | 'limited' | 'failed';

type Prepared =
  | { ok: false; reason: Rejection }
  | { ok: true; events: AsyncGenerator<AnswerEvent> };

/* Answers in flight on this machine at once. An answer holds its connection
   for many seconds, and the machine is a 256 MB shared CPU that also serves
   the contact form and /status. */
const maxConcurrent = 4;

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/* Where a finished answer to an example question is to be stored. */
type CacheAs = { id: string; version: string };

async function* replay(events: AnswerEvent[]): AsyncGenerator<AnswerEvent> {
  yield* events;
}

@Injectable()
export class AskService {
  private readonly logger = new Logger(AskService.name);

  private active = 0;

  constructor(
    @Inject(vectorIndex) private readonly index: QueryClient,
    @Inject(anthropicClient) private readonly claude: StreamClient,
    private readonly limits: AskLimitsStore,
    private readonly spend: SpendStore,
    private readonly cache: AnswerCacheStore,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /* Every check that can turn a question away, cheapest first, so a
     refused question costs as little as possible: the kill switch (free),
     the rate limits (Redis), then for an example question the answer cache
     (Redis), the concurrency cap (free), retrieval (one Vector query), the
     spend reservation (Redis), and only then Claude. Retrieval comes before
     the reservation because the reservation is sized from what was
     retrieved. A cached answer costs nothing, so it is served even once the
     day's spend cap has been reached. */
  async prepare(
    question: string,
    address: string,
    signal: AbortSignal,
  ): Promise<Prepared> {
    if (!this.config.get('ASK_ENABLED', { infer: true }))
      return { ok: false, reason: 'disabled' };

    let cacheAs: CacheAs | undefined;

    try {
      if (!(await this.limits.allows(address)))
        return { ok: false, reason: 'limited' };

      const example = exampleFor(question);

      if (example) {
        const cached = await this.cache.lookup(example.id);

        if (cached.hit) {
          this.logger.log(`Answered ${example.id} from the cache`);

          return { ok: true, events: replay(cached.events) };
        }

        cacheAs = { id: example.id, version: cached.version };
      }
    } catch (error) {
      this.logger.error(`Could not check a question: ${messageOf(error)}`);

      return { ok: false, reason: 'failed' };
    }

    if (this.active >= maxConcurrent) return { ok: false, reason: 'limited' };

    this.active += 1;

    try {
      const hits = await retrieve(this.index, question, { withText: true });
      const reservation = await this.spend.reserve(
        reservationFor(promptChars(question, hits), maxTokens),
      );

      if (!reservation.granted) {
        if (reservation.firstTrip)
          this.logger.warn(
            'Daily spend cap reached: answers are off until midnight UTC',
          );

        this.active -= 1;

        return { ok: false, reason: 'disabled' };
      }

      return {
        ok: true,
        events: this.stream(question, hits, reservation, signal, cacheAs),
      };
    } catch (error) {
      this.active -= 1;
      this.logger.error(`Could not prepare an answer: ${messageOf(error)}`);

      return { ok: false, reason: 'failed' };
    }
  }

  /* The answer, with its spend settled and its slot freed however it ends.
     Logged in counts only. A visitor's own question and its answer are never
     written anywhere (the ask plan's privacy rule); only an example
     question's answer is stored, and only when it finished cleanly. */
  private async *stream(
    question: string,
    hits: Awaited<ReturnType<typeof retrieve>>,
    reservation: { day: string; amount: number },
    signal: AbortSignal,
    cacheAs?: CacheAs,
  ): AsyncGenerator<AnswerEvent> {
    const started = Date.now();
    const generator = answer(this.claude, question, hits, {
      siteUrl: this.config.get('SITE_URL', { infer: true }),
      signal,
    });
    const cited: AnswerEvent[] = [];
    let text = '';
    let withdrawn = false;

    try {
      for (;;) {
        const next = await generator.next();

        if (next.done) {
          const { usage, stop_reason: stopReason } = next.value;
          const cost = costOf(usage);

          await this.spend.settle(reservation, cost);

          this.logger.log(
            `Answered in ${Date.now() - started}ms: ${usage.input_tokens} in, ${usage.output_tokens} out, ${usage.cache_read_input_tokens ?? 0} cached, ${cited.length} citations, stop ${stopReason}, ${cost} micro-dollars`,
          );

          if (cacheAs && !withdrawn && stopReason === 'end_turn')
            await this.remember(cacheAs, [
              { type: 'delta', text },
              ...cited,
              { type: 'done' },
            ]);

          return;
        }

        const event = next.value;

        if (event.type === 'delta') text += event.text;
        if (event.type === 'citation') cited.push(event);
        if (event.type === 'reset' || event.type === 'error') withdrawn = true;

        yield event;
      }
    } catch (error) {
      /* No usage to settle against, so the whole reservation stands: the
         safe direction to be wrong in. A visitor leaving mid-answer lands
         here too, since the call is aborted with them. */
      this.logger.warn(
        `Answer ended early after ${Date.now() - started}ms: ${messageOf(error)}`,
      );

      yield { type: 'reset' };
      yield { type: 'error', reason: 'failed' };
    } finally {
      this.active -= 1;
    }
  }

  /* A failure to store costs the next click an answer, nothing more, so it
     is logged rather than surfaced. */
  private async remember(
    cacheAs: CacheAs,
    events: AnswerEvent[],
  ): Promise<void> {
    try {
      await this.cache.store(cacheAs.id, cacheAs.version, events);
    } catch (error) {
      this.logger.warn(`Could not cache ${cacheAs.id}: ${messageOf(error)}`);
    }
  }
}

export { maxConcurrent };
export type { Prepared, Rejection };
