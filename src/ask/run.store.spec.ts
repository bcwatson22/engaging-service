import { Test } from '@nestjs/testing';

import { redisClient } from '../redis/redis.module';
import {
  RunStore,
  lastKey,
  lockKey,
  lockSeconds,
  releaseScript,
  versionKey,
} from './run.store.ts';
import type { Run } from './sync.ts';

const runId = '6f1c2a9e-3b4d-4e5f-8a7b-9c0d1e2f3a4b';

const run: Run = {
  at: '2026-11-30T03:40:00.000Z',
  scope: 'all',
  sources: [{ key: 'cv', upserted: 1, unchanged: 12, deleted: 0, withheld: 0 }],
  failed: [],
  flagged: [],
  upserted: 1,
  unchanged: 12,
  deleted: 0,
  withheld: 0,
};

const setup = async ({ setReply = 'OK' as string | null } = {}) => {
  const set = vi
    .fn<(...args: unknown[]) => Promise<string | null>>()
    .mockResolvedValue(setReply);
  const evalScript = vi
    .fn<(...args: unknown[]) => Promise<number>>()
    .mockResolvedValue(1);
  const incr = vi.fn<(key: string) => Promise<number>>().mockResolvedValue(2);

  const module = await Test.createTestingModule({
    providers: [
      { provide: redisClient, useValue: { set, eval: evalScript, incr } },
      RunStore,
    ],
  }).compile();

  return { store: module.get(RunStore), set, evalScript, incr };
};

describe('RunStore', () => {
  beforeEach(() => vi.clearAllMocks());

  it('takes the lock when nobody holds it', async () => {
    const { store } = await setup();

    await expect(store.acquire(runId)).resolves.toBe(true);
  });

  it('takes the lock only if it is free, and only for a while', async () => {
    const { store, set } = await setup();

    await store.acquire(runId);

    expect(set).toHaveBeenNthCalledWith(
      1,
      lockKey,
      runId,
      'EX',
      lockSeconds,
      'NX',
    );
  });

  it('refuses the lock while another run holds it', async () => {
    const { store } = await setup({ setReply: null });

    await expect(store.acquire(runId)).resolves.toBe(false);
  });

  /* A plain DEL could free a lock that expired and was taken by the next run. */
  it('releases the lock only if this run still holds it', async () => {
    const { store, evalScript } = await setup();

    await store.release(runId);

    expect(evalScript).toHaveBeenNthCalledWith(
      1,
      releaseScript,
      1,
      lockKey,
      runId,
    );
  });

  it('keeps the last run', async () => {
    const { store, set } = await setup();

    await store.record(run);

    expect(set).toHaveBeenNthCalledWith(1, lastKey, JSON.stringify(run));
  });

  /* So cached answers built from the old corpus stop being served. */
  it('moves the index on to a new version', async () => {
    const { store, incr } = await setup();

    await store.bumpVersion();

    expect(incr).toHaveBeenNthCalledWith(1, versionKey);
  });
});
