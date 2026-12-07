import { exampleFor, exampleQuestions, normalise } from './examples.ts';

describe('exampleFor', () => {
  it('finds an example question by its exact text', () => {
    expect(exampleFor("How does this site's CV PDF get rendered?")?.id).toBe(
      'cv-pdf',
    );
  });

  it.each([
    ['in another case', "how does this site's cv pdf get rendered?"],
    ['with extra spaces', "  How does this site's  CV PDF get rendered?  "],
    ['without its question mark', "How does this site's CV PDF get rendered"],
  ])('still finds it %s', (_label, question) => {
    expect(exampleFor(question)?.id).toBe('cv-pdf');
  });

  /* Only Billy's own fixed text is ever cached. */
  it('finds nothing for a question that is merely similar', () => {
    expect(exampleFor('How is the CV PDF made?')).toBeUndefined();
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
