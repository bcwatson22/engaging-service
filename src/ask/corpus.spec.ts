import { readFileSync } from 'node:fs';

import { buildCorpus } from './corpus.ts';
import type { Fetch } from './sources/github.ts';
import type { Context } from './sources/sources.ts';

/* One PR cleared by Billy, pinned to the text he read, so the clearing path
   is exercised without depending on the real list. Built inside the factory
   because vi.mock is hoisted above everything else in the file. */
vi.mock('./sources/sources.constants.ts', async (importOriginal) => {
  const { createHash } = await import('node:crypto');
  const read =
    'feat: change 3\nThis follows `.claude/plans/ask-my-work.md` closely.';

  return {
    ...(await importOriginal<
      typeof import('./sources/sources.constants.ts')
    >()),
    cleared: {
      'pr:engaging-service#3': {
        fingerprint: createHash('sha256').update(read).digest('hex'),
        reason: 'Names the plan file in passing; nothing in it.',
      },
    },
  };
});

const clearedBody = 'This follows `.claude/plans/ask-my-work.md` closely.';

const captured = readFileSync('src/ask/fixtures/cv.html', 'utf8');

const pull = (number: number, body: string) => ({
  number,
  title: `feat: change ${number}`,
  body,
  user: { login: 'bcwatson22', type: 'User' },
  merged_at: '2026-08-17T11:17:09Z',
  html_url: `https://github.com/bcwatson22/engaging/pull/${number}`,
});

/* Answers like the live sources, by URL. `edited` is the cleared PR's body
   as GitHub now returns it. */
const route = (url: string, edited: string): Response => {
  if (url === 'https://www.engaging.engineering/cv')
    return new Response(captured);
  if (url.endsWith('/contents/README.md'))
    return new Response('# Readme\n\nText.');
  if (url.includes('/engaging-worker/pulls'))
    return new Response('Service Unavailable', { status: 503 });
  if (url.includes('/engaging-service/pulls'))
    return new Response(
      JSON.stringify([
        pull(3, edited),
        pull(2, 'Ask jane@example.com about it.'),
      ]),
    );

  return new Response(JSON.stringify([pull(1, 'Why it changed.')]));
};

const setup = ({ edited = clearedBody } = {}) => {
  const fetchFn = vi
    .fn<Fetch>()
    .mockImplementation(async (input) => route(String(input), edited));
  const context: Context = {
    fetch: fetchFn,
    token: 'github_pat_test',
    siteUrl: 'https://www.engaging.engineering',
    now: () => new Date('2026-11-30T10:00:00.000Z'),
  };

  return { context, fetchFn };
};

describe('buildCorpus', () => {
  it('reports every source, in the order it read them', async () => {
    const { context } = setup();

    const { sources } = await buildCorpus(context);

    expect(sources.map(({ key, ok }) => [key, ok])).toEqual([
      ['cv', true],
      ['doc:engaging/README.md', true],
      ['pr:engaging', true],
      ['doc:engaging-service/README.md', true],
      ['pr:engaging-service', true],
      ['doc:engaging-worker/README.md', true],
      ['pr:engaging-worker', false],
    ]);
  });

  /* So phase 2 can leave this source's chunks alone instead of deleting
     them. */
  it('reports a failed source with its reason and no chunks', async () => {
    const { context } = setup();

    const { sources } = await buildCorpus(context);

    expect(sources.at(-1)).toEqual({
      key: 'pr:engaging-worker',
      prefix: 'pr:engaging-worker#',
      ok: false,
      items: 0,
      chunks: 0,
      reason: 'GitHub responded with status 503',
    });
  });

  it('counts the items and chunks each source produced', async () => {
    const { context } = setup();

    const { sources } = await buildCorpus(context);

    expect(sources[2]).toEqual({
      key: 'pr:engaging',
      prefix: 'pr:engaging#',
      ok: true,
      items: 1,
      chunks: 1,
    });
  });

  it('chunks everything that passed the scan', async () => {
    const { context } = setup();

    const { chunks, sources } = await buildCorpus(context);

    expect(chunks).toHaveLength(
      sources.reduce((total, source) => total + source.chunks, 0),
    );
  });

  it('holds back a flagged item and says why', async () => {
    const { context } = setup();

    const { flagged, chunks } = await buildCorpus(context);

    expect({
      flagged,
      indexed: chunks.some(
        ({ sourceKey }) => sourceKey === 'pr:engaging-service#2',
      ),
    }).toEqual({
      flagged: [
        {
          key: 'pr:engaging-service#2',
          flags: [{ kind: 'email', match: 'jane@example.com' }],
          fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
      ],
      indexed: false,
    });
  });

  it('indexes an item Billy has cleared', async () => {
    const { context } = setup();

    const { chunks } = await buildCorpus(context);

    expect(chunks.map(({ sourceKey }) => sourceKey)).toContain(
      'pr:engaging-service#3',
    );
  });

  /* A clearance covers the text Billy read, not whatever the PR says later. */
  it('scans a cleared item again once its text has changed', async () => {
    const { context } = setup({
      edited: `${clearedBody}\n\nAlso, ask jane@example.com.`,
    });

    const { flagged } = await buildCorpus(context);

    expect(flagged.map(({ key }) => key)).toContain('pr:engaging-service#3');
  });

  /* A CMS publish only changes the CV. */
  it('reads only the CV when asked to', async () => {
    const { context, fetchFn } = setup();

    const { sources } = await buildCorpus(context, 'cv');

    expect({
      sources: sources.map(({ key }) => key),
      fetches: fetchFn.mock.calls.length,
    }).toEqual({ sources: ['cv'], fetches: 1 });
  });

  it('reads the sources one after another', async () => {
    const { context, fetchFn } = setup();

    await buildCorpus(context);

    expect(fetchFn).toHaveBeenCalledTimes(7);
  });
});
