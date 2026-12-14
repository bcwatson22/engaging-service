import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import {
  type ChunkOptions,
  chunkItem,
  chunkerVersion,
  defaultChunkOptions,
  groupsOf,
  hashOf,
  maxChars,
  roleKey,
} from './chunk.ts';
import type { Cv, CvItem, DocItem, PullItem, Role } from './corpus.types.ts';

const readme = readFileSync('src/ask/fixtures/README.md', 'utf8');

const pull = (overrides: Partial<PullItem> = {}): PullItem => ({
  kind: 'pr',
  key: 'pr:engaging-service#13',
  repo: 'engaging-service',
  number: 13,
  title: 'feat: accept contact submissions',
  body: 'Adds POST /contact.\n\nRate-limited per address.',
  author: 'billy',
  mergedAt: '2026-08-17T11:17:09Z',
  url: 'https://github.com/bcwatson22/engaging-service/pull/13',
  ...overrides,
});

const doc = (overrides: Partial<DocItem> = {}): DocItem => ({
  kind: 'doc',
  key: 'doc:engaging-service/README.md',
  repo: 'engaging-service',
  path: 'README.md',
  markdown: '# Engaging Service\n\nThe request-time tier.\n',
  url: 'https://github.com/bcwatson22/engaging-service/blob/main/README.md',
  fetchedAt: '2026-11-30T10:00:00.000Z',
  ...overrides,
});

const role = (overrides: Partial<Role> = {}): Role => ({
  company: 'Pets at Home',
  location: 'Handforth',
  title: 'Principal Product Engineer',
  start: '2024-10',
  dates: 'October 2024 - October 2026',
  capacity: 'Contract',
  bullets: ['Promoted to lead 15 engineers'],
  ...overrides,
});

const cv = (overrides: Partial<Cv> = {}): CvItem => ({
  kind: 'cv',
  key: 'cv',
  cv: {
    summary: ['Creative, full-stack Product Engineer.'],
    location: 'Sheffield, South Yorkshire',
    aiExperience: [
      `I've moved my AI use from assistance to agents.`,
      `I'm now applying that to user-facing AI.`,
    ],
    roles: [role()],
    skills: ['Next, Node, React Native and TypeScript.'],
    qualifications: [
      {
        institution: 'Leeds Metropolitan University',
        dates: 'September 2009 - May 2012',
        detail: 'First Class BSc (Hons) in Multimedia Technology',
      },
    ],
    ...overrides,
  },
  url: 'https://www.engaging.engineering/cv',
  fetchedAt: '2026-11-30T10:00:00.000Z',
});

const paragraph = (count: number): string =>
  Array.from({ length: count }, () => 'reasoning').join(' ');

describe('chunkItem', () => {
  describe('a pull request', () => {
    it('becomes one chunk when it fits', () => {
      expect(chunkItem(pull())).toEqual([
        {
          id: 'pr:engaging-service#13:0',
          sourceKey: 'pr:engaging-service#13',
          source: 'pr',
          title: 'PR #13: feat: accept contact submissions',
          url: 'https://github.com/bcwatson22/engaging-service/pull/13',
          repo: 'engaging-service',
          author: 'billy',
          updatedAt: '2026-08-17T11:17:09Z',
          text:
            'Pull request #13 in engaging-service, by Billy Watson, merged 2026-08-17: feat: accept contact submissions\n\n' +
            'Adds POST /contact.\n\nRate-limited per address.',
          hash: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
      ]);
    });

    /* So an answer can say an agent wrote it rather than passing it off as
       Billy's own prose. */
    it('says when an agent opened it', () => {
      expect(chunkItem(pull({ author: 'agent' }))[0].text).toMatch(
        /^Pull request #13 in engaging-service, opened by an agent \(Claude\) under Billy Watson's review,/,
      );
    });

    it('drops attribution lines', () => {
      expect(
        chunkItem(
          pull({
            body: 'Adds it.\n\n🤖 Generated with [Claude Code](https://claude.com/claude-code)\nCo-Authored-By: Claude <noreply@anthropic.com>',
          }),
        )[0].text,
      ).not.toMatch(/Generated with|Co-Authored-By/);
    });

    it('is its header alone when the body is empty', () => {
      expect(chunkItem(pull({ body: '' }))[0].text).toBe(
        'Pull request #13 in engaging-service, by Billy Watson, merged 2026-08-17: feat: accept contact submissions',
      );
    });

    it('splits when it is too long, numbering the parts', () => {
      const body = Array.from(
        { length: 6 },
        (_, index) => `## Part ${index}\n\n${paragraph(60)}`,
      ).join('\n\n');

      const ids = chunkItem(pull({ body })).map(({ id }) => id);

      expect(ids).toEqual(
        Array.from(
          { length: ids.length },
          (_, index) => `pr:engaging-service#13:${index}`,
        ),
      );
      expect(ids.length).toBeGreaterThan(1);
    });

    it('opens every part with the header, so each says where it is from', () => {
      const body = Array.from({ length: 6 }, () => paragraph(60)).join('\n\n');

      for (const { text } of chunkItem(pull({ body })))
        expect(text).toMatch(/^Pull request #13 in engaging-service/);
    });

    it('keeps every part within the size limit', () => {
      const body = Array.from({ length: 12 }, () => paragraph(50)).join('\n\n');

      for (const { text } of chunkItem(pull({ body })))
        expect(text.length).toBeLessThanOrEqual(maxChars);
    });
  });

  describe('a document', () => {
    it('becomes a chunk per section, linked to its anchor', () => {
      expect(
        chunkItem(
          doc({
            markdown:
              '# Engaging Service\n\nIntro.\n\n## The contact endpoint\n\nRate-limited.',
          }),
        ).map(({ sourceKey, url, text }) => ({ sourceKey, url, text })),
      ).toEqual([
        {
          sourceKey: 'doc:engaging-service/README.md#engaging-service',
          url: 'https://github.com/bcwatson22/engaging-service/blob/main/README.md#engaging-service',
          text: 'README.md in engaging-service > Engaging Service\n\nIntro.',
        },
        {
          sourceKey: 'doc:engaging-service/README.md#the-contact-endpoint',
          url: 'https://github.com/bcwatson22/engaging-service/blob/main/README.md#the-contact-endpoint',
          text: 'README.md in engaging-service > Engaging Service > The contact endpoint\n\nRate-limited.',
        },
      ]);
    });

    it('links text before any heading to the top of the file', () => {
      expect(
        chunkItem(doc({ markdown: 'Before any heading.' }))[0],
      ).toMatchObject({
        sourceKey: 'doc:engaging-service/README.md#top',
        url: 'https://github.com/bcwatson22/engaging-service/blob/main/README.md',
      });
    });

    it('carries no author', () => {
      expect(chunkItem(doc())[0]).not.toHaveProperty('author');
    });

    it('chunks a real README within the size limit', () => {
      for (const { text } of chunkItem(doc({ markdown: readme })))
        expect(text.length).toBeLessThanOrEqual(maxChars);
    });
  });

  describe('the CV', () => {
    it('becomes a chunk each for the profile, every role, skills, qualifications and AI experience', () => {
      expect(chunkItem(cv()).map(({ sourceKey }) => sourceKey)).toEqual([
        'cv:profile',
        'cv:pets-at-home/principal-product-engineer-2024-10',
        'cv:skills',
        'cv:qualifications',
        'cv:ai-experience',
      ]);
    });

    it('keeps the AI experience paragraphs together under their own title', () => {
      expect(chunkItem(cv())[4]).toMatchObject({
        title: 'CV: AI experience',
        text:
          `Billy Watson, CV: AI experience\n\n` +
          `I've moved my AI use from assistance to agents.\n\n` +
          `I'm now applying that to user-facing AI.`,
      });
    });

    /* A bullet about "15 engineers" is useless to a question about Pets at
       Home unless the chunk names the company. */
    it('names the company, place, dates and capacity in a role chunk', () => {
      expect(chunkItem(cv())[1].text).toBe(
        'Billy Watson, CV: Principal Product Engineer at Pets at Home (Handforth)\n\n' +
          'October 2024 - October 2026, Contract\n\n' +
          '- Promoted to lead 15 engineers',
      );
    });

    it('reads a role with no place, capacity or bullets', () => {
      expect(
        chunkItem(
          cv({
            roles: [
              role({ location: undefined, capacity: undefined, bullets: [] }),
            ],
          }),
        )[1].text,
      ).toBe(
        'Billy Watson, CV: Principal Product Engineer at Pets at Home\n\nOctober 2024 - October 2026',
      );
    });

    it('links a role with an anchor straight to it', () => {
      expect(
        chunkItem(cv({ roles: [role({ anchor: 'pets-at-home-2024' })] }))[1]
          .url,
      ).toBe('https://www.engaging.engineering/cv#pets-at-home-2024');
    });

    it('links a role without an anchor to the CV', () => {
      expect(chunkItem(cv())[1].url).toBe(
        'https://www.engaging.engineering/cv',
      );
    });

    it('says where Billy is based in the profile', () => {
      expect(chunkItem(cv())[0].text).toBe(
        'Billy Watson, CV: Profile\n\nCreative, full-stack Product Engineer.\n\nBased in Sheffield, South Yorkshire.',
      );
    });

    it('leaves the location out of the profile when there is none', () => {
      expect(chunkItem(cv({ location: undefined }))[0].text).toBe(
        'Billy Watson, CV: Profile\n\nCreative, full-stack Product Engineer.',
      );
    });

    it('lists the qualifications', () => {
      expect(chunkItem(cv())[3].text).toBe(
        'Billy Watson, CV: Qualifications\n\nLeeds Metropolitan University, September 2009 - May 2012: First Class BSc (Hons) in Multimedia Technology',
      );
    });

    it('lists a qualification with no detail', () => {
      expect(
        chunkItem(
          cv({
            qualifications: [
              {
                institution: 'Lady Manners School',
                dates: '2001 - 2008',
                detail: '',
              },
            ],
          }),
        )[3].text,
      ).toBe(
        'Billy Watson, CV: Qualifications\n\nLady Manners School, 2001 - 2008',
      );
    });

    it('makes no chunk for a section with nothing in it', () => {
      expect(
        chunkItem(
          cv({
            summary: [],
            location: undefined,
            aiExperience: [],
            skills: [],
            qualifications: [],
          }),
        ).map(({ sourceKey }) => sourceKey),
      ).toEqual(['cv:pets-at-home/principal-product-engineer-2024-10']);
    });
  });
});

describe('roleKey', () => {
  /* Havas Lynx had a junior role and a placement that both started in July
     2012, so company and start alone collide. */
  it('tells apart two roles that started together at one company', () => {
    expect(
      roleKey(
        role({
          company: 'Havas Lynx',
          title: 'Placement Developer',
          start: '2012-07',
        }),
      ),
    ).not.toBe(
      roleKey(
        role({
          company: 'Havas Lynx',
          title: 'Junior Front End Developer',
          start: '2012-07',
        }),
      ),
    );
  });
});

describe('hashOf', () => {
  it('is stable for the same text', () => {
    expect(hashOf('text')).toBe(hashOf('text'));
  });

  it('changes when the text does', () => {
    expect(hashOf('text')).not.toBe(hashOf('text.'));
  });

  /* So a new chunker re-upserts everything rather than mixing old and new. */
  it('includes the chunker version', () => {
    expect(hashOf('text')).toBe(
      createHash('sha256').update(`${chunkerVersion}\ntext`).digest('hex'),
    );
  });

  it('gives the same chunks for the same input on every run', () => {
    expect(chunkItem(pull())).toEqual(chunkItem(pull()));
  });
});

describe('chunkItem with other options', () => {
  const options = (overrides: Partial<ChunkOptions>): ChunkOptions => ({
    ...defaultChunkOptions,
    ...overrides,
  });

  it('cuts at the size it is given', () => {
    const body = Array.from({ length: 12 }, () => paragraph(20)).join('\n\n');

    for (const { text } of chunkItem(
      pull({ body }),
      options({ maxChars: 600 }),
    ))
      expect(text.length).toBeLessThanOrEqual(600);
  });

  it('splits a CV role into groups of bullets, each under the role header', () => {
    const bullets = ['One', 'Two', 'Three', 'Four', 'Five'];
    const chunks = chunkItem(
      cv({ roles: [role({ bullets })] }),
      options({ cvBullets: 3 }),
    ).filter(({ sourceKey }) => sourceKey.startsWith('cv:pets-at-home'));

    expect(chunks.map(({ id, text }) => ({ id, text }))).toEqual([
      {
        id: 'cv:pets-at-home/principal-product-engineer-2024-10:0',
        text: 'Billy Watson, CV: Principal Product Engineer at Pets at Home (Handforth)\n\nOctober 2024 - October 2026, Contract\n\n- One\n- Two\n- Three',
      },
      {
        id: 'cv:pets-at-home/principal-product-engineer-2024-10:1',
        text: 'Billy Watson, CV: Principal Product Engineer at Pets at Home (Handforth)\n\nOctober 2024 - October 2026, Contract\n\n- Four\n- Five',
      },
    ]);
  });

  it('strips HTML from a README section, keeping its words', () => {
    expect(
      chunkItem(
        doc({
          markdown:
            '## NestJS\n\n<table><tr><td><img src="nest.svg" alt="" /></td><td>NestJS runs the <code>/contact</code> route.</td></tr></table>',
        }),
        options({ stripHtml: true }),
      )[0].text,
    ).toBe(
      'README.md in engaging-service > NestJS\n\nNestJS runs the /contact route.',
    );
  });

  it('makes no chunk for a section that was only markup', () => {
    expect(
      chunkItem(
        doc({
          markdown: '## Badges\n\n<p align="center"><img src="a.svg" /></p>',
        }),
        options({ stripHtml: true }),
      ),
    ).toEqual([]);
  });
});

describe('groupsOf', () => {
  const bullets = (count: number) =>
    Array.from({ length: count }, (_, index) => `Bullet ${index + 1}`);

  it('keeps every bullet together when there is no group size', () => {
    expect(groupsOf(bullets(7), null)).toHaveLength(1);
  });

  it('keeps a role that already fits in one group', () => {
    expect(groupsOf(bullets(3), 3)).toEqual([bullets(3)]);
  });

  /* 3, 2, 2 rather than 3, 3, 1, so no chunk is a lone bullet. */
  it('spreads the bullets evenly across the groups', () => {
    expect(groupsOf(bullets(7), 3).map((group) => group.length)).toEqual([
      3, 2, 2,
    ]);
  });

  it('keeps every bullet, in order', () => {
    expect(groupsOf(bullets(7), 3).flat()).toEqual(bullets(7));
  });
});
