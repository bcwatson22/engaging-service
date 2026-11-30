import { readFileSync } from 'node:fs';

import { cleanMarkdown, sectionsOf, withoutHtml } from './markdown.ts';

const readme = readFileSync('src/ask/fixtures/README.md', 'utf8');

const setup = (markdown: string) => sectionsOf(markdown);

describe('sectionsOf', () => {
  it('starts a section at each heading, with the headings above it as its path', () => {
    expect(
      setup('# Service\n\nIntro.\n\n## Stack\n\n### NestJS\n\nDI.\n'),
    ).toEqual([
      { path: ['Service'], slug: 'service', body: 'Intro.' },
      { path: ['Service', 'Stack', 'NestJS'], slug: 'nestjs', body: 'DI.' },
    ]);
  });

  it('drops a heading back to its own level when a shallower one follows', () => {
    expect(
      setup('# A\n\n## B\n\nb\n\n### C\n\nc\n\n## D\n\nd\n').map(
        ({ path }) => path,
      ),
    ).toEqual([
      ['A', 'B'],
      ['A', 'B', 'C'],
      ['A', 'D'],
    ]);
  });

  it('skips a heading with nothing under it but another heading', () => {
    expect(setup('# A\n## B\n\ntext\n')).toEqual([
      { path: ['A', 'B'], slug: 'b', body: 'text' },
    ]);
  });

  it('keeps text that comes before any heading', () => {
    expect(setup('Before.\n\n# A\n\nAfter.\n')[0]).toEqual({
      path: [],
      slug: '',
      body: 'Before.',
    });
  });

  /* A comment line in a shell snippet starts with # too. */
  it('does not treat a hash inside a code fence as a heading', () => {
    expect(setup('# Run\n\n```bash\n# install\npnpm i\n```\n')).toEqual([
      { path: ['Run'], slug: 'run', body: '```bash\n# install\npnpm i\n```' },
    ]);
  });

  it('ignores closing hashes on a heading', () => {
    expect(setup('## Status ##\n\nok\n')[0].path).toEqual(['Status']);
  });

  it('slugs a repeated heading the way GitHub does', () => {
    expect(
      setup('## Stack\n\na\n\n## Stack\n\nb\n').map(({ slug }) => slug),
    ).toEqual(['stack', 'stack-1']);
  });

  it('finds every heading in a real README', () => {
    expect(setup(readme).map(({ slug }) => slug)).toContain(
      'why-the-machine-no-longer-sleeps',
    );
  });

  it('finds nothing in an empty document', () => {
    expect(setup('')).toEqual([]);
  });
});

describe('cleanMarkdown', () => {
  it('removes HTML comments, which PR templates are full of', () => {
    expect(cleanMarkdown('a<!-- fill this in\nlater -->b')).toBe('ab');
  });

  it('removes linked badges and images', () => {
    expect(
      cleanMarkdown(
        '[![CI](https://x/badge.svg)](https://x/actions) ![shot](a.png) text',
      ),
    ).toBe('  text');
  });

  /* PR bodies written in GitHub's web editor arrive with CRLF. */
  it('normalises line endings', () => {
    expect(cleanMarkdown('a\r\nb\rc')).toBe('a\nb\nc');
  });

  it('leaves ordinary links alone', () => {
    expect(cleanMarkdown('[docs](https://x)')).toBe('[docs](https://x)');
  });
});

describe('withoutHtml', () => {
  it('drops tags and keeps the words inside them', () => {
    expect(withoutHtml('<td>Uses <code>fetch</code> here.</td>')).toBe(
      'Uses fetch here.',
    );
  });

  it('closes up the gaps the tags leave', () => {
    expect(
      withoutHtml('<table>\n  <tr>\n\n\n<td>Text</td>\n</tr>\n</table>'),
    ).toBe('Text');
  });

  it('leaves markdown alone', () => {
    expect(withoutHtml('## Stack\n\n- Next\n- Node')).toBe(
      '## Stack\n\n- Next\n- Node',
    );
  });
});
