import {
  type Fetch,
  type GitHubPull,
  apiBase,
  fetchClosedPulls,
  fetchRepoFile,
  maxPages,
  nextLink,
  statusMessage,
} from './github.ts';

const token = 'github_pat_test';

const pull = (number: number): GitHubPull => ({
  number,
  title: `feat: change ${number}`,
  body: 'Why it changed.',
  user: { login: 'bcwatson22', type: 'User' },
  merged_at: '2026-08-17T11:17:09Z',
  html_url: `https://github.com/bcwatson22/engaging/pull/${number}`,
});

const pageUrl = (page: number): string =>
  `${apiBase}/repositories/1/pulls?state=closed&per_page=100&page=${page}`;

/* GitHub's own Link header shape: next and last, and on later pages prev and
   first as well. A single page gets no header at all. */
const linkFor = (page: number, last: number): string | undefined => {
  if (last === 1) return undefined;

  return page < last
    ? `<${pageUrl(page + 1)}>; rel="next", <${pageUrl(last)}>; rel="last"`
    : `<${pageUrl(page - 1)}>; rel="prev", <${pageUrl(1)}>; rel="first"`;
};

/* Answers like GitHub, by URL: a file from the contents API, or the next page
   of closed PRs. */
const setup = ({
  file = '# Engaging Service',
  pages = [[pull(2), pull(1)]],
  status = 200,
  endless = false,
}: {
  file?: string;
  pages?: GitHubPull[][];
  status?: number;
  endless?: boolean;
} = {}) => {
  let served = 0;

  const fetchFn = vi.fn<Fetch>().mockImplementation(async (input) => {
    if (String(input).includes('/contents/'))
      return new Response(status === 200 ? file : 'Not Found', { status });

    served += 1;

    const link = endless
      ? `<${pageUrl(served + 1)}>; rel="next"`
      : linkFor(served, pages.length);

    return new Response(JSON.stringify(pages[served - 1] ?? []), {
      status,
      headers: link ? { link } : {},
    });
  });

  return { fetchFn };
};

describe('fetchRepoFile', () => {
  it('asks for the file raw, with the token', async () => {
    const { fetchFn } = setup();

    await fetchRepoFile(fetchFn, token, 'engaging-service', 'README.md');

    expect(fetchFn).toHaveBeenNthCalledWith(
      1,
      `${apiBase}/repos/bcwatson22/engaging-service/contents/README.md`,
      {
        headers: {
          accept: 'application/vnd.github.raw+json',
          authorization: `Bearer ${token}`,
          'user-agent': 'engaging-service',
          'x-github-api-version': '2022-11-28',
        },
        signal: expect.any(AbortSignal),
      },
    );
  });

  it('returns the file', async () => {
    const { fetchFn } = setup();

    await expect(
      fetchRepoFile(fetchFn, token, 'engaging-service', 'README.md'),
    ).resolves.toBe('# Engaging Service');
  });

  it('throws when GitHub refuses', async () => {
    const { fetchFn } = setup({ status: 404 });

    await expect(
      fetchRepoFile(fetchFn, token, 'engaging-service', 'CLAUDE.md'),
    ).rejects.toThrow(`${statusMessage} 404`);
  });
});

describe('fetchClosedPulls', () => {
  it('reads a single page', async () => {
    const { fetchFn } = setup();

    await expect(fetchClosedPulls(fetchFn, token, 'engaging')).resolves.toEqual(
      [pull(2), pull(1)],
    );
  });

  it('asks for closed PRs a hundred at a time, with the token', async () => {
    const { fetchFn } = setup();

    await fetchClosedPulls(fetchFn, token, 'engaging');

    expect(fetchFn).toHaveBeenNthCalledWith(
      1,
      `${apiBase}/repos/bcwatson22/engaging/pulls?state=closed&per_page=100`,
      {
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${token}`,
          'user-agent': 'engaging-service',
          'x-github-api-version': '2022-11-28',
        },
        signal: expect.any(AbortSignal),
      },
    );
  });

  it('follows the next link until there is none', async () => {
    const { fetchFn } = setup({
      pages: [[pull(3)], [pull(2)], [pull(1)]],
    });

    await expect(fetchClosedPulls(fetchFn, token, 'engaging')).resolves.toEqual(
      [pull(3), pull(2), pull(1)],
    );
  });

  /* A malformed Link header must not loop forever. */
  it('stops after the page cap however many next links there are', async () => {
    const { fetchFn } = setup({ endless: true });

    await fetchClosedPulls(fetchFn, token, 'engaging');

    expect(fetchFn).toHaveBeenCalledTimes(maxPages);
  });

  it('throws when GitHub refuses', async () => {
    const { fetchFn } = setup({ status: 403 });

    await expect(fetchClosedPulls(fetchFn, token, 'engaging')).rejects.toThrow(
      `${statusMessage} 403`,
    );
  });
});

describe('nextLink', () => {
  it('finds the next page', () => {
    expect(nextLink(linkFor(1, 2) ?? null)).toBe(pageUrl(2));
  });

  it('finds nothing on the last page', () => {
    expect(nextLink(linkFor(2, 2) ?? null)).toBeUndefined();
  });

  it('finds nothing without a header', () => {
    expect(nextLink(null)).toBeUndefined();
  });
});
