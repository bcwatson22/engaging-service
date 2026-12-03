import { Test } from '@nestjs/testing';

import { redisClient } from '../redis/redis.module';
import {
  AskLimitsStore,
  perDay,
  perHour,
  perMinuteGlobally,
  prefix,
} from './ask-limits.store.ts';

const address = '81.2.69.142';

/* incr resolves the next count in the queue, so a test can describe the
   windows' history as a list. Order is hour, day, then global minute. */
const setup = async (counts: number[] = [1, 1, 1]) => {
  const queued = [...counts];

  const incr = vi
    .fn<(key: string) => Promise<number>>()
    .mockImplementation(() => Promise.resolve(queued.shift() ?? 1));
  const expire = vi
    .fn<(key: string, seconds: number) => Promise<number>>()
    .mockResolvedValue(1);

  const module = await Test.createTestingModule({
    providers: [
      { provide: redisClient, useValue: { incr, expire } },
      AskLimitsStore,
    ],
  }).compile();

  return { store: module.get(AskLimitsStore), incr, expire };
};

describe('AskLimitsStore', () => {
  beforeEach(() => vi.clearAllMocks());

  it('allows a first question', async () => {
    const { store } = await setup();

    await expect(store.allows(address)).resolves.toBe(true);
  });

  it('counts the address by the hour and the day, and everyone by the minute', async () => {
    const { store, incr } = await setup();

    await store.allows(address);

    expect(incr.mock.calls.map(([key]) => key)).toEqual([
      `${prefix}:ip-hour:${address}`,
      `${prefix}:ip-day:${address}`,
      `${prefix}:global-minute`,
    ]);
  });

  it('opens each window on its first question, for its own length', async () => {
    const { store, expire } = await setup();

    await store.allows(address);

    expect(expire.mock.calls).toEqual([
      [`${prefix}:ip-hour:${address}`, 3600],
      [`${prefix}:ip-day:${address}`, 86400],
      [`${prefix}:global-minute`, 60],
    ]);
  });

  it('leaves a window that is already open alone', async () => {
    const { store, expire } = await setup([2, 2, 2]);

    await store.allows(address);

    expect(expire).not.toHaveBeenCalled();
  });

  it.each([
    ['the hour', [perHour + 1, 1, 1]],
    ['the day', [1, perDay + 1, 1]],
    ['the minute, across everyone', [1, 1, perMinuteGlobally + 1]],
  ])('refuses once %s is used up', async (_label, counts) => {
    const { store } = await setup(counts);

    await expect(store.allows(address)).resolves.toBe(false);
  });

  it('allows the last question in each window', async () => {
    const { store } = await setup([perHour, perDay, perMinuteGlobally]);

    await expect(store.allows(address)).resolves.toBe(true);
  });

  /* One phone connection usually gets a whole /64. */
  it('counts every address in one IPv6 /64 together', async () => {
    const { store, incr } = await setup();

    await store.allows('2a02:c7c:5b2e:4d00:1c3f:9a2b:7e11:4c09');

    expect(incr).toHaveBeenNthCalledWith(
      1,
      `${prefix}:ip-hour:2a02:c7c:5b2e:4d00::/64`,
    );
  });
});
