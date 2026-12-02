import { Inject, Injectable } from '@nestjs/common';
import type IORedis from 'ioredis';

import { redisClient } from '../redis/redis.module';
import { dailyCapMicros } from './cost.ts';

const prefix = 'ask-spend';
const trippedPrefix = 'ask-spend-tripped';

/* A key per UTC day that expires after two, so "closed until midnight" needs
   no reset job: tomorrow's key simply starts empty. */
const keySeconds = 2 * 24 * 60 * 60;

type Reservation =
  | { granted: true; day: string; amount: number }
  | { granted: false; firstTrip: boolean };

const dayOf = (now: Date): string => now.toISOString().slice(0, 10);

/* The day's spend in micro-dollars, reserved before each answer and settled
   after it. A counter fed only from usage after the call would let
   concurrent answers overshoot the cap; reserving the worst case first
   cannot. Two or three commands a question: INCRBY (plus EXPIRE on the
   day's first), then INCRBY to settle. */
@Injectable()
export class SpendStore {
  constructor(@Inject(redisClient) private readonly client: IORedis) {}

  async reserve(amount: number, now = new Date()): Promise<Reservation> {
    const day = dayOf(now);
    const key = `${prefix}:${day}`;
    const total = await this.client.incrby(key, amount);

    if (total === amount) await this.client.expire(key, keySeconds);

    if (total <= dailyCapMicros) return { granted: true, day, amount };

    await this.client.decrby(key, amount);

    /* Whether this is the first refusal today. The Anthropic-side backstop
       is a prepaid balance rather than a monthly limit, so a bug in this
       counter would drain it; one warning a day in the logs is how that
       would show. */
    const first = await this.client.set(
      `${trippedPrefix}:${day}`,
      '1',
      'EX',
      keySeconds,
      'NX',
    );

    return { granted: false, firstTrip: first === 'OK' };
  }

  /* Swaps the reservation for what the answer actually cost, against the day
     it was reserved on even if midnight has passed since. */
  async settle(
    reservation: { day: string; amount: number },
    actual: number,
  ): Promise<void> {
    const difference = actual - reservation.amount;

    if (difference !== 0)
      await this.client.incrby(`${prefix}:${reservation.day}`, difference);
  }
}

export { dayOf, keySeconds, prefix, trippedPrefix };
export type { Reservation };
