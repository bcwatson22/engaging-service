import { Inject, Injectable } from '@nestjs/common';
import type IORedis from 'ioredis';

import { redisClient } from '../redis/redis.module';
import { bucketOf } from './address.ts';

const prefix = 'ask-rate';

type Limit = { key: string; max: number; seconds: number };

/* Per address (an IPv6 /64 counts as one): enough for a real visitor to
   explore, few enough that one person can use at most 20 x $0.08 of a day's
   cap. Across everyone: 10 a minute, so a burst from many addresses cannot
   drain the day in seconds. */
const perHour = 8;
const perDay = 20;
const perMinuteGlobally = 10;

const limitsFor = (address: string): Limit[] => {
  const bucket = bucketOf(address);

  return [
    { key: `ip-hour:${bucket}`, max: perHour, seconds: 60 * 60 },
    { key: `ip-day:${bucket}`, max: perDay, seconds: 24 * 60 * 60 },
    { key: 'global-minute', max: perMinuteGlobally, seconds: 60 },
  ];
};

/* Three INCRs a question, plus an EXPIRE for each window it opens: three to
   six commands. */
@Injectable()
export class AskLimitsStore {
  constructor(@Inject(redisClient) private readonly client: IORedis) {}

  /* INCR then EXPIRE on the first hit, as the contact limiter does, so a
     window starts at its first request and a steady trickle cannot hold it
     open for ever. */
  private async hit({ key, max, seconds }: Limit): Promise<boolean> {
    const count = await this.client.incr(`${prefix}:${key}`);

    if (count === 1) await this.client.expire(`${prefix}:${key}`, seconds);

    return count <= max;
  }

  /* Every window is counted even when an earlier one has already refused,
     so a caller cannot tell which limit it hit by watching which stops
     counting. */
  async allows(address: string): Promise<boolean> {
    const results = await Promise.all(
      limitsFor(address).map(async (limit) => await this.hit(limit)),
    );

    return results.every(Boolean);
  }
}

export { limitsFor, perDay, perHour, perMinuteGlobally, prefix };
