import { z } from 'zod';

import type { Hit } from './retrieve.ts';

/* The retrieval eval: did the chunks that answer a question come back, and
   how high? Computed from ids alone, with no model involved, so a run costs
   one Vector query per question and nothing else. */

const groups = [
  'experience',
  'how-he-works',
  'agent-workflow',
  'no-source',
] as const;

type Group = (typeof groups)[number];

const splits = ['dev', 'held-out'] as const;

type Split = (typeof splits)[number];

/* expected holds source keys (pr:engaging#26, doc:.../README.md#slug,
   cv:company/title-start), never chunk ids, so changing the chunk size in an
   experiment does not invalidate a single label.

   claudeOnly marks an agent-workflow question that only a gitignored
   CLAUDE.md answers today. Its expected list is empty, which is the honest
   label while those files stay private; the count of them is half of the
   rule that decides whether to publish the files (see the plan's phase 3). */
const questionSchema = z
  .object({
    id: z.string().regex(/^[a-z]+-\d+$/),
    group: z.enum(groups),
    question: z.string().trim().min(1),
    expected: z.array(z.string().min(1)),
    split: z.enum(splits),
    claudeOnly: z.boolean().optional(),
  })
  .strict()
  .refine(
    ({ group, expected, claudeOnly }) =>
      group === 'no-source'
        ? expected.length === 0
        : expected.length > 0 || claudeOnly === true,
    {
      message:
        'no-source questions expect nothing; any other question expects a source unless claudeOnly',
    },
  );

type Question = z.infer<typeof questionSchema>;

/* reviewed stays null until Billy has read every question and label. The
   runner says so on every run until then, because a score against labels
   nobody checked measures the labeller, not the retrieval. */
const fileSchema = z
  .object({
    reviewed: z.object({ by: z.string(), on: z.string() }).nullable(),
    questions: z.array(questionSchema).min(1),
  })
  .strict()
  .refine(
    ({ questions }) =>
      new Set(questions.map(({ id }) => id)).size === questions.length,
    { message: 'question ids must be unique' },
  );

type QuestionFile = z.infer<typeof fileSchema>;

const parseQuestions = (json: unknown): QuestionFile => fileSchema.parse(json);

type Scored = {
  id: string;
  group: Group;
  split: Split;
  claudeOnly: boolean;
  expected: string[];
  /* The 1-based rank of the first chunk from each expected source, or null
     when none came back. */
  ranks: Record<string, number | null>;
  topScore: number | null;
};

const scoreQuestion = (question: Question, hits: Hit[]): Scored => {
  const rankOf = (sourceKey: string): number | null => {
    const index = hits.findIndex((hit) => hit.sourceKey === sourceKey);

    return index === -1 ? null : index + 1;
  };

  return {
    id: question.id,
    group: question.group,
    split: question.split,
    claudeOnly: question.claudeOnly ?? false,
    expected: question.expected,
    ranks: Object.fromEntries(
      question.expected.map((key) => [key, rankOf(key)]),
    ),
    topScore: hits[0]?.score ?? null,
  };
};

const ranksOf = ({ ranks }: Scored): (number | null)[] => Object.values(ranks);

/* The share of a question's sources with a chunk in the top k. */
const recallAt = (scored: Scored, k: number): number =>
  ranksOf(scored).filter((rank) => rank !== null && rank <= k).length /
  scored.expected.length;

/* Whether any of its sources made the top k: the looser measure, since one
   good source is often enough to answer. */
const hitAt = (scored: Scored, k: number): boolean =>
  ranksOf(scored).some((rank) => rank !== null && rank <= k);

const reciprocalRank = (scored: Scored): number => {
  const found = ranksOf(scored).filter((rank): rank is number => rank !== null);

  return found.length > 0 ? 1 / Math.min(...found) : 0;
};

const mean = (values: number[]): number =>
  values.length > 0
    ? values.reduce((sum, value) => sum + value, 0) / values.length
    : 0;

type Summary = {
  label: string;
  questions: number;
  recall5: number;
  recall10: number;
  /* 15 as well as 10: with 1,000-character chunks, fifteen hold about as much
     text as ten of the 2,000-character ones, so @15 is the like-for-like
     measure when comparing the two. */
  recall15: number;
  hit5: number;
  hit10: number;
  hit15: number;
  mrr: number;
};

/* Averages over the questions that expect a source. No-source and
   claude-only questions have nothing to recall, so they are measured by
   separation instead. */
const summarise = (label: string, scored: Scored[]): Summary => {
  const answerable = scored.filter(({ expected }) => expected.length > 0);

  return {
    label,
    questions: answerable.length,
    recall5: mean(answerable.map((item) => recallAt(item, 5))),
    recall10: mean(answerable.map((item) => recallAt(item, 10))),
    recall15: mean(answerable.map((item) => recallAt(item, 15))),
    hit5: mean(answerable.map((item) => (hitAt(item, 5) ? 1 : 0))),
    hit10: mean(answerable.map((item) => (hitAt(item, 10) ? 1 : 0))),
    hit15: mean(answerable.map((item) => (hitAt(item, 15) ? 1 : 0))),
    mrr: mean(answerable.map(reciprocalRank)),
  };
};

type Separation = {
  threshold: number;
  /* No-source questions whose best chunk scored at or above the threshold,
     so would have been answered when they should have been declined. */
  falseAccept: number;
  /* Answerable questions whose best chunk scored below it, so would have
     been declined when they could have been answered. */
  falseReject: number;
};

/* Whether one score cleanly separates questions with no source from those
   with one. If it does, phase 4 can decline below it without calling Claude.
   Tried at every top score seen; the best is the one with the fewest
   mistakes either way, and ties go to the lower threshold, which declines
   less. Scores are only comparable within one mode: a fused hybrid score is
   not a cosine similarity. */
const separate = (scored: Scored[]): Separation | null => {
  const tops = (wanted: boolean): number[] =>
    scored
      .filter((item) => (item.expected.length === 0) === wanted)
      .flatMap(({ topScore }) => (topScore === null ? [] : [topScore]));
  const none = tops(true);
  const some = tops(false);

  if (none.length === 0 || some.length === 0) return null;

  return [...none, ...some]
    .sort((a, b) => a - b)
    .map((threshold) => ({
      threshold,
      falseAccept:
        none.filter((score) => score >= threshold).length / none.length,
      falseReject:
        some.filter((score) => score < threshold).length / some.length,
    }))
    .reduce((best, candidate) =>
      candidate.falseAccept + candidate.falseReject <
      best.falseAccept + best.falseReject
        ? candidate
        : best,
    );
};

export {
  groups,
  hitAt,
  parseQuestions,
  recallAt,
  reciprocalRank,
  scoreQuestion,
  separate,
  splits,
  summarise,
};
export type {
  Group,
  Question,
  QuestionFile,
  Scored,
  Separation,
  Split,
  Summary,
};
