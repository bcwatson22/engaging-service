import { owner } from './sources.constants.ts';

type Fetch = typeof fetch;

type GitHubPull = {
  number: number;
  title: string;
  body: string | null;
  user: { login: string; type: string } | null;
  merged_at: string | null;
  html_url: string;
};

const apiBase = 'https://api.github.com';
const statusMessage = 'GitHub responded with status';

/* The repos are public, so the token buys only a rate limit of our own:
   unauthenticated calls get 60 an hour per IP address, and Fly's outbound
   addresses can be shared with other apps. An index run makes about eight. */
const headersFor = (token: string, raw = false): Record<string, string> => ({
  accept: raw
    ? 'application/vnd.github.raw+json'
    : 'application/vnd.github+json',
  authorization: `Bearer ${token}`,
  'user-agent': 'engaging-service',
  'x-github-api-version': '2022-11-28',
});

/* Long enough for a slow GitHub, short enough that a hung request cannot
   hold a scheduled run open indefinitely. */
const timeoutMs = 15_000;

/* A cap on pages followed, so a malformed Link header cannot loop forever.
   At 100 a page this allows 2,000 PRs per repo; the busiest has about 120. */
const maxPages = 20;

const nextLinkPattern = /<([^>]+)>;\s*rel="next"/;

const nextLink = (header: string | null): string | undefined =>
  header ? nextLinkPattern.exec(header)?.[1] : undefined;

const request = async (
  fetchFn: Fetch,
  url: string,
  headers: Record<string, string>,
): Promise<Response> => {
  const response = await fetchFn(url, {
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) throw new Error(`${statusMessage} ${response.status}`);

  return response;
};

const fetchRepoFile = async (
  fetchFn: Fetch,
  token: string,
  repo: string,
  path: string,
): Promise<string> => {
  const response = await request(
    fetchFn,
    `${apiBase}/repos/${owner}/${repo}/contents/${path}`,
    headersFor(token, true),
  );

  return await response.text();
};

/* Closed PRs, newest first, merged or not. GitHub has no "merged" state to
   filter on, so the caller drops those with no merged_at. */
const fetchClosedPulls = async (
  fetchFn: Fetch,
  token: string,
  repo: string,
): Promise<GitHubPull[]> => {
  const pulls: GitHubPull[] = [];
  let url: string | undefined =
    `${apiBase}/repos/${owner}/${repo}/pulls?state=closed&per_page=100`;

  for (let page = 0; url && page < maxPages; page += 1) {
    const response = await request(fetchFn, url, headersFor(token));

    pulls.push(...((await response.json()) as GitHubPull[]));
    url = nextLink(response.headers.get('link'));
  }

  return pulls;
};

export {
  apiBase,
  fetchClosedPulls,
  fetchRepoFile,
  maxPages,
  nextLink,
  statusMessage,
};
export type { Fetch, GitHubPull };
