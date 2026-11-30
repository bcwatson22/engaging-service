import { readFileSync } from 'node:fs';

import { ZodError } from 'zod';

import {
  type Question,
  type Scored,
  hitAt,
  parseQuestions,
  recallAt,
  reciprocalRank,
  scoreQuestion,
  separate,
  summarise,
} from './evaluate.ts';
import type { Hit } from './retrieve.ts';

const question = (overrides: Partial<Question> = {}): Question => ({
  id: 'how-3',
  group: 'how-he-works',
  question: 'Why is there a separate Go worker?',
  expected: [
    'doc:engaging-worker/README.md#why-it-exists',
    'doc:engaging-service/README.md#the-render-half-is-moving-to-go',
  ],
  split: 'dev',
  ...overrides,
});

const hit = (sourceKey: string, score = 0.03): Hit => ({
  id: `${sourceKey}:0`,
  sourceKey,
  score,
  title: sourceKey,
  url: `https://example.com/${sourceKey}`,
});

/* Builds a scored question straight from ranks, for the metric tests. */
const scored = (
  ranks: (number | null)[],
  overrides: Partial<Scored> = {},
): Scored => ({
  id: 'how-3',
  group: 'how-he-works',
  split: 'dev',
  claudeOnly: false,
  expected: ranks.map((_, index) => `source-${index}`),
  ranks: Object.fromEntries(
    ranks.map((rank, index) => [`source-${index}`, rank]),
  ),
  topScore: 0.03,
  ...overrides,
});

describe('parseQuestions', () => {
  const file = (questions: unknown[], reviewed: unknown = null) => ({
    reviewed,
    questions,
  });

  it('reads the real question file', () => {
    const json: unknown = JSON.parse(
      readFileSync('evals/ask/questions.json', 'utf8'),
    );

    expect(parseQuestions(json).questions.length).toBeGreaterThanOrEqual(30);
  });

  it('reads who reviewed the questions and when', () => {
    expect(
      parseQuestions(file([question()], { by: 'Billy', on: '2026-12-01' }))
        .reviewed,
    ).toEqual({ by: 'Billy', on: '2026-12-01' });
  });

  it('accepts a no-source question that expects nothing', () => {
    expect(() =>
      parseQuestions(
        file([question({ id: 'none-1', group: 'no-source', expected: [] })]),
      ),
    ).not.toThrow();
  });

  it('accepts an agent question only a CLAUDE.md answers', () => {
    expect(() =>
      parseQuestions(
        file([
          question({
            id: 'agent-8',
            group: 'agent-workflow',
            expected: [],
            claudeOnly: true,
          }),
        ]),
      ),
    ).not.toThrow();
  });

  it.each([
    ['a no-source question that expects a source', { group: 'no-source' }],
    ['an answerable question that expects nothing', { expected: [] }],
    ['an id in the wrong shape', { id: 'How 3' }],
    ['an empty question', { question: '  ' }],
    ['an unknown split', { split: 'test' }],
    ['a field it does not know', { notes: 'check later' }],
  ])('refuses %s', (_label, overrides) => {
    expect(() =>
      parseQuestions(file([{ ...question(), ...overrides }])),
    ).toThrow(ZodError);
  });

  it('refuses two questions with the same id', () => {
    expect(() => parseQuestions(file([question(), question()]))).toThrow(
      /unique/,
    );
  });
});

describe('scoreQuestion', () => {
  it('ranks each expected source by its first chunk', () => {
    expect(
      scoreQuestion(question(), [
        hit('doc:engaging-worker/README.md#go'),
        hit('doc:engaging-worker/README.md#why-it-exists'),
        hit('doc:engaging-worker/README.md#why-it-exists'),
      ]).ranks,
    ).toEqual({
      'doc:engaging-worker/README.md#why-it-exists': 2,
      'doc:engaging-service/README.md#the-render-half-is-moving-to-go': null,
    });
  });

  it('keeps the best score', () => {
    expect(
      scoreQuestion(question(), [hit('cv:profile', 0.9), hit('cv:skills', 0.4)])
        .topScore,
    ).toBe(0.9);
  });

  it('has no best score when nothing came back', () => {
    expect(scoreQuestion(question(), []).topScore).toBeNull();
  });

  it("carries the question's group, split and claude-only flag", () => {
    expect(
      scoreQuestion(
        question({
          group: 'agent-workflow',
          split: 'held-out',
          expected: [],
          claudeOnly: true,
        }),
        [],
      ),
    ).toMatchObject({
      group: 'agent-workflow',
      split: 'held-out',
      claudeOnly: true,
    });
  });

  it('reads a question with no claude-only flag as not claude-only', () => {
    expect(scoreQuestion(question(), []).claudeOnly).toBe(false);
  });
});

describe('recallAt', () => {
  it('is the share of sources with a chunk in the top k', () => {
    expect(recallAt(scored([1, 7, null, 12]), 10)).toBe(0.5);
  });

  it('counts a source exactly at k', () => {
    expect(recallAt(scored([5]), 5)).toBe(1);
  });
});

describe('hitAt', () => {
  it('is true when any source made the top k', () => {
    expect(hitAt(scored([null, 4]), 5)).toBe(true);
  });

  it('is false when none did', () => {
    expect(hitAt(scored([6, null]), 5)).toBe(false);
  });
});

describe('reciprocalRank', () => {
  it('is one over the best rank', () => {
    expect(reciprocalRank(scored([4, 2, null]))).toBe(0.5);
  });

  it('is zero when no source came back', () => {
    expect(reciprocalRank(scored([null, null]))).toBe(0);
  });
});

describe('summarise', () => {
  it('averages over the questions that expect a source', () => {
    expect(
      summarise('dev', [
        scored([1, null]),
        scored([6]),
        scored([12]),
        scored([20]),
        scored([], { group: 'no-source' }),
      ]),
    ).toEqual({
      label: 'dev',
      questions: 4,
      recall5: 0.5 / 4,
      recall10: 1.5 / 4,
      recall15: 2.5 / 4,
      hit5: 1 / 4,
      hit10: 2 / 4,
      hit15: 3 / 4,
      mrr: (1 + 1 / 6 + 1 / 12 + 1 / 20) / 4,
    });
  });

  it('reports zeros when nothing expects a source', () => {
    expect(summarise('none', [scored([], { group: 'no-source' })])).toEqual({
      label: 'none',
      questions: 0,
      recall5: 0,
      recall10: 0,
      recall15: 0,
      hit5: 0,
      hit10: 0,
      hit15: 0,
      mrr: 0,
    });
  });
});

describe('separate', () => {
  const answerable = (topScore: number | null) => scored([1], { topScore });
  const none = (topScore: number | null) =>
    scored([], { group: 'no-source', topScore });

  it('finds a threshold that splits the two cleanly when one exists', () => {
    expect(
      separate([none(0.2), none(0.3), answerable(0.6), answerable(0.8)]),
    ).toEqual({ threshold: 0.6, falseAccept: 0, falseReject: 0 });
  });

  it('reports the mistakes when no threshold is clean', () => {
    expect(
      separate([none(0.2), none(0.7), answerable(0.5), answerable(0.8)]),
    ).toEqual({ threshold: 0.5, falseAccept: 0.5, falseReject: 0 });
  });

  /* Declining less is the safer error: the prompt can still say "I don't
     know", but a skipped call can never answer. */
  it('prefers the lower of two equally good thresholds', () => {
    expect(separate([none(0.5), answerable(0.5)])?.threshold).toBe(0.5);
  });

  it('ignores questions that got nothing back', () => {
    expect(separate([none(null), none(0.1), answerable(0.9)])).toEqual({
      threshold: 0.9,
      falseAccept: 0,
      falseReject: 0,
    });
  });

  it('has nothing to say without both kinds of question', () => {
    expect(separate([answerable(0.9)])).toBeNull();
  });
});
