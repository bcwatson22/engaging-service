import { readFileSync } from 'node:fs';

import { Index } from '@upstash/vector';

import {
  type Group,
  type Scored,
  groups,
  parseQuestions,
  scoreQuestion,
  separate,
  summarise,
} from '../src/ask/evaluate.ts';
import { type Mode, modes, retrieve } from '../src/ask/retrieve.ts';
import { type Metadata, readIndexed } from '../src/ask/sync.ts';

/* The retrieval eval: asks every question in evals/ask/questions.json of the
   live index and scores where the expected sources came back. No model is
   involved; a run costs one Vector query per question per mode, plus one
   range to check the labels, so the dev split across all three modes is
   about 90 operations.

   Outside src on purpose, like the other scripts: it reads arguments and
   prints, and everything it calls is tested in src/ask.

   Run: pnpm eval:retrieval [--mode dense|rrf|dbsf] [--split dev|held-out|all]
                            [--namespace name] [--show]
   --mode       one mode rather than all three
   --split      dev by default. Score held-out only for a configuration you
                mean to keep, or it stops being held out.
   --namespace  an experiment's namespace rather than the live index
   --show       list each question's sources and where they ranked */

/* Fifteen, so @15 can be scored; @5 and @10 come from the same ranks. */
const topK = 15;

const argument = (name: string): string | undefined => {
  const index = process.argv.indexOf(`--${name}`);

  return index === -1 ? undefined : process.argv[index + 1];
};

const env = (name: string): string => {
  const value = process.env[name];

  if (!value) {
    console.error(`${name} is not set. Add it to .env (see .env.example).`);
    process.exit(1);
  }

  return value;
};

const split = argument('split') ?? 'dev';
const namespace = argument('namespace');
const chosen = argument('mode') as Mode | undefined;
const show = process.argv.includes('--show');

const file = parseQuestions(
  JSON.parse(readFileSync('evals/ask/questions.json', 'utf8')),
);

if (!file.reviewed)
  console.warn(
    '\nThese questions and labels have not been reviewed yet, so the scores below measure the labels as much as the retrieval.',
  );

const index = new Index<Metadata>({
  url: env('UPSTASH_VECTOR_REST_URL'),
  token: env('UPSTASH_VECTOR_REST_TOKEN'),
});
const target = namespace ? index.namespace(namespace) : index;

/* A label naming a source the index does not hold can never be found, and
   would read as a retrieval miss. Caught here instead, before any query. */
const indexed = new Set(
  [...(await readIndexed(target, '')).keys()].map((id) =>
    id.replace(/:\d+$/, ''),
  ),
);
const missing = file.questions
  .flatMap(({ expected }) => expected)
  .filter((key) => !indexed.has(key));

if (missing.length > 0) {
  console.error(
    `\nExpected sources the index does not hold:\n  ${[...new Set(missing)].join('\n  ')}`,
  );
  process.exit(1);
}

const questions = file.questions.filter(
  (question) => split === 'all' || question.split === split,
);

const percent = (value: number): string => `${Math.round(value * 100)}%`;

console.log(
  `\n${questions.length} questions (${split}), top ${topK}, ${namespace ? `namespace ${namespace}` : 'live index'}`,
);

for (const mode of chosen ? [chosen] : modes) {
  const scored: Scored[] = [];

  for (const question of questions)
    scored.push(
      scoreQuestion(
        question,
        await retrieve(target, question.question, { topK, mode }),
      ),
    );

  const rows = [
    summarise('all', scored),
    ...groups
      .filter((group: Group) => group !== 'no-source')
      .map((group) =>
        summarise(
          group,
          scored.filter((item) => item.group === group),
        ),
      ),
  ];

  console.log(`\n${mode}`);
  console.table(
    rows.map(
      ({
        label,
        questions: count,
        recall5,
        recall10,
        recall15,
        hit5,
        hit10,
        hit15,
        mrr,
      }) => ({
        group: label,
        questions: count,
        'recall@5': percent(recall5),
        'recall@10': percent(recall10),
        'recall@15': percent(recall15),
        'hit@5': percent(hit5),
        'hit@10': percent(hit10),
        'hit@15': percent(hit15),
        mrr: mrr.toFixed(2),
      }),
    ),
  );

  const separation = separate(scored);

  console.log(
    separation
      ? `No-source threshold ${separation.threshold.toFixed(4)}: ${percent(separation.falseAccept)} of no-source questions would be answered, ${percent(separation.falseReject)} of answerable ones declined`
      : 'No-source threshold: not enough of both kinds of question to say',
  );

  const agent = scored.filter(({ group }) => group === 'agent-workflow');

  console.log(
    `Agent-workflow questions only a CLAUDE.md answers: ${agent.filter(({ claudeOnly }) => claudeOnly).length} of ${agent.length}`,
  );

  if (show)
    for (const { id, ranks, topScore } of scored)
      console.log(
        `  ${id} (top ${topScore?.toFixed(4) ?? 'none'}): ${
          Object.entries(ranks)
            .map(([key, rank]) => `${key} ${rank ?? 'missed'}`)
            .join(', ') || 'expects nothing'
        }`,
      );
}
