import { blocksOf, splitText, tailOf } from './split.ts';

const setup = ({ text = 'Short.', max = 100, overlap = 10 } = {}) =>
  splitText(text, max, overlap);

const paragraph = (word: string, count: number): string =>
  Array.from({ length: count }, () => word).join(' ');

describe('splitText', () => {
  it('leaves text that fits as one part', () => {
    expect(setup()).toEqual(['Short.']);
  });

  it('splits between paragraphs when the text is too long', () => {
    const text = `${paragraph('alpha', 10)}\n\n${paragraph('beta', 10)}`;

    expect(setup({ text, max: 80, overlap: 0 })).toEqual([
      paragraph('alpha', 10),
      paragraph('beta', 10),
    ]);
  });

  it('packs short paragraphs together rather than one to a part', () => {
    const text = ['one', 'two', 'three', paragraph('long', 30)].join('\n\n');

    expect(setup({ text, max: 100, overlap: 0 })[0]).toBe(
      'one\n\ntwo\n\nthree',
    );
  });

  it('opens each later part with the end of the part before', () => {
    const text = `${paragraph('alpha', 10)}\n\n${paragraph('beta', 10)}`;
    const [, second] = setup({ text, max: 80, overlap: 12 });

    expect(second).toBe(`alpha alpha\n\n${paragraph('beta', 10)}`);
  });

  it('keeps every part within the limit, overlap included', () => {
    const text = Array.from({ length: 12 }, (_, index) =>
      paragraph(`word${index}`, 8),
    ).join('\n\n');

    for (const part of setup({ text, max: 120, overlap: 30 }))
      expect(part.length).toBeLessThanOrEqual(120);
  });

  it('breaks a paragraph that is too long on its own at its lines', () => {
    const text = Array.from(
      { length: 6 },
      (_, index) => `line ${index} of the list`,
    ).join('\n');

    expect(setup({ text, max: 50, overlap: 0 })).toEqual([
      'line 0 of the list\nline 1 of the list',
      'line 2 of the list\nline 3 of the list',
      'line 4 of the list\nline 5 of the list',
    ]);
  });

  it('breaks a line that is too long on its own at its words', () => {
    expect(setup({ text: paragraph('word', 12), max: 22, overlap: 0 })).toEqual(
      ['word word word word', 'word word word word', 'word word word word'],
    );
  });

  /* A long URL or token has no boundary at all. */
  it('cuts a word longer than the limit into pieces', () => {
    expect(setup({ text: 'x'.repeat(25), max: 12, overlap: 0 })).toEqual([
      'x'.repeat(10),
      'x'.repeat(10),
      'x'.repeat(5),
    ]);
  });
});

describe('blocksOf', () => {
  it('separates blocks at blank lines', () => {
    expect(blocksOf('a\nb\n\n\nc')).toEqual(['a\nb', 'c']);
  });

  it('keeps a blank line inside a code fence as part of the code', () => {
    expect(blocksOf('```\nx\n\ny\n```\n\nz')).toEqual([
      '```\nx\n\ny\n```',
      'z',
    ]);
  });

  /* Otherwise a split could end one part on "## Why" and start the next on
     the answer. */
  it('joins a heading to the paragraph after it', () => {
    expect(blocksOf('## Why\n\nBecause.\n\n## How')).toEqual([
      '## Why\n\nBecause.',
      '## How',
    ]);
  });

  it('does not join a paragraph that merely contains a heading line', () => {
    expect(blocksOf('## Why\nBecause.\n\nNext.')).toEqual([
      '## Why\nBecause.',
      'Next.',
    ]);
  });

  it('finds nothing in empty text', () => {
    expect(blocksOf('\n\n')).toEqual([]);
  });
});

describe('tailOf', () => {
  it('returns short text whole', () => {
    expect(tailOf('brief', 10)).toBe('brief');
  });

  it('starts the tail at a word boundary', () => {
    expect(tailOf('the quick brown fox', 8)).toBe('fox');
  });

  it('cuts mid-word when there is no boundary to start at', () => {
    expect(tailOf('abcdefghij', 4)).toBe('ghij');
  });

  /* slice(-0) is the whole string, which once prepended an entire part. */
  it('returns nothing when there is no overlap', () => {
    expect(tailOf('the quick brown fox', 0)).toBe('');
  });
});
