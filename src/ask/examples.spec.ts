import { exampleFor, exampleQuestions, normalise } from './examples.ts';

describe('exampleFor', () => {
  it('finds an example question by its exact text', () => {
    expect(exampleFor('Why is there a separate Go worker?')?.id).toBe(
      'go-worker',
    );
  });

  it.each([
    ['in another case', 'why is there a separate go worker?'],
    ['with extra spaces', '  Why is there  a separate Go worker?  '],
    ['without its question mark', 'Why is there a separate Go worker'],
  ])('still finds it %s', (_label, question) => {
    expect(exampleFor(question)?.id).toBe('go-worker');
  });

  /* Only Billy's own fixed text is ever cached. */
  it('finds nothing for a question that is merely similar', () => {
    expect(exampleFor('Why did Billy write the worker in Go?')).toBeUndefined();
  });
});

describe('exampleQuestions', () => {
  it('gives every example its own id', () => {
    const ids = exampleQuestions.map(({ id }) => id);

    expect(new Set(ids).size).toBe(ids.length);
  });

  it('keeps every example within the length a question may be', () => {
    for (const { question } of exampleQuestions)
      expect(question.length).toBeLessThanOrEqual(300);
  });
});

describe('normalise', () => {
  it('folds case, spacing and trailing question marks', () => {
    expect(normalise('  Has   Billy LED teams??  ')).toBe(
      'has billy led teams',
    );
  });
});
