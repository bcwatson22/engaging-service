import { Test } from '@nestjs/testing';

import { redisClient } from '../redis/redis.module';
import {
  AnswerCacheStore,
  isStored,
  prefix,
  ttlSeconds,
} from './answer-cache.store.ts';
import type { AnswerEvent } from './answer.ts';
import { versionKey } from './run.store.ts';

const stored: AnswerEvent[] = [
  {
    type: 'delta',
    text: 'The worker is in Go because headless Chrome is cheaper to drive from it.',
  },
  {
    type: 'citation',
    title: 'README.md in engaging-worker > Engaging Worker > Why it exists',
    url: 'https://github.com/bcwatson22/engaging-worker/blob/main/README.md#why-it-exists',
  },
  { type: 'done' },
];

/* get resolves the version first, then the stored answer. */
const setup = async ({
  version = '7' as string | null,
  answer = JSON.stringify(stored) as string | null,
} = {}) => {
  const get = vi
    .fn<(key: string) => Promise<string | null>>()
    .mockImplementation(async (key) => (key === versionKey ? version : answer));
  const set = vi
    .fn<(...args: unknown[]) => Promise<string>>()
    .mockResolvedValue('OK');

  const module = await Test.createTestingModule({
    providers: [
      { provide: redisClient, useValue: { get, set } },
      AnswerCacheStore,
    ],
  }).compile();

  return { store: module.get(AnswerCacheStore), get, set };
};

describe('AnswerCacheStore', () => {
  beforeEach(() => vi.clearAllMocks());

  describe('lookup', () => {
    it('returns a stored answer', async () => {
      const { store } = await setup();

      await expect(store.lookup('go-worker')).resolves.toEqual({
        hit: true,
        events: stored,
      });
    });

    /* A run that changed the corpus moves the version on, so old answers
       stop being found. */
    it("looks the answer up under the index's current version", async () => {
      const { store, get } = await setup();

      await store.lookup('go-worker');

      expect(get).toHaveBeenNthCalledWith(2, `${prefix}:go-worker:7`);
    });

    it('reads an index that has never changed as version 0', async () => {
      const { store } = await setup({ version: null, answer: null });

      await expect(store.lookup('go-worker')).resolves.toEqual({
        hit: false,
        version: '0',
      });
    });

    it('misses when nothing is stored, saying which version to store under', async () => {
      const { store } = await setup({ answer: null });

      await expect(store.lookup('go-worker')).resolves.toEqual({
        hit: false,
        version: '7',
      });
    });

    it.each([
      ['unreadable', 'not json'],
      ['not a stored answer', JSON.stringify([{ type: 'reset' }])],
    ])('misses when what is stored is %s', async (_label, answer) => {
      const { store } = await setup({ answer });

      await expect(store.lookup('go-worker')).resolves.toMatchObject({
        hit: false,
      });
    });
  });

  describe('store', () => {
    it('stores an answer under the version it was looked up at, for a month', async () => {
      const { store, set } = await setup();

      await store.store('go-worker', '7', stored);

      expect(set).toHaveBeenNthCalledWith(
        1,
        `${prefix}:go-worker:7`,
        JSON.stringify(stored),
        'EX',
        ttlSeconds,
      );
    });
  });
});

describe('isStored', () => {
  it('accepts text, citations and a final done', () => {
    expect(isStored(stored)).toBe(true);
  });

  it.each([
    ['an empty list', []],
    ['something that is not a list', { type: 'done' }],
    ['an answer that does not finish', stored.slice(0, 2)],
    ['an answer that was withdrawn', [{ type: 'reset' }, { type: 'done' }]],
    [
      'an answer that failed',
      [{ type: 'error', reason: 'failed' }, { type: 'done' }],
    ],
    ['text that is not text', [{ type: 'delta', text: 7 }, { type: 'done' }]],
    [
      'a citation with no url',
      [{ type: 'citation', title: 'x' }, { type: 'done' }],
    ],
    ['something that is not an event', [null, { type: 'done' }]],
  ])('refuses %s', (_label, value) => {
    expect(isStored(value)).toBe(false);
  });
});
