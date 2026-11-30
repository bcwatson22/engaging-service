import type { Corpus, Report } from './corpus.ts';
import type { Chunk } from './corpus.types.ts';
import {
  type IndexClient,
  type Metadata,
  batchSize,
  maxPages,
  pageSize,
  planSource,
  readIndexed,
  syncCorpus,
} from './sync.ts';

const chunk = (id: string, hash = `hash-of-${id}`): Chunk => ({
  id,
  sourceKey: id.replace(/:\d+$/, ''),
  source: 'pr',
  title: `PR ${id}`,
  url: 'https://github.com/bcwatson22/engaging/pull/26',
  repo: 'engaging',
  author: 'billy',
  updatedAt: '2026-08-26T09:00:00Z',
  text: `The text of ${id}.`,
  hash,
});

const report = (overrides: Partial<Report> = {}): Report => ({
  key: 'pr:engaging',
  prefix: 'pr:engaging#',
  ok: true,
  items: 1,
  chunks: 1,
  ...overrides,
});

const corpus = (overrides: Partial<Corpus> = {}): Corpus => ({
  chunks: [chunk('pr:engaging#26:0')],
  sources: [report()],
  flagged: [],
  ...overrides,
});

/* A fake index holding `indexed` (id to hash), which answers range by prefix
   one page at a time, as Upstash does. */
const setup = ({
  indexed = {} as Record<string, string>,
  perPage = pageSize,
}: { indexed?: Record<string, string>; perPage?: number } = {}) => {
  const range = vi
    .fn<IndexClient['range']>()
    .mockImplementation(async ({ cursor, prefix }) => {
      const ids = Object.keys(indexed).filter((id) => id.startsWith(prefix));
      const start = Number(cursor);
      const end = start + perPage;

      return {
        nextCursor: end < ids.length ? String(end) : '',
        vectors: ids.slice(start, end).map((id) => ({
          id,
          metadata: { hash: indexed[id] } as Metadata,
        })),
      };
    });
  const upsert = vi.fn<IndexClient['upsert']>().mockResolvedValue('Success');
  const remove = vi
    .fn<IndexClient['delete']>()
    .mockImplementation(async (ids) => ({ deleted: ids.length }));

  return { client: { range, upsert, delete: remove }, range, upsert, remove };
};

const at = new Date('2026-11-30T03:40:00.000Z');

describe('syncCorpus', () => {
  it('upserts a chunk the index does not have, with its text and metadata', async () => {
    const { client, upsert } = setup();

    await syncCorpus(client, corpus());

    expect(upsert).toHaveBeenNthCalledWith(1, [
      {
        id: 'pr:engaging#26:0',
        data: 'The text of pr:engaging#26:0.',
        metadata: {
          sourceKey: 'pr:engaging#26',
          source: 'pr',
          title: 'PR pr:engaging#26:0',
          url: 'https://github.com/bcwatson22/engaging/pull/26',
          repo: 'engaging',
          author: 'billy',
          updatedAt: '2026-08-26T09:00:00Z',
          hash: 'hash-of-pr:engaging#26:0',
        },
      },
    ]);
  });

  /* The second run upserts nothing: the point of keeping the hashes. */
  it('skips a chunk whose hash has not changed', async () => {
    const { client, upsert } = setup({
      indexed: { 'pr:engaging#26:0': 'hash-of-pr:engaging#26:0' },
    });

    await syncCorpus(client, corpus());

    expect(upsert).not.toHaveBeenCalled();
  });

  it('upserts exactly the chunk that changed', async () => {
    const { client, upsert } = setup({
      indexed: {
        'pr:engaging#26:0': 'hash-of-pr:engaging#26:0',
        'pr:engaging#27:0': 'an older hash',
      },
    });

    await syncCorpus(
      client,
      corpus({
        chunks: [chunk('pr:engaging#26:0'), chunk('pr:engaging#27:0')],
      }),
    );

    expect(upsert.mock.calls.flat(2).map(({ id }) => id)).toEqual([
      'pr:engaging#27:0',
    ]);
  });

  it('deletes a chunk the source no longer produces', async () => {
    const { client, remove } = setup({
      indexed: {
        'pr:engaging#26:0': 'hash-of-pr:engaging#26:0',
        'pr:engaging#26:1': 'hash-of-pr:engaging#26:1',
      },
    });

    await syncCorpus(client, corpus());

    expect(remove).toHaveBeenNthCalledWith(1, ['pr:engaging#26:1']);
  });

  it('deletes nothing when nothing is stale', async () => {
    const { client, remove } = setup({
      indexed: { 'pr:engaging#26:0': 'hash-of-pr:engaging#26:0' },
    });

    await syncCorpus(client, corpus());

    expect(remove).not.toHaveBeenCalled();
  });

  /* A GitHub outage must not read as every PR having gone. */
  it('leaves a source that could not be read exactly as it was', async () => {
    const { client, range, upsert, remove } = setup({
      indexed: { 'pr:engaging#26:0': 'old' },
    });

    await syncCorpus(
      client,
      corpus({
        chunks: [],
        sources: [
          {
            ...report(),
            ok: false,
            items: 0,
            chunks: 0,
            reason: 'GitHub responded with status 503',
          },
        ],
      }),
    );

    expect([range, upsert, remove].map((fn) => fn.mock.calls.length)).toEqual([
      0, 0, 0,
    ]);
  });

  it("only touches chunks under each source's own prefix", async () => {
    const { client, remove } = setup({
      indexed: {
        'pr:engaging#26:0': 'hash-of-pr:engaging#26:0',
        'pr:engaging-service#13:0': 'belongs to another source',
      },
    });

    await syncCorpus(client, corpus());

    expect(remove).not.toHaveBeenCalled();
  });

  it('upserts in batches', async () => {
    const { client, upsert } = setup();
    const chunks = Array.from({ length: batchSize + 1 }, (_, index) =>
      chunk(`pr:engaging#${index}:0`),
    );

    await syncCorpus(client, corpus({ chunks }));

    expect(upsert.mock.calls.map(([batch]) => batch.length)).toEqual([
      batchSize,
      1,
    ]);
  });

  it('works out a run without writing anything when asked not to', async () => {
    const { client, upsert, remove } = setup({
      indexed: { 'pr:engaging#25:0': 'stale' },
    });

    const { run } = await syncCorpus(client, corpus(), { write: false });

    expect({
      run: [run.upserted, run.deleted],
      writes: upsert.mock.calls.length + remove.mock.calls.length,
    }).toEqual({ run: [1, 1], writes: 0 });
  });

  it('reports what the run did, in counts and keys', async () => {
    const { client } = setup({
      indexed: {
        'pr:engaging#26:0': 'hash-of-pr:engaging#26:0',
        'pr:engaging#25:0': 'stale',
      },
    });

    const { run } = await syncCorpus(
      client,
      corpus({
        chunks: [chunk('pr:engaging#26:0'), chunk('pr:engaging#27:0')],
        sources: [
          report({ items: 2, chunks: 2 }),
          {
            ...report({
              key: 'pr:engaging-worker',
              prefix: 'pr:engaging-worker#',
            }),
            ok: false,
            reason: 'timeout',
          },
        ],
        flagged: [
          {
            key: 'pr:engaging#28',
            flags: [{ kind: 'email', match: 'jane@example.com' }],
            fingerprint:
              '0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c',
          },
        ],
      }),
      { scope: 'all', now: () => at },
    );

    expect(run).toEqual({
      at: '2026-11-30T03:40:00.000Z',
      scope: 'all',
      sources: [
        {
          key: 'pr:engaging',
          upserted: 1,
          unchanged: 1,
          deleted: 1,
          withheld: 0,
        },
      ],
      failed: ['pr:engaging-worker'],
      flagged: ['pr:engaging#28'],
      upserted: 1,
      unchanged: 1,
      deleted: 1,
      withheld: 0,
    });
  });

  it('lists the ids it touched, for checking a run by hand', async () => {
    const { client } = setup({ indexed: { 'pr:engaging#25:0': 'stale' } });

    const { changes } = await syncCorpus(client, corpus());

    expect(changes).toEqual({
      'pr:engaging': {
        upserted: ['pr:engaging#26:0'],
        deleted: ['pr:engaging#25:0'],
      },
    });
  });

  it('dates the run now by default', async () => {
    vi.useFakeTimers({ now: at });

    const { client } = setup();
    const { run } = await syncCorpus(client, corpus());

    vi.useRealTimers();

    expect(run.at).toBe('2026-11-30T03:40:00.000Z');
  });
});

describe('planSource', () => {
  const indexedOf = (count: number) =>
    new Map(
      Array.from({ length: count }, (_, index) => [
        `pr:engaging#${index}:0`,
        `hash-of-pr:engaging#${index}:0`,
      ]),
    );
  const chunksOf = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      chunk(`pr:engaging#${index}:0`),
    );

  /* The shape of a read that half-worked, such as a PR list cut short. */
  it('withholds deletions when a source shrinks to less than half its size', () => {
    expect(planSource(chunksOf(4), indexedOf(10), false)).toMatchObject({
      remove: [],
      withheld: 6,
    });
  });

  it('deletes anyway when forced', () => {
    expect(planSource(chunksOf(4), indexedOf(10), true)).toMatchObject({
      remove: expect.arrayContaining(['pr:engaging#9:0']),
      withheld: 0,
    });
  });

  /* A README restructured under new headings: new ids, about as many chunks. */
  it('deletes the old ids of a source that was reorganised rather than cut', () => {
    const renamed = Array.from({ length: 10 }, (_, index) =>
      chunk(`pr:engaging#${index + 10}:0`),
    );

    expect(planSource(renamed, indexedOf(10), false).remove).toHaveLength(10);
  });

  it('fills an empty index without holding anything back', () => {
    expect(planSource(chunksOf(3), new Map(), false)).toMatchObject({
      unchanged: 0,
      withheld: 0,
    });
  });
});

describe('readIndexed', () => {
  it('reads every page of a source', async () => {
    const { client } = setup({
      perPage: 2,
      indexed: {
        'cv:profile:0': 'a',
        'cv:skills:0': 'b',
        'cv:qualifications:0': 'c',
      },
    });

    await expect(readIndexed(client, 'cv:')).resolves.toEqual(
      new Map([
        ['cv:profile:0', 'a'],
        ['cv:skills:0', 'b'],
        ['cv:qualifications:0', 'c'],
      ]),
    );
  });

  it('asks for metadata only, a page at a time', async () => {
    const { client, range } = setup();

    await readIndexed(client, 'cv:');

    expect(range).toHaveBeenNthCalledWith(1, {
      cursor: 0,
      limit: pageSize,
      prefix: 'cv:',
      includeMetadata: true,
    });
  });

  /* A vector upserted by hand, without metadata, reads as changed. */
  it('reads a vector with no metadata as having no hash', async () => {
    const range = vi
      .fn<IndexClient['range']>()
      .mockResolvedValue({ nextCursor: '', vectors: [{ id: 7 }] });

    await expect(
      readIndexed({ ...setup().client, range }, 'cv:'),
    ).resolves.toEqual(new Map([['7', undefined]]));
  });

  it('stops after the page cap however many cursors come back', async () => {
    const range = vi
      .fn<IndexClient['range']>()
      .mockResolvedValue({ nextCursor: 'more', vectors: [] });

    await readIndexed({ ...setup().client, range }, 'cv:');

    expect(range).toHaveBeenCalledTimes(maxPages);
  });
});
