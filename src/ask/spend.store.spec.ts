import { Test } from '@nestjs/testing';

import { redisClient } from '../redis/redis.module';
import { dailyCapMicros } from './cost.ts';
import {
  SpendStore,
  dayOf,
  keySeconds,
  prefix,
  trippedPrefix,
} from './spend.store.ts';

const now = new Date('2026-11-30T23:59:30.000Z');
const key = `${prefix}:2026-11-30`;
const amount = 84_000;

const setup = async ({
  total = amount,
  setReply = 'OK' as string | null,
} = {}) => {
  const incrby = vi
    .fn<(key: string, by: number) => Promise<number>>()
    .mockResolvedValue(total);
  const decrby = vi
    .fn<(key: string, by: number) => Promise<number>>()
    .mockResolvedValue(total - amount);
  const expire = vi
    .fn<(key: string, seconds: number) => Promise<number>>()
    .mockResolvedValue(1);
  const set = vi
    .fn<(...args: unknown[]) => Promise<string | null>>()
    .mockResolvedValue(setReply);

  const module = await Test.createTestingModule({
    providers: [
      { provide: redisClient, useValue: { incrby, decrby, expire, set } },
      SpendStore,
    ],
  }).compile();

  return { store: module.get(SpendStore), incrby, decrby, expire, set };
};

describe('SpendStore', () => {
  beforeEach(() => vi.clearAllMocks());

  describe('reserve', () => {
    it('grants a reservation under the cap', async () => {
      const { store } = await setup();

      await expect(store.reserve(amount, now)).resolves.toEqual({
        granted: true,
        day: '2026-11-30',
        amount,
      });
    });

    it('reserves against the day in UTC', async () => {
      const { store, incrby } = await setup();

      await store.reserve(amount, now);

      expect(incrby).toHaveBeenNthCalledWith(1, key, amount);
    });

    /* No reset job: tomorrow's key starts empty, and this one expires. */
    it("starts the day's expiry with its first reservation", async () => {
      const { store, expire } = await setup();

      await store.reserve(amount, now);

      expect(expire).toHaveBeenNthCalledWith(1, key, keySeconds);
    });

    it("leaves the expiry alone after the day's first reservation", async () => {
      const { store, expire } = await setup({ total: amount * 2 });

      await store.reserve(amount, now);

      expect(expire).not.toHaveBeenCalled();
    });

    it('grants the reservation that lands exactly on the cap', async () => {
      const { store } = await setup({ total: dailyCapMicros });

      await expect(store.reserve(amount, now)).resolves.toMatchObject({
        granted: true,
      });
    });

    it('refuses a reservation that would go over the cap', async () => {
      const { store } = await setup({ total: dailyCapMicros + 1 });

      await expect(store.reserve(amount, now)).resolves.toMatchObject({
        granted: false,
      });
    });

    it('takes a refused reservation back off the total', async () => {
      const { store, decrby } = await setup({ total: dailyCapMicros + 1 });

      await store.reserve(amount, now);

      expect(decrby).toHaveBeenNthCalledWith(1, key, amount);
    });

    /* One warning a day, so a broken counter shows in the logs before it
       drains the prepaid balance. */
    it('says when it is the first refusal of the day', async () => {
      const { store, set } = await setup({ total: dailyCapMicros + 1 });

      const result = await store.reserve(amount, now);

      expect({ result, set: set.mock.calls[0] }).toEqual({
        result: { granted: false, firstTrip: true },
        set: [`${trippedPrefix}:2026-11-30`, '1', 'EX', keySeconds, 'NX'],
      });
    });

    it('says when the cap has already been hit today', async () => {
      const { store } = await setup({
        total: dailyCapMicros + 1,
        setReply: null,
      });

      await expect(store.reserve(amount, now)).resolves.toEqual({
        granted: false,
        firstTrip: false,
      });
    });

    it('dates a reservation now by default', async () => {
      vi.useFakeTimers({ now });
      const { store } = await setup();

      const result = await store.reserve(amount);

      vi.useRealTimers();

      expect(result).toMatchObject({ day: '2026-11-30' });
    });
  });

  describe('settle', () => {
    it('gives back what the answer did not use', async () => {
      const { store, incrby } = await setup();

      await store.settle({ day: '2026-11-30', amount }, 34_000);

      expect(incrby).toHaveBeenNthCalledWith(1, key, -50_000);
    });

    /* Midnight may pass while an answer streams. */
    it('settles against the day it was reserved on', async () => {
      const { store, incrby } = await setup();

      await store.settle({ day: '2026-11-29', amount }, 34_000);

      expect(incrby).toHaveBeenNthCalledWith(
        1,
        `${prefix}:2026-11-29`,
        -50_000,
      );
    });

    it('makes no call when the answer cost exactly what was reserved', async () => {
      const { store, incrby } = await setup();

      await store.settle({ day: '2026-11-30', amount }, amount);

      expect(incrby).not.toHaveBeenCalled();
    });
  });
});

describe('dayOf', () => {
  it('names the day in UTC', () => {
    expect(dayOf(new Date('2026-12-01T00:30:00+01:00'))).toBe('2026-11-30');
  });
});
