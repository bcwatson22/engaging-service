import type { Item, PullItem, Source } from '../corpus.types.ts';
import { extractCv } from '../cv.extract.ts';
import {
  type Fetch,
  type GitHubPull,
  fetchClosedPulls,
  fetchRepoFile,
} from './github.ts';
import { authors, cvPath, excludedTitles, owner } from './sources.constants.ts';

type Context = {
  fetch: Fetch;
  token: string;
  siteUrl: string;
  now: () => Date;
};

const cvStatusMessage = 'The site responded with status';

/* Every failure becomes a failed source carrying its reason, never an empty
   one. The caller can then index everything else and, later, leave this
   source's existing chunks alone rather than deleting them. */
const settle = async (
  key: string,
  prefix: string,
  read: () => Promise<Item[]>,
): Promise<Source> => {
  try {
    return { key, prefix, ok: true, items: await read() };
  } catch (error) {
    return {
      key,
      prefix,
      ok: false,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
};

/* The live page rather than Hygraph: it is what visitors see, and this
   service deliberately holds no CMS credentials. no-cache so a CDN cannot
   hand back the version from before the publish that triggered the run. */
const cvSource = async ({ fetch, siteUrl, now }: Context): Promise<Source> =>
  await settle('cv', 'cv:', async () => {
    const url = `${siteUrl}${cvPath}`;
    const response = await fetch(url, {
      headers: { 'cache-control': 'no-cache' },
      signal: AbortSignal.timeout(15_000),
    });

    if (!response.ok) throw new Error(`${cvStatusMessage} ${response.status}`);

    return [
      {
        kind: 'cv',
        key: 'cv',
        cv: extractCv(await response.text()),
        url,
        fetchedAt: now().toISOString(),
      },
    ];
  });

const docSource = async (
  { fetch, token, now }: Context,
  repo: string,
  path: string,
): Promise<Source> => {
  const key = `doc:${repo}/${path}`;

  return await settle(key, `${key}#`, async () => [
    {
      kind: 'doc',
      key,
      repo,
      path,
      markdown: await fetchRepoFile(fetch, token, repo, path),
      url: `https://github.com/${owner}/${repo}/blob/main/${path}`,
      fetchedAt: now().toISOString(),
    },
  ]);
};

/* Billy's PRs sometimes end with a line naming the private plan they came
   from ("Plan: `.claude/plans/x.md` (PR 1)."). The plans are gitignored, so
   the line tells a visitor nothing they can follow, and left in it gets the
   whole PR held back by the scan. Only a line that starts "Plan:" goes; a
   plan path anywhere else is still flagged for a person to read. Agreed with
   Billy on 2026-11-30, when #38 in engaging was the only PR it affected. */
const planReferencePattern =
  /^[ \t]*(?:[-*][ \t]+)?(?:\*\*)?Plans?:(?:\*\*)?[ \t]+[^\n]*\.claude\/plans\/[^\n]*(?:\n|$)/gim;

const withoutPlanReferences = (body: string): string =>
  body.replace(planReferencePattern, '');

const toItem =
  (repo: string) =>
  (pull: GitHubPull): PullItem[] => {
    const author = pull.user ? authors[pull.user.login] : undefined;

    if (!pull.merged_at || !author) return [];
    if (excludedTitles.some((pattern) => pattern.test(pull.title))) return [];

    return [
      {
        kind: 'pr',
        key: `pr:${repo}#${pull.number}`,
        repo,
        number: pull.number,
        title: pull.title,
        body: withoutPlanReferences(pull.body ?? ''),
        author,
        mergedAt: pull.merged_at,
        url: pull.html_url,
      },
    ];
  };

const pullsSource = async (
  { fetch, token }: Context,
  repo: string,
): Promise<Source> =>
  await settle(`pr:${repo}`, `pr:${repo}#`, async () =>
    (await fetchClosedPulls(fetch, token, repo)).flatMap(toItem(repo)),
  );

export {
  cvSource,
  cvStatusMessage,
  docSource,
  pullsSource,
  toItem,
  withoutPlanReferences,
};
export type { Context };
