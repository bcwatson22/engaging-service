import { Inject, Injectable } from '@nestjs/common';
import type IORedis from 'ioredis';

import { redisClient } from '../redis/redis.module';
import type { AnswerEvent } from './answer.ts';
import { versionKey } from './run.store.ts';

const prefix = 'ask-answer';

/* Long enough that a quiet month keeps its answers, short enough that the
   answers of superseded index versions clear themselves out. */
const ttlSeconds = 30 * 24 * 60 * 60;

type Lookup =
  | { hit: true; events: AnswerEvent[] }
  | { hit: false; version: string };

const isAnswerEvent = (value: unknown): value is AnswerEvent => {
  if (typeof value !== 'object' || value === null) return false;

  const event = value as Record<string, unknown>;

  if (event.type === 'delta') return typeof event.text === 'string';
  if (event.type === 'citation')
    return typeof event.title === 'string' && typeof event.url === 'string';

  return event.type === 'done';
};

/* A stored answer is only ever text, citations and a final done: an answer
   that was reset or failed is never stored, so neither appears here. */
const isStored = (value: unknown): value is AnswerEvent[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.every(isAnswerEvent) &&
  value.at(-1)?.type === 'done';

/* Answers to the example questions, keyed by the index's version, so any run
   that changes the corpus (a new PR, a CV edit) makes the next click answer
   afresh from the new sources. Two GETs a lookup; one SET when an answer is
   stored. Only example questions are ever stored: they are Billy's own fixed
   text, so nothing a visitor typed is kept. */
@Injectable()
export class AnswerCacheStore {
  constructor(@Inject(redisClient) private readonly client: IORedis) {}

  async lookup(exampleId: string): Promise<Lookup> {
    const version = (await this.client.get(versionKey)) ?? '0';
    const stored = await this.client.get(`${prefix}:${exampleId}:${version}`);

    /* Anything unreadable is treated as a miss, which only costs an answer. */
    if (stored) {
      try {
        const events: unknown = JSON.parse(stored);

        if (isStored(events)) return { hit: true, events };
      } catch {
        /* Fall through to a miss. */
      }
    }

    return { hit: false, version };
  }

  /* Stored under the version read at lookup, not the current one: an answer
     built from the old index must not be filed under a newer version. */
  async store(
    exampleId: string,
    version: string,
    events: AnswerEvent[],
  ): Promise<void> {
    await this.client.set(
      `${prefix}:${exampleId}:${version}`,
      JSON.stringify(events),
      'EX',
      ttlSeconds,
    );
  }
}

export { isStored, prefix, ttlSeconds };
export type { Lookup };
