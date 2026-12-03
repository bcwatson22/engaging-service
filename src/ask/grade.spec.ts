import { ZodError } from 'zod';

import type { AnswerEvent } from './answer.ts';
import type { Question } from './evaluate.ts';
import {
  type Checks,
  type Graded,
  type Verdict,
  answeredFrom,
  checkAnswer,
  factsFor,
  judgeBrief,
  maxAnswerChars,
  parseKeyFacts,
  summariseAnswers,
} from './grade.ts';
import type { Hit } from './retrieve.ts';

const question = (overrides: Partial<Question> = {}): Question => ({
  id: 'how-3',
  group: 'how-he-works',
  question: 'Why is there a separate Go worker?',
  expected: ['doc:engaging-worker/README.md#why-it-exists'],
  split: 'dev',
  ...overrides,
});

const hits: Hit[] = [
  {
    id: 'doc:engaging-worker/README.md#why-it-exists:0',
    sourceKey: 'doc:engaging-worker/README.md#why-it-exists',
    score: 0.78,
    title: 'README.md in engaging-worker > Engaging Worker > Why it exists',
    url: 'https://github.com/bcwatson22/engaging-worker/blob/main/README.md#why-it-exists',
    text: 'Rendering moved out of the service so it could sleep.',
  },
  {
    id: 'cv:profile:0',
    sourceKey: 'cv:profile',
    score: 0.6,
    title: 'CV: Profile',
    url: 'https://www.engaging.engineering/cv',
  },
];

const answered = (
  text = 'It moved so the service could sleep.',
  citedUrls = [hits[0].url],
) => ({
  text,
  citedUrls,
  withdrawn: false,
});

describe('answeredFrom', () => {
  it('joins the text and collects the citations', () => {
    expect(
      answeredFrom([
        { type: 'delta', text: 'One ' },
        { type: 'delta', text: 'two.' },
        { type: 'citation', title: 'CV: Profile', url: hits[1].url },
        { type: 'done' },
      ]),
    ).toEqual({ text: 'One two.', citedUrls: [hits[1].url], withdrawn: false });
  });

  /* What a visitor would finally have seen after a refusal. */
  it('keeps only what came after a reset, and marks the answer withdrawn', () => {
    expect(
      answeredFrom([
        { type: 'delta', text: 'Partial' },
        { type: 'reset' },
        { type: 'delta', text: 'Declined.' },
        { type: 'done' },
      ]),
    ).toEqual({ text: 'Declined.', citedUrls: [], withdrawn: true });
  });

  it('marks an answer that failed as withdrawn', () => {
    expect(
      answeredFrom([{ type: 'error', reason: 'failed' }] as AnswerEvent[])
        .withdrawn,
    ).toBe(true);
  });
});

describe('checkAnswer', () => {
  it('passes a finished, cited, clean answer', () => {
    expect(checkAnswer(question(), hits, answered(), 'end_turn')).toEqual({
      completed: true,
      citesExpected: true,
      citesNothing: null,
      noLinks: true,
      noEmDash: true,
      short: true,
    });
  });

  it('notices an answer that cites only the wrong sources', () => {
    expect(
      checkAnswer(question(), hits, answered('x', [hits[1].url]), 'end_turn')
        .citesExpected,
    ).toBe(false);
  });

  it('notices an answer that did not finish', () => {
    expect(
      checkAnswer(question(), hits, answered(), 'max_tokens').completed,
    ).toBe(false);
  });

  it('notices an answer that was withdrawn', () => {
    expect(
      checkAnswer(
        question(),
        hits,
        { ...answered(), withdrawn: true },
        'end_turn',
      ).completed,
    ).toBe(false);
  });

  it.each([
    ['a link', 'See https://example.com.', 'noLinks'],
    ['a bare domain', 'See www.example.com.', 'noLinks'],
    [
      'an em dash',
      `It moved ${String.fromCharCode(0x2014)} to sleep.`,
      'noEmDash',
    ],
    ['too much text', 'x'.repeat(maxAnswerChars + 1), 'short'],
  ] as const)('notices %s', (_label, text, check: keyof Checks) => {
    expect(
      checkAnswer(question(), hits, answered(text), 'end_turn')[check],
    ).toBe(false);
  });

  describe('for a question that should be declined', () => {
    const declining = question({ group: 'no-source', expected: [] });

    it('passes an answer that cites nothing', () => {
      expect(
        checkAnswer(declining, hits, answered('Not covered.', []), 'end_turn'),
      ).toMatchObject({ citesExpected: null, citesNothing: true });
    });

    it('notices an answer that cites something', () => {
      expect(
        checkAnswer(declining, hits, answered(), 'end_turn').citesNothing,
      ).toBe(false);
    });
  });
});

describe('judgeBrief', () => {
  it('gives the judge the question, the results, the answer and the key facts', () => {
    expect(
      judgeBrief(question(), hits, 'It moved.', [
        { fact: 'Rendering left the service', essential: false },
      ]),
    ).toBe(
      [
        '<question>\nWhy is there a separate Go worker?\n</question>',
        `<search_results>\n<result index="0" title="${hits[0].title}">\nRendering moved out of the service so it could sleep.\n</result>\n<result index="1" title="CV: Profile">\n\n</result>\n</search_results>`,
        '<answer>\nIt moved.\n</answer>',
        '<key_facts>\n- Rendering left the service\n</key_facts>',
      ].join('\n\n'),
    );
  });

  it('marks the facts an answer is wrong without', () => {
    expect(
      judgeBrief(question(), hits, 'It moved.', [
        { fact: 'Rendering left the service', essential: true },
      ]),
    ).toMatch(/<key_facts>\n- \(essential\) Rendering left the service\n/);
  });

  it('tells the judge when the box should have declined', () => {
    expect(
      judgeBrief(question({ group: 'no-source', expected: [] }), [], 'No.', []),
    ).toMatch(/<expected>The box should decline/);
  });
});

describe('parseKeyFacts', () => {
  it('reads the facts by question', () => {
    expect(
      parseKeyFacts({ reviewed: null, facts: { 'exp-5': ['Sheffield'] } }),
    ).toEqual({ reviewed: null, facts: { 'exp-5': ['Sheffield'] } });
  });

  it('reads a fact marked essential', () => {
    const facts = { 'exp-5': [{ fact: 'Sheffield', essential: true }] };

    expect(parseKeyFacts({ reviewed: null, facts }).facts).toEqual(facts);
  });

  it('refuses a fact marked anything but essential', () => {
    expect(() =>
      parseKeyFacts({
        reviewed: null,
        facts: { 'exp-5': [{ fact: 'Sheffield', essential: false }] },
      }),
    ).toThrow(ZodError);
  });

  it('refuses an empty fact', () => {
    expect(() =>
      parseKeyFacts({ reviewed: null, facts: { 'exp-5': [''] } }),
    ).toThrow(ZodError);
  });
});

describe('factsFor', () => {
  it('puts every fact for a question in one shape', () => {
    expect(
      factsFor(
        {
          reviewed: null,
          facts: {
            'agent-2': [
              'Rules forbid it',
              { fact: 'A guard', essential: true },
            ],
          },
        },
        'agent-2',
      ),
    ).toEqual([
      { fact: 'Rules forbid it', essential: false },
      { fact: 'A guard', essential: true },
    ]);
  });

  it('gives a question without facts none', () => {
    expect(factsFor({ reviewed: null, facts: {} }, 'none-1')).toEqual([]);
  });
});

describe('summariseAnswers', () => {
  const verdict = (overrides: Partial<Verdict> = {}): Verdict => ({
    facts: [
      { fact: 'a', present: true },
      { fact: 'b', present: false },
    ],
    unsupportedClaims: [],
    declinedWhenItShould: null,
    pass: true,
    reason: 'Fine.',
    ...overrides,
  });

  const graded = (overrides: Partial<Graded> = {}): Graded => ({
    id: 'how-3',
    group: 'how-he-works',
    checks: checkAnswer(question(), hits, answered(), 'end_turn'),
    verdict: verdict(),
    cost: 30_000,
    ms: 4_000,
    ...overrides,
  });

  const declined = (verdictOverrides: Partial<Verdict>, citesNothing = true) =>
    graded({
      id: 'none-1',
      group: 'no-source',
      checks: {
        ...checkAnswer(
          question({ group: 'no-source', expected: [] }),
          hits,
          answered('No.', []),
          'end_turn',
        ),
        citesNothing,
      },
      verdict: verdict({
        facts: [],
        declinedWhenItShould: true,
        ...verdictOverrides,
      }),
    });

  it('scores a set of answers', () => {
    expect(
      summariseAnswers([
        graded(),
        graded({
          verdict: verdict({
            unsupportedClaims: ['He wrote it in Rust.'],
            pass: false,
          }),
          checks: { ...graded().checks, citesExpected: false, short: false },
          cost: 50_000,
          ms: 6_000,
        }),
        declined({}),
        declined({ declinedWhenItShould: false }),
        /* Declined, then added a related fact with its citation. */
        declined({}, false),
      ]),
    ).toEqual({
      answers: 5,
      completed: 1,
      citesExpected: 0.5,
      declinedCorrectly: 2 / 3,
      factCoverage: 0.5,
      faithful: 0.8,
      judgePass: 0.8,
      formatClean: 0.8,
      costPerAnswer: 34_000,
      msPerAnswer: 4_400,
    });
  });

  it('leaves out answers the judge did not see', () => {
    expect(summariseAnswers([graded({ verdict: null })]).judgePass).toBe(0);
  });

  it('reports zeros for no answers at all', () => {
    expect(summariseAnswers([])).toEqual({
      answers: 0,
      completed: 0,
      citesExpected: 0,
      declinedCorrectly: 0,
      factCoverage: 0,
      faithful: 0,
      judgePass: 0,
      formatClean: 0,
      costPerAnswer: 0,
      msPerAnswer: 0,
    });
  });
});
