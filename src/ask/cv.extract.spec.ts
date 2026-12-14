import { readFileSync } from 'node:fs';

import { extractCv, noMainMessage, noRolesMessage } from './cv.extract.ts';

/* The live /cv response captured on 2026-11-30, trimmed only of styles and
   the RSC payload (see the comment at the top of the file). */
const captured = readFileSync('src/ask/fixtures/cv.html', 'utf8');

/* The same shape as the real page at its smallest: a company header that
   streams in late, and a role that is in the shell. */
const page = ({
  header = '<header class="header"><p>Summary.</p></header>',
  sections = '',
  company = '<header class="company"><h3>Plusnet</h3><p>Sheffield</p></header>',
  role = '<div class="role"><h4>Front End Developer</h4><p class="italic"><time dateTime="2016-05-01">May 2016</time></p><p class="capacity">Permanent</p><ul class="bullets"><li><span aria-hidden="true">Bullet</span>Built things</li></ul></div>',
  completion = '$RC("B:1","S:1")',
  roleHeading = 'Experience',
} = {}) =>
  `<html><body><main>${header}<div class="sections">` +
  `${sections}<div><h2 class="divider">${roleHeading}: <span aria-hidden="true">Divider</span></h2></div>` +
  `<article class="section"><section class="gig"><template id="B:1"></template>${role}</section></article>` +
  `</div></main><div hidden id="S:1">${company}</div>` +
  `<script>${completion}</script></body></html>`;

const setup = (html = captured) => extractCv(html);

describe('extractCv', () => {
  it('finds every role on the live page', () => {
    expect(setup().roles).toHaveLength(10);
  });

  /* Company headers stream in after the shell. Without moving them into
     place, no role would name its company. */
  it('names each role with the company that streamed in after it', () => {
    expect([...new Set(setup().roles.map(({ company }) => company))]).toEqual([
      'Pets at Home',
      'IAM Cloud',
      'Pollen',
      'Absurd',
      'Plusnet',
      'Havas Lynx',
    ]);
  });

  it('reads a role in full', () => {
    expect(setup().roles[0]).toEqual({
      company: 'Pets at Home',
      location: 'Handforth',
      title: 'Principal Product Engineer',
      start: '2024-10',
      dates: 'October 2024 - October 2026',
      capacity: 'Contract',
      bullets: expect.arrayContaining([
        'Promoted to lead 15 engineers on complex e-commerce platform with 7M+ monthly visitors',
      ]),
    });
  });

  it('leaves out the decorative words that sit beside icons', () => {
    expect(JSON.stringify(setup())).not.toMatch(/Bullet|Divider/);
  });

  it('reads the summary and where Billy is based', () => {
    const { summary, location } = setup();

    expect({ paragraphs: summary.length, location }).toEqual({
      paragraphs: 2,
      location: 'Sheffield, South Yorkshire',
    });
  });

  /* The site renames "Experience" to "Employment", and this service deploys
     first, so it has to read the page from before and after the rename. */
  it.each([{ heading: 'Employment' }, { heading: 'Experience' }])(
    'reads the roles under $heading',
    ({ heading }) => {
      expect(setup(page({ roleHeading: heading })).roles).toHaveLength(1);
    },
  );

  it('reads the AI experience paragraphs', () => {
    expect(
      setup(
        page({
          sections:
            '<div><h2 class="divider">AI experience: <span aria-hidden="true">Divider</span></h2></div>' +
            '<article class="section"><p>From assistance to agents.</p><p></p><p>User-facing AI.</p></article>',
        }),
      ).aiExperience,
    ).toEqual(['From assistance to agents.', 'User-facing AI.']);
  });

  it('reads no AI experience from a page without the section', () => {
    expect(setup().aiExperience).toEqual([]);
  });

  it('reads the skills', () => {
    expect(setup().skills).toHaveLength(2);
  });

  it('reads the qualifications', () => {
    expect(setup().qualifications).toEqual([
      {
        institution: 'Leeds Metropolitan University',
        dates: 'September 2009 - May 2012',
        detail: 'First Class BSc (Hons) in Multimedia Technology',
      },
      {
        institution: 'Lady Manners School',
        dates: 'September 2001 - May 2008',
        detail: '12 GCSEs and 3 A-Levels',
      },
    ]);
  });

  /* Contact details go through /contact, and referees are third parties. */
  it.each(['07518 716298', 'hello@engaging.engineering', 'Richard Ogden'])(
    'leaves out %s',
    (text) => {
      expect(JSON.stringify(setup())).not.toContain(text);
    },
  );

  /* An icon's <title> is for assistive tech, not part of the sentence. */
  it('leaves out the text inside an inline icon', () => {
    expect(
      setup(
        page({
          role: '<div class="role"><h4>Front End Developer</h4><ul><li><svg><title>Tick</title></svg>Built things</li></ul></div>',
        }),
      ).roles[0].bullets,
    ).toEqual(['Built things']);
  });

  it('carries a role id through as its anchor', () => {
    expect(
      setup(
        page({
          role: '<div class="role" id="plusnet-2016"><h4>Front End Developer</h4></div>',
        }),
      ).roles[0].anchor,
    ).toBe('plusnet-2016');
  });

  it('falls back to the heading id for the anchor', () => {
    expect(
      setup(
        page({
          role: '<div class="role"><h4 id="plusnet">Front End Developer</h4></div>',
        }),
      ).roles[0].anchor,
    ).toBe('plusnet');
  });

  it('reads a role with no machine-readable date, capacity or location', () => {
    expect(
      setup(
        page({
          company: '<header class="company"><h3>Plusnet</h3></header>',
          role: '<div class="role"><h4>Front End Developer</h4><p><time>undated</time></p></div>',
        }),
      ).roles[0],
    ).toEqual({
      company: 'Plusnet',
      title: 'Front End Developer',
      start: '',
      dates: 'undated',
      bullets: [],
    });
  });

  it('leaves the company empty when its header never arrives', () => {
    expect(setup(page({ completion: '' })).roles[0].company).toBe('');
  });

  it('ignores a completion script that names a missing placeholder', () => {
    expect(
      setup(page({ completion: '$RC("B:9","S:1")' })).roles[0].company,
    ).toBe('');
  });

  it('copes with a page that has no summary or location', () => {
    const { summary, location } = setup(
      page({
        header: '',
        sections:
          '<div><h2 class="divider">Digits</h2></div><article class="section"><p>12 years</p></article>',
      }),
    );

    expect({ summary, location }).toEqual({ summary: [], location: undefined });
  });

  it('says so when the page has no main element', () => {
    expect(() => setup('<html><body><p>Error</p></body></html>')).toThrow(
      noMainMessage,
    );
  });

  /* A skeleton or an error page must fail the source, not index nothing. */
  it('says so when the page has no roles', () => {
    expect(() =>
      setup('<html><body><main><p>Loading</p></main></body></html>'),
    ).toThrow(noRolesMessage);
  });
});
