import { createSlugger, plainHeading, slugOf } from './slug.ts';

const setup = (headings: string[]) => {
  const slugFor = createSlugger();

  return headings.map(slugFor);
};

describe('slugOf', () => {
  /* Every heading in the three READMEs on 2026-11-30 that has punctuation or
     a space, with the anchor GitHub gives it. engaging-service's README links
     to #why-the-machine-no-longer-sleeps itself, which is how the rule was
     confirmed against GitHub rather than assumed. */
  it.each([
    ['Engaging Service', 'engaging-service'],
    ['oxlint & oxfmt', 'oxlint--oxfmt'],
    ['go-rod & headless Chrome', 'go-rod--headless-chrome'],
    [
      'The PDF, and what actually makes it fragile',
      'the-pdf-and-what-actually-makes-it-fragile',
    ],
    ['Why the machine no longer sleeps', 'why-the-machine-no-longer-sleeps'],
    ['Fly.io', 'flyio'],
    ['Three contracts, not one', 'three-contracts-not-one'],
  ])('turns "%s" into %s', (heading, expected) => {
    expect(slugOf(heading)).toBe(expected);
  });

  it('keeps an underscore, which GitHub does not treat as emphasis mid-word', () => {
    expect(slugOf('render_history keys')).toBe('render_history-keys');
  });

  it('keeps letters outside ASCII', () => {
    expect(slugOf('Café Résumé')).toBe('café-résumé');
  });
});

describe('plainHeading', () => {
  it.each([
    ['`POST /contact`', 'POST /contact'],
    ['The [status page](https://example.com)', 'The status page'],
    ['A ![badge](x.svg) here', 'A badge here'],
    ['**Bold** and *italic* and ~~gone~~', 'Bold and italic and gone'],
    ['Line <br> break', 'Line  break'],
  ])('reads "%s" as "%s"', (heading, expected) => {
    expect(plainHeading(heading)).toBe(expected);
  });
});

describe('createSlugger', () => {
  it('numbers a repeated heading the way GitHub does', () => {
    expect(setup(['Stack', 'Stack', 'Stack'])).toEqual([
      'stack',
      'stack-1',
      'stack-2',
    ]);
  });

  it('keeps counts per slug', () => {
    expect(setup(['Status', 'Maintenance', 'Status'])).toEqual([
      'status',
      'maintenance',
      'status-1',
    ]);
  });
});
