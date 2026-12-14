import type { CvItem, DocItem, PullItem } from './corpus.types.ts';
import { fingerprintOf, scanItem, scanText } from './scan.ts';

const pull = (
  body: string,
  title = 'feat: accept contact submissions',
): PullItem => ({
  kind: 'pr',
  key: 'pr:engaging-service#13',
  repo: 'engaging-service',
  number: 13,
  title,
  body,
  author: 'billy',
  mergedAt: '2026-08-17T11:17:09Z',
  url: 'https://github.com/bcwatson22/engaging-service/pull/13',
});

const setup = (text: string) => scanText(text);

describe('scanText', () => {
  it('finds nothing in ordinary prose', () => {
    expect(
      setup('Rate-limited per address, before the send is attempted.'),
    ).toEqual([]);
  });

  it.each([
    ['a GitHub token', 'ghp_aB3dE6gH9jK2mN5pQ8rS1tU4vW7xY0zA1b'],
    [
      'a fine-grained GitHub token',
      'github_pat_11ABCDEFG0aBcDeFgHiJkL_mNoPqRsTuVwXyZ',
    ],
    ['an Anthropic key', 'sk-ant-api03-aBcDeFgHiJkLmNoPqRsTuV'],
    ['a Resend key', 're_aBcDeFgHiJkLmNoPqRsTuVwX'],
    ['an AWS key', 'AKIAIOSFODNN7EXAMPLE'],
    ['a Slack token', 'xoxb-1234567890-abcdefghij'],
    [
      'a 64-character hex secret',
      'a'.repeat(32) + '0123456789abcdef'.repeat(2),
    ],
    ['a long mixed-case token', 'Zm9vYmFyQmF6UXV4MTIzNDU2Nzg5MEFCQ0RFRg'],
  ])('flags %s', (_label, secret) => {
    expect(setup(`The value is ${secret} here.`)).toEqual([
      { kind: 'secret', match: `${secret.slice(0, 6)}...` },
    ]);
  });

  /* PR bodies quote commit SHAs all the time. */
  it('does not flag a commit SHA', () => {
    expect(setup('Fixed in 9ba925a1c3d4e5f60718293a4b5c6d7e8f901234.')).toEqual(
      [],
    );
  });

  /* The report is read by a person and may be pasted somewhere; it must not
     carry the secret it found. */
  it('never reports a secret in full', () => {
    const [flag] = setup('ghp_aB3dE6gH9jK2mN5pQ8rS1tU4vW7xY0zA1b');

    expect(flag.match).toBe('ghp_aB...');
  });

  it('flags an email address', () => {
    expect(setup('Write to jane.doe@example.com.')).toEqual([
      { kind: 'email', match: 'jane.doe@example.com' },
    ]);
  });

  it.each([
    'hello@engaging.engineering',
    'noreply@anthropic.com',
    'git@github.com',
    '12345+bcwatson22@users.noreply.github.com',
  ])("lets %s through, which is public or nobody's inbox", (email) => {
    expect(setup(`Contact ${email}.`)).toEqual([]);
  });

  it.each([
    ['Pets at Home', 'Built the basket for Pets at Home.'],
    ['PAH', 'Mirrors the PAH.Contracts layout.'],
    ['pet-care', 'Like the pet-care platform.'],
    ['Havas Lynx', 'Learned it at Havas Lynx.'],
  ])('flags a mention of %s', (match, text) => {
    expect(setup(text)).toEqual([{ kind: 'employer', match }]);
  });

  it('does not mistake the word absurd for the agency', () => {
    expect(setup('An absurd amount of retries.')).toEqual([]);
  });

  it.each([
    ['.claude/plans', 'Plan: `.claude/plans/cv-in-site.md`.'],
    ['~/.claude', 'From ~/.claude/settings.json.'],
  ])('flags a private path, %s', (match, text) => {
    expect(setup(text)).toEqual([{ kind: 'private-path', match }]);
  });

  it('reports a repeated match once', () => {
    expect(setup('jane@example.com and jane@example.com')).toHaveLength(1);
  });
});

describe('scanItem', () => {
  it('scans a pull request body', () => {
    expect(scanItem(pull('Ask jane@example.com.'))).toHaveLength(1);
  });

  it('scans a pull request title', () => {
    expect(scanItem(pull('', 'feat: port the PAH basket'))).toEqual([
      { kind: 'employer', match: 'PAH' },
    ]);
  });

  it('scans a document', () => {
    const doc: DocItem = {
      kind: 'doc',
      key: 'doc:engaging/README.md',
      repo: 'engaging',
      path: 'README.md',
      markdown: 'See `.claude/plans/ask-my-work.md`.',
      url: 'https://github.com/bcwatson22/engaging/blob/main/README.md',
      fetchedAt: '2026-11-30T10:00:00.000Z',
    };

    expect(scanItem(doc)).toEqual([
      { kind: 'private-path', match: '.claude/plans' },
    ]);
  });

  /* The CV is the public record the employer check compares against. */
  it('does not scan the CV', () => {
    const cv: CvItem = {
      kind: 'cv',
      key: 'cv',
      cv: {
        summary: [],
        aiExperience: [],
        roles: [],
        skills: [],
        qualifications: [],
      },
      url: 'https://www.engaging.engineering/cv',
      fetchedAt: '2026-11-30T10:00:00.000Z',
    };

    expect(scanItem(cv)).toEqual([]);
  });
});

describe('fingerprintOf', () => {
  it('is stable for the same text', () => {
    expect(fingerprintOf(pull('Adds it.'))).toBe(
      fingerprintOf(pull('Adds it.')),
    );
  });

  it('changes when a pull request body is edited', () => {
    expect(fingerprintOf(pull('Adds it.'))).not.toBe(
      fingerprintOf(pull('Adds it, and more.')),
    );
  });

  it('changes when a pull request title is edited', () => {
    expect(fingerprintOf(pull('Adds it.', 'feat: one'))).not.toBe(
      fingerprintOf(pull('Adds it.', 'feat: two')),
    );
  });

  it('covers a document by its markdown', () => {
    const doc = (markdown: string): DocItem => ({
      kind: 'doc',
      key: 'doc:engaging/README.md',
      repo: 'engaging',
      path: 'README.md',
      markdown,
      url: 'https://github.com/bcwatson22/engaging/blob/main/README.md',
      fetchedAt: '2026-11-30T10:00:00.000Z',
    });

    expect(fingerprintOf(doc('# A'))).not.toBe(fingerprintOf(doc('# B')));
  });
});
