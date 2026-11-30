import { readFileSync } from 'node:fs';

import { noRolesMessage } from '../cv.extract.ts';
import { type Fetch, type GitHubPull, statusMessage } from './github.ts';
import {
  type Context,
  cvSource,
  cvStatusMessage,
  docSource,
  pullsSource,
  toItem,
  withoutPlanReferences,
} from './sources.ts';

const captured = readFileSync('src/ask/fixtures/cv.html', 'utf8');

/* Real PRs from engaging, captured on 2026-11-30: one of Billy's, an agent's,
   the agent's monthly dependency routine, Dependabot, and an unmerged one. */
const pulls = JSON.parse(
  readFileSync('src/ask/fixtures/pulls.json', 'utf8'),
) as GitHubPull[];

const fetchedAt = new Date('2026-11-30T10:00:00.000Z');

const setup = ({
  response = () => new Response(captured),
}: { response?: () => Response | Promise<Response> } = {}) => {
  const fetchFn = vi
    .fn<Fetch>()
    .mockImplementation(async () => await response());
  const context: Context = {
    fetch: fetchFn,
    token: 'github_pat_test',
    siteUrl: 'https://www.engaging.engineering',
    now: () => fetchedAt,
  };

  return { context, fetchFn };
};

describe('cvSource', () => {
  it('reads the live CV page', async () => {
    const { context } = setup();

    await expect(cvSource(context)).resolves.toMatchObject({
      key: 'cv',
      prefix: 'cv:',
      ok: true,
      items: [
        {
          kind: 'cv',
          key: 'cv',
          url: 'https://www.engaging.engineering/cv',
          fetchedAt: '2026-11-30T10:00:00.000Z',
        },
      ],
    });
  });

  /* A CDN must not hand back the page from before the publish. */
  it('asks past any cache', async () => {
    const { context, fetchFn } = setup();

    await cvSource(context);

    expect(fetchFn).toHaveBeenNthCalledWith(
      1,
      'https://www.engaging.engineering/cv',
      {
        headers: { 'cache-control': 'no-cache' },
        signal: expect.any(AbortSignal),
      },
    );
  });

  it('fails when the site does not answer with the page', async () => {
    const { context } = setup({
      response: () => new Response('Bad Gateway', { status: 502 }),
    });

    await expect(cvSource(context)).resolves.toEqual({
      key: 'cv',
      prefix: 'cv:',
      ok: false,
      reason: `${cvStatusMessage} 502`,
    });
  });

  /* An error page or a skeleton is a failed read, never an empty CV, or the
     index would drop every CV chunk. */
  it('fails when the page has no roles', async () => {
    const { context } = setup({
      response: () =>
        new Response('<html><body><main>Loading</main></body></html>'),
    });

    await expect(cvSource(context)).resolves.toMatchObject({
      ok: false,
      reason: noRolesMessage,
    });
  });

  it('fails with whatever was thrown when it is not an Error', async () => {
    const { context } = setup({
      response: () => Promise.reject('socket hang up'),
    });

    await expect(cvSource(context)).resolves.toMatchObject({
      ok: false,
      reason: 'socket hang up',
    });
  });
});

describe('docSource', () => {
  it('reads a README from GitHub', async () => {
    const { context } = setup({
      response: () => new Response('# Engaging Service'),
    });

    await expect(
      docSource(context, 'engaging-service', 'README.md'),
    ).resolves.toEqual({
      key: 'doc:engaging-service/README.md',
      prefix: 'doc:engaging-service/README.md#',
      ok: true,
      items: [
        {
          kind: 'doc',
          key: 'doc:engaging-service/README.md',
          repo: 'engaging-service',
          path: 'README.md',
          markdown: '# Engaging Service',
          url: 'https://github.com/bcwatson22/engaging-service/blob/main/README.md',
          fetchedAt: '2026-11-30T10:00:00.000Z',
        },
      ],
    });
  });

  it('fails when GitHub refuses', async () => {
    const { context } = setup({
      response: () => new Response('Not Found', { status: 404 }),
    });

    await expect(
      docSource(context, 'engaging-service', 'README.md'),
    ).resolves.toMatchObject({ ok: false, reason: `${statusMessage} 404` });
  });
});

describe('pullsSource', () => {
  it('keeps merged PRs by Billy and by the agent, and nothing else', async () => {
    const { context } = setup({
      response: () => new Response(JSON.stringify(pulls)),
    });

    const source = await pullsSource(context, 'engaging');

    expect(
      source.ok ? source.items.map((item) => item.key) : source.reason,
    ).toEqual(['pr:engaging#114', 'pr:engaging#26', 'pr:engaging#21']);
  });

  it('fails when GitHub refuses', async () => {
    const { context } = setup({
      response: () => new Response('Forbidden', { status: 403 }),
    });

    await expect(pullsSource(context, 'engaging')).resolves.toEqual({
      key: 'pr:engaging',
      prefix: 'pr:engaging#',
      ok: false,
      reason: `${statusMessage} 403`,
    });
  });
});

describe('toItem', () => {
  const pull = (overrides: Partial<GitHubPull> = {}): GitHubPull => ({
    number: 26,
    title: 'Feat/status page only',
    body: 'Adds /status.',
    user: { login: 'bcwatson22', type: 'User' },
    merged_at: '2026-08-26T09:00:00Z',
    html_url: 'https://github.com/bcwatson22/engaging/pull/26',
    ...overrides,
  });

  it("reads a merged PR of Billy's", () => {
    expect(toItem('engaging')(pull())).toEqual([
      {
        kind: 'pr',
        key: 'pr:engaging#26',
        repo: 'engaging',
        number: 26,
        title: 'Feat/status page only',
        body: 'Adds /status.',
        author: 'billy',
        mergedAt: '2026-08-26T09:00:00Z',
        url: 'https://github.com/bcwatson22/engaging/pull/26',
      },
    ]);
  });

  it('attributes a PR the agent opened to the agent', () => {
    expect(
      toItem('engaging')(
        pull({ user: { login: 'claude[bot]', type: 'Bot' } }),
      )[0].author,
    ).toBe('agent');
  });

  it('reads a PR with no body as an empty one', () => {
    expect(toItem('engaging')(pull({ body: null }))[0].body).toBe('');
  });

  it.each([
    ['an unmerged PR', { merged_at: null }],
    ['a Dependabot PR', { user: { login: 'dependabot[bot]', type: 'Bot' } }],
    ['a PR from a deleted account', { user: null }],
    [
      'the monthly dependency routine',
      { title: 'chore: bump dependencies for November 2026' },
    ],
  ])('leaves out %s', (_label, overrides: Partial<GitHubPull>) => {
    expect(toItem('engaging')(pull(overrides))).toEqual([]);
  });
});

describe('withoutPlanReferences', () => {
  /* The line from #38 in engaging, which was the only one on 2026-11-30. */
  it('drops a line that names the private plan a PR came from', () => {
    expect(
      withoutPlanReferences(
        '- **Link:** file paths render a plain `<a>`.\n\nPlan: `.claude/plans/cv-in-site-and-page-transitions.md` (PR 1).\n\n## Test plan',
      ),
    ).toBe('- **Link:** file paths render a plain `<a>`.\n\n\n## Test plan');
  });

  it.each([
    ['in a list', '- Plan: `.claude/plans/x.md`'],
    ['in bold', '**Plan:** `.claude/plans/x.md`'],
    ['plural', 'Plans: `.claude/plans/a.md`, `.claude/plans/b.md`'],
    ['with Windows line endings', 'Plan: `.claude/plans/x.md`\r'],
  ])('drops a plan line written %s', (_label, line) => {
    expect(withoutPlanReferences(`Before.\n${line}\nAfter.`)).toBe(
      'Before.\nAfter.',
    );
  });

  /* Anywhere else, a person should read it, so the scan still sees it. */
  it('keeps a plan path mentioned in a sentence', () => {
    const body = 'This follows `.claude/plans/x.md` closely.';

    expect(withoutPlanReferences(body)).toBe(body);
  });

  it('keeps a Plan line that does not name a plan file', () => {
    const body = 'Plan: ship the status page first.';

    expect(withoutPlanReferences(body)).toBe(body);
  });

  it('strips the line before the PR is read', () => {
    expect(
      toItem('engaging')({
        number: 38,
        title:
          'feat: give the CV the site nav, and fold (site) into the root layout',
        body: 'Folds `(site)` into the root layout.\n\nPlan: `.claude/plans/cv-in-site-and-page-transitions.md` (PR 1).',
        user: { login: 'bcwatson22', type: 'User' },
        merged_at: '2026-09-15T10:00:00Z',
        html_url: 'https://github.com/bcwatson22/engaging/pull/38',
      })[0].body,
    ).toBe('Folds `(site)` into the root layout.\n\n');
  });
});
