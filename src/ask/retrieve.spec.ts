import { FusionAlgorithm, QueryMode } from '@upstash/vector';

import {
  type QueryClient,
  candidates,
  defaultTopK,
  modes,
  optionsFor,
  retrieve,
  sourceKeyOf,
} from './retrieve.ts';
import type { Metadata } from './sync.ts';

const metadata = (sourceKey: string): Metadata => ({
  sourceKey,
  source: 'doc',
  title: 'README.md in engaging-worker > Engaging Worker > Why it exists',
  url: 'https://github.com/bcwatson22/engaging-worker/blob/main/README.md#why-it-exists',
  repo: 'engaging-worker',
  updatedAt: '2026-11-30T10:00:00.000Z',
  hash: 'a'.repeat(64),
});

const setup = ({
  matches = [
    {
      id: 'doc:engaging-worker/README.md#why-it-exists:0',
      score: 0.033,
      metadata: metadata('doc:engaging-worker/README.md#why-it-exists'),
      data: 'README.md in engaging-worker > Engaging Worker > Why it exists\n\nRendering moved out.',
    },
  ],
}: { matches?: Awaited<ReturnType<QueryClient['query']>> } = {}) => {
  const query = vi
    .fn<QueryClient['query']>()
    .mockImplementation(async ({ includeData }) =>
      matches.map(({ data, ...match }) =>
        includeData ? { ...match, data } : match,
      ),
    );

  return { client: { query }, query };
};

describe('retrieve', () => {
  it('returns the best chunks for a question, best first', async () => {
    const { client } = setup();

    await expect(
      retrieve(client, 'Why is there a separate Go worker?'),
    ).resolves.toEqual([
      {
        id: 'doc:engaging-worker/README.md#why-it-exists:0',
        sourceKey: 'doc:engaging-worker/README.md#why-it-exists',
        score: 0.033,
        title: 'README.md in engaging-worker > Engaging Worker > Why it exists',
        url: 'https://github.com/bcwatson22/engaging-worker/blob/main/README.md#why-it-exists',
      },
    ]);
  });

  it('searches wide, with metadata, by meaning alone, by default', async () => {
    const { client, query } = setup();

    await retrieve(client, 'Why is there a separate Go worker?');

    expect(query).toHaveBeenNthCalledWith(1, {
      data: 'Why is there a separate Go worker?',
      topK: candidates,
      includeMetadata: true,
      includeData: false,
      queryMode: QueryMode.DENSE,
    });
  });

  it('returns fifteen chunks by default', async () => {
    const matches = Array.from({ length: 20 }, (_, index) => ({
      id: `pr:engaging#${index}:0`,
      score: 1 - index / 100,
    }));
    const { client } = setup({ matches });

    await expect(
      retrieve(client, 'Why is there a separate Go worker?'),
    ).resolves.toHaveLength(defaultTopK);
  });

  it.each([
    [
      'rrf',
      { queryMode: QueryMode.HYBRID, fusionAlgorithm: FusionAlgorithm.RRF },
    ],
    [
      'dbsf',
      { queryMode: QueryMode.HYBRID, fusionAlgorithm: FusionAlgorithm.DBSF },
    ],
  ] as const)('searches in %s mode when asked', async (mode, options) => {
    const { client, query } = setup();

    await retrieve(client, 'Where is Billy based?', { mode, topK: 5 });

    expect(query).toHaveBeenNthCalledWith(1, {
      data: 'Where is Billy based?',
      topK: candidates,
      includeMetadata: true,
      includeData: false,
      ...options,
    });
  });

  /* The eval scores ids; the answer in phase 4 needs the words. */
  it('returns the text only when asked for it', async () => {
    const { client } = setup();

    const [hit] = await retrieve(client, 'Why a Go worker?', {
      withText: true,
    });

    expect(hit.text).toBe(
      'README.md in engaging-worker > Engaging Worker > Why it exists\n\nRendering moved out.',
    );
  });

  it('reads the source key from the id when a vector has no metadata', async () => {
    const { client } = setup({ matches: [{ id: 'cv:profile:0', score: 0.5 }] });

    await expect(retrieve(client, 'Where is Billy based?')).resolves.toEqual([
      {
        id: 'cv:profile:0',
        sourceKey: 'cv:profile',
        score: 0.5,
        title: '',
        url: '',
      },
    ]);
  });
});

describe('sourceKeyOf', () => {
  it.each([
    ['pr:engaging#26:3', 'pr:engaging#26'],
    ['doc:engaging/README.md#next:0', 'doc:engaging/README.md#next'],
    [
      'cv:havas-lynx/placement-developer-2012-07:0',
      'cv:havas-lynx/placement-developer-2012-07',
    ],
  ])('reads %s as %s', (id, expected) => {
    expect(sourceKeyOf(id)).toBe(expected);
  });
});

describe('modes', () => {
  it('offers a query setting for every mode', () => {
    expect(modes.map((mode) => optionsFor[mode].queryMode)).toEqual([
      QueryMode.DENSE,
      QueryMode.HYBRID,
      QueryMode.HYBRID,
    ]);
  });
});

describe('retrieve over a wide search', () => {
  const matches = Array.from({ length: 12 }, (_, index) => ({
    id: `pr:engaging#${index}:0`,
    score: 1 - index / 100,
  }));

  /* Upstash's approximate search can miss the best match at a small topK. */
  it('keeps only the best topK of the candidates', async () => {
    const { client } = setup({ matches });

    await expect(
      retrieve(client, 'Why a Go worker?', { topK: 3 }),
    ).resolves.toHaveLength(3);
  });

  it('asks for more than the candidate count when topK is larger', async () => {
    const { client, query } = setup({ matches });

    await retrieve(client, 'Why a Go worker?', { topK: candidates + 50 });

    expect(query.mock.calls[0][0].topK).toBe(candidates + 50);
  });
});
