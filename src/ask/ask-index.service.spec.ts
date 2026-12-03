import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';

import { AskIndexService, retryGaps } from './ask-index.service.ts';
import { type Corpus, buildCorpus } from './corpus.ts';
import { RunStore } from './run.store.ts';
import {
  type Changes,
  type IndexClient,
  type Run,
  syncCorpus,
} from './sync.ts';
import { vectorIndex } from './vector-index.ts';

vi.mock('./corpus.ts', () => ({
  buildCorpus: vi.fn<typeof import('./corpus.ts').buildCorpus>(),
}));
vi.mock('./sync.ts', () => ({
  syncCorpus: vi.fn<typeof import('./sync.ts').syncCorpus>(),
}));

const config = {
  GITHUB_TOKEN: 'github_pat_test',
  SITE_URL: 'https://www.engaging.engineering',
};

const corpus: Corpus = {
  chunks: [],
  sources: [
    { key: 'cv', prefix: 'cv:', ok: true, items: 1, chunks: 13 },
    {
      key: 'pr:engaging-worker',
      prefix: 'pr:engaging-worker#',
      ok: false,
      items: 0,
      chunks: 0,
      reason: 'GitHub responded with status 503',
    },
  ],
  flagged: [],
};

const run = (overrides: Partial<Run> = {}): Run => ({
  at: '2026-11-30T03:40:00.000Z',
  scope: 'all',
  sources: [],
  failed: ['pr:engaging-worker'],
  flagged: [],
  upserted: 0,
  unchanged: 13,
  deleted: 0,
  withheld: 0,
  ...overrides,
});

/* The CV changed on this try: the publish has reached the live page. */
const changed = run({ scope: 'cv', upserted: 1, unchanged: 12 });

/* `outcomes` are what each sync resolves to in turn; an Error rejects. */
const setup = async ({
  acquired = [true] as boolean[],
  outcomes = [run()] as (Run | Error)[],
} = {}) => {
  const locks = [...acquired];
  const results = [...outcomes];

  const acquire = vi
    .fn<(runId: string) => Promise<boolean>>()
    .mockImplementation(async () => locks.shift() ?? true);
  const release = vi.fn<(runId: string) => Promise<void>>().mockResolvedValue();
  const record = vi.fn<(run: Run) => Promise<void>>().mockResolvedValue();
  const bumpVersion = vi.fn<() => Promise<void>>().mockResolvedValue();
  const index: IndexClient = {
    range: vi.fn<IndexClient['range']>(),
    upsert: vi.fn<IndexClient['upsert']>(),
    delete: vi.fn<IndexClient['delete']>(),
  };

  vi.mocked(buildCorpus).mockResolvedValue(corpus);
  vi.mocked(syncCorpus).mockImplementation(async () => {
    const next = results.shift() ?? run();

    if (next instanceof Error) throw next;

    return { run: next, changes: {} };
  });

  const module = await Test.createTestingModule({
    providers: [
      AskIndexService,
      { provide: vectorIndex, useValue: index },
      {
        provide: RunStore,
        useValue: { acquire, release, record, bumpVersion },
      },
      {
        provide: ConfigService,
        useValue: { get: (key: keyof typeof config) => config[key] },
      },
    ],
  }).compile();

  return {
    service: module.get(AskIndexService),
    acquire,
    release,
    record,
    bumpVersion,
    index,
  };
};

const syncedScopes = (): unknown[] =>
  vi.mocked(syncCorpus).mock.calls.map(([, , options]) => options?.scope);

describe('AskIndexService', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.useRealTimers());

  describe('reindex', () => {
    it('reads every source by default, with the configured token and site', async () => {
      const { service } = await setup();

      await service.reindex();

      expect(buildCorpus).toHaveBeenNthCalledWith(
        1,
        {
          fetch,
          token: 'github_pat_test',
          siteUrl: 'https://www.engaging.engineering',
          now: expect.any(Function),
        },
        'all',
      );
    });

    it('dates what it reads at the time of the run', async () => {
      vi.useFakeTimers({ now: new Date('2026-11-30T03:40:00.000Z') });
      const { service } = await setup();

      await service.reindex();

      expect(vi.mocked(buildCorpus).mock.calls[0][0].now()).toEqual(
        new Date('2026-11-30T03:40:00.000Z'),
      );
    });

    it('brings the index in step with what it read', async () => {
      const { service, index } = await setup();

      await service.reindex({ scope: 'cv', force: true });

      expect(syncCorpus).toHaveBeenNthCalledWith(1, index, corpus, {
        scope: 'cv',
        force: true,
      });
    });

    it('leaves cached answers alone after a run that changed nothing', async () => {
      const { service, bumpVersion } = await setup();

      await service.reindex();

      expect(bumpVersion).not.toHaveBeenCalled();
    });

    it.each([
      ['upserted', { upserted: 1 }],
      ['deleted', { deleted: 1 }],
    ])(
      'moves the index on a version after a run that %s a chunk',
      async (_label, overrides) => {
        const { service, bumpVersion } = await setup({
          outcomes: [run(overrides)],
        });

        await service.reindex();

        expect(bumpVersion).toHaveBeenCalledTimes(1);
      },
    );

    it('keeps a record of the run', async () => {
      const { service, record } = await setup();

      await service.reindex();

      expect(record).toHaveBeenNthCalledWith(1, run());
    });

    it('returns the run', async () => {
      const { service } = await setup();

      await expect(service.reindex()).resolves.toEqual(run());
    });

    it('releases the lock it took', async () => {
      const { service, acquire, release } = await setup();

      await service.reindex();

      expect(release).toHaveBeenNthCalledWith(1, acquire.mock.calls[0][0]);
    });

    /* A run that dies must not hold the lock for its full ten minutes. */
    it('releases the lock when the run fails', async () => {
      const { service, release } = await setup({
        outcomes: [new Error('Upstash responded with 500')],
      });

      await expect(service.reindex()).rejects.toThrow(
        'Upstash responded with 500',
      );
      expect(release).toHaveBeenCalledTimes(1);
    });

    it('stands aside while another run holds the lock', async () => {
      const { service } = await setup({ acquired: [false] });

      await expect(service.reindex()).resolves.toBe('busy');
    });

    it('reads nothing while another run holds the lock', async () => {
      const { service } = await setup({ acquired: [false] });

      await service.reindex();

      expect(buildCorpus).not.toHaveBeenCalled();
    });
  });

  describe('nightly', () => {
    it('re-indexes everything', async () => {
      const { service } = await setup();

      await service.nightly();

      expect(syncedScopes()).toEqual(['all']);
    });

    /* Logged and left for tomorrow, as the link sweep does. */
    it('does not throw when the run fails', async () => {
      const { service } = await setup({ outcomes: [new Error('timeout')] });

      await expect(service.nightly()).resolves.toBeUndefined();
    });

    it('does not throw when something other than an Error is thrown', async () => {
      const { service } = await setup();

      vi.mocked(syncCorpus).mockRejectedValueOnce('socket hang up');

      await expect(service.nightly()).resolves.toBeUndefined();
    });
  });

  describe('start', () => {
    it('starts a run without waiting for it', async () => {
      const { service, record } = await setup();

      service.start(false);
      await vi.waitFor(() => expect(record).toHaveBeenCalledTimes(1));

      expect(syncCorpus).toHaveBeenNthCalledWith(1, expect.anything(), corpus, {
        scope: 'all',
        force: false,
      });
    });

    it('passes force through', async () => {
      const { service, record } = await setup();

      service.start(true);
      await vi.waitFor(() => expect(record).toHaveBeenCalledTimes(1));

      expect(vi.mocked(syncCorpus).mock.calls[0][2]).toEqual({
        scope: 'all',
        force: true,
      });
    });

    it('swallows a failure rather than leaving it unhandled', async () => {
      const { service, release } = await setup({
        outcomes: [new Error('timeout')],
      });

      service.start(false);

      await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1));
    });
  });

  describe('afterPublish', () => {
    it('waits before looking, so the site can revalidate first', async () => {
      vi.useFakeTimers();
      const { service } = await setup({ outcomes: [changed] });

      service.afterPublish();
      await vi.advanceTimersByTimeAsync(retryGaps[0] - 1);

      expect(syncCorpus).not.toHaveBeenCalled();
    });

    it('re-indexes only the CV', async () => {
      vi.useFakeTimers();
      const { service } = await setup({ outcomes: [changed] });

      service.afterPublish();
      await vi.advanceTimersByTimeAsync(retryGaps[0]);

      expect(syncedScopes()).toEqual(['cv']);
    });

    it('stops once the CV has changed', async () => {
      vi.useFakeTimers();
      const { service } = await setup({ outcomes: [changed] });

      service.afterPublish();
      await vi.runAllTimersAsync();

      expect(syncCorpus).toHaveBeenCalledTimes(1);
    });

    it('stops once a CV chunk has gone', async () => {
      vi.useFakeTimers();
      const { service } = await setup({
        outcomes: [run({ scope: 'cv', deleted: 1 })],
      });

      service.afterPublish();
      await vi.runAllTimersAsync();

      expect(syncCorpus).toHaveBeenCalledTimes(1);
    });

    it('tries again until the change arrives', async () => {
      vi.useFakeTimers();
      const { service } = await setup({
        outcomes: [run({ scope: 'cv' }), run({ scope: 'cv' }), changed],
      });

      service.afterPublish();
      await vi.runAllTimersAsync();

      expect(syncCorpus).toHaveBeenCalledTimes(3);
    });

    /* A publish that changes nothing visible ends quietly. */
    it('gives up after the last try', async () => {
      vi.useFakeTimers();
      const { service } = await setup({
        outcomes: retryGaps.map(() => run({ scope: 'cv' })),
      });

      service.afterPublish();
      await vi.runAllTimersAsync();

      expect(syncCorpus).toHaveBeenCalledTimes(retryGaps.length);
    });

    it('tries again when another run held the lock', async () => {
      vi.useFakeTimers();
      const { service } = await setup({
        acquired: [false, true],
        outcomes: [changed],
      });

      service.afterPublish();
      await vi.runAllTimersAsync();

      expect(syncCorpus).toHaveBeenCalledTimes(1);
    });

    it('tries again when a try fails', async () => {
      vi.useFakeTimers();
      const { service } = await setup({
        outcomes: [new Error('timeout'), changed],
      });

      service.afterPublish();
      await vi.runAllTimersAsync();

      expect(syncCorpus).toHaveBeenCalledTimes(2);
    });

    it('starts again from the first try when another publish arrives', async () => {
      vi.useFakeTimers();
      const { service } = await setup({
        outcomes: [run({ scope: 'cv' }), changed],
      });

      service.afterPublish();
      await vi.advanceTimersByTimeAsync(retryGaps[0] + retryGaps[1] - 1);
      service.afterPublish();
      await vi.runAllTimersAsync();

      expect(syncCorpus).toHaveBeenCalledTimes(2);
    });

    /* Otherwise the old set's next try runs alongside the new set. */
    it('does not follow on from a try that was running when the next publish arrived', async () => {
      vi.useFakeTimers();
      let finish: (value: { run: Run; changes: Changes }) => void = () => {};
      const { service } = await setup();

      vi.mocked(syncCorpus)
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finish = resolve;
            }),
        )
        .mockResolvedValue({ run: changed, changes: {} });

      service.afterPublish();
      await vi.advanceTimersByTimeAsync(retryGaps[0]);
      service.afterPublish();
      finish({ run: run({ scope: 'cv' }), changes: {} });
      await vi.runAllTimersAsync();

      expect(syncCorpus).toHaveBeenCalledTimes(2);
    });

    it('cancels a pending try when the app shuts down', async () => {
      vi.useFakeTimers();
      const { service } = await setup({ outcomes: [changed] });

      service.afterPublish();
      service.onModuleDestroy();
      await vi.runAllTimersAsync();

      expect(syncCorpus).not.toHaveBeenCalled();
    });
  });
});
