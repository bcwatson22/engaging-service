import { readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { Index } from '@upstash/vector';

import { type AnswerEvent, answer } from '../src/ask/answer.ts';
import { type Model, costOf, pricesFor } from '../src/ask/cost.ts';
import { type Question, parseQuestions } from '../src/ask/evaluate.ts';
import {
  type Graded,
  type Verdict,
  answeredFrom,
  checkAnswer,
  factsFor,
  judgeBrief,
  judgeInstructions,
  parseKeyFacts,
  summariseAnswers,
  verdictSchema,
} from '../src/ask/grade.ts';
import { type Hit, retrieve } from '../src/ask/retrieve.ts';
import type { Metadata } from '../src/ask/sync.ts';

/* The answer eval: every question in evals/ask/questions.json answered the
   way POST /ask answers it, then graded. Checks that need no model run on
   every answer; a judge model then checks Billy's key facts
   (evals/ask/key-facts.json) and that every claim traces to the sources.

   Billed: one answer per question per model, plus one judge call per answer.
   Without --confirm it prints the estimate and stops, so nothing is spent by
   accident.

   Run: pnpm eval:answers --models opus,sonnet,haiku [--judge opus]
                          [--split dev|held-out|all] [--limit 10]
                          [--ids exp-9,agent-2] [--namespace exp-name]
                          [--confirm]
   --ids picks questions by id, whatever their split. --namespace retrieves
   from an experiment's namespace rather than the live index, to see whether
   a change to the corpus changes the answers before it is merged.
   Writes every answer and verdict as JSON, plus a review sheet for checking
   the judge by hand, to the temp directory (or --out <dir>).

   Calibrating the judge re-grades answers already given, so a change to the
   judge costs judge calls only:
        pnpm eval:answers --rejudge <results.json> [--only opus:how-10,...]
                          [--marks <marks.json>] [--judge haiku] [--confirm]
   marks.json maps "model:id" to Billy's own pass or fail, and the run prints
   how often the judge agreed with him. */

const aliases: Record<string, Model> = {
  opus: 'claude-opus-5-5',
  sonnet: 'claude-sonnet-5-5',
  haiku: 'claude-haiku-5-5',
};

/* Typical costs, in dollars, for the estimate only: an answer at about 5k
   tokens in and 700 out, and a judge call at about 6k in and 600 out. */
const typicalAnswer: Record<Model, number> = {
  'claude-opus-5-5': 0.034,
  'claude-sonnet-5-5': 0.017,
  'claude-haiku-5-5': 0.001,
};
const typicalJudge: Record<Model, number> = {
  'claude-opus-5-5': 0.036,
  'claude-sonnet-5-5': 0.018,
  'claude-haiku-5-5': 0.001,
};

type Row = Graded & { model: Model; question: string; answer: string };

/* The retrieved chunks are saved with the answers, so a later re-grade shows
   the judge exactly what the answer was given rather than what the index
   holds by then. */
type Results = { hits: Record<string, Hit[]>; rows: Row[] };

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

const modelOf = (alias: string): Model => {
  const model = aliases[alias.trim()];

  if (!model) {
    console.error(`Unknown model "${alias}". Use opus, sonnet or haiku.`);
    process.exit(1);
  }

  return model;
};

const aliasOf = (model: Model): string =>
  Object.keys(aliases).find((alias) => aliases[alias] === model) ?? model;

const judge = modelOf(argument('judge') ?? 'opus');
const outDir = argument('out') ?? tmpdir();
const siteUrl = process.env.SITE_URL ?? 'https://www.engaging.engineering';
const rejudging = argument('rejudge');

const file = parseQuestions(
  JSON.parse(readFileSync('evals/ask/questions.json', 'utf8')),
);
const questionFor = new Map(file.questions.map((q) => [q.id, q]));
const keyFacts = parseKeyFacts(
  JSON.parse(readFileSync('evals/ask/key-facts.json', 'utf8')),
);

if (!keyFacts.reviewed)
  console.warn(
    '\nThe key facts have not been reviewed yet, so the judge is grading against a draft.',
  );

/* An older results file is a bare array of rows, with no hits saved. */
const previous: Results | undefined = rejudging
  ? (() => {
      const json: unknown = JSON.parse(readFileSync(rejudging, 'utf8'));

      return Array.isArray(json)
        ? { hits: {}, rows: json as Row[] }
        : (json as Results);
    })()
  : undefined;

const only = argument('only')
  ?.split(',')
  .map((entry) => {
    const [alias, id] = entry.split(':');

    return `${modelOf(alias)}:${id}`;
  });

const models = (argument('models') ?? 'opus').split(',').map(modelOf);
const split = argument('split') ?? 'dev';
const limit = Number(argument('limit') ?? Infinity);
const ids = argument('ids')?.split(',');
const namespace = argument('namespace');

const questions: Question[] = previous
  ? []
  : file.questions
      .filter((question) =>
        ids
          ? ids.includes(question.id)
          : split === 'all' || question.split === split,
      )
      .slice(0, limit);

const regrading = previous
  ? previous.rows.filter(
      (row) => !only || only.includes(`${row.model}:${row.id}`),
    )
  : [];

const estimate = previous
  ? regrading.length * typicalJudge[judge]
  : questions.length *
    (models.reduce((sum, model) => sum + typicalAnswer[model], 0) +
      models.length * typicalJudge[judge]);

console.log(
  previous
    ? `\nRe-grading ${regrading.length} answers, judged by ${judge}: about $${estimate.toFixed(2)}`
    : `\n${questions.length} questions (${ids ? ids.join(', ') : split}) x ${models.join(', ')}, judged by ${judge}${namespace ? `, from ${namespace}` : ''}: about $${estimate.toFixed(2)}`,
);

if (!process.argv.includes('--confirm')) {
  console.log('Nothing spent. Add --confirm to run it.');
  process.exit(0);
}

const index = new Index<Metadata>({
  url: env('UPSTASH_VECTOR_REST_URL'),
  token: env('UPSTASH_VECTOR_REST_TOKEN'),
});
const target = namespace ? index.namespace(namespace) : index;
const claude = new Anthropic({ apiKey: env('ANTHROPIC_API_KEY') });

/* Retrieved once per question and shared by every model, so the models are
   compared on identical sources. */
const hitsFor: Record<string, Hit[]> = { ...previous?.hits };

for (const id of new Set([
  ...questions.map((question) => question.id),
  ...regrading.map((row) => row.id),
]))
  hitsFor[id] ??= await retrieve(target, questionFor.get(id)?.question ?? '', {
    withText: true,
  });

if (previous && regrading.some((row) => !previous.hits[row.id]))
  console.warn(
    'This results file saved no hits, so they were retrieved again and may differ from what the answers were given.',
  );

let spent = 0;

const judged = async (
  question: Question,
  answerText: string,
): Promise<Verdict | null> => {
  const graded = await claude.messages.parse({
    model: judge,
    max_tokens: 2000,
    output_config: { effort: 'low', format: zodOutputFormat(verdictSchema) },
    system: judgeInstructions,
    messages: [
      {
        role: 'user',
        content: judgeBrief(
          question,
          hitsFor[question.id] ?? [],
          answerText,
          factsFor(keyFacts, question.id),
        ),
      },
    ],
  });

  spent += costOf(graded.usage, pricesFor[judge]);

  return graded.parsed_output ?? null;
};

const rows: Row[] = [];

if (previous) {
  for (const row of regrading) {
    const question = questionFor.get(row.id);

    if (!question) continue;

    const verdict = await judged(question, row.answer);

    rows.push({ ...row, verdict });
    console.log(
      `${aliasOf(row.model)}:${row.id}  ${row.verdict?.pass ? 'pass' : 'fail'} -> ${verdict?.pass ? 'pass' : 'fail'}  ${verdict?.reason ?? ''}`,
    );
  }
} else {
  for (const model of models) {
    for (const question of questions) {
      const hits = hitsFor[question.id] ?? [];
      const started = Date.now();
      const events: AnswerEvent[] = [];
      const generator = answer(claude, question.question, hits, {
        siteUrl,
        model,
      });
      let final: Anthropic.Message | undefined;

      for (;;) {
        const next = await generator.next();

        if (next.done) {
          final = next.value;
          break;
        }

        events.push(next.value);
      }

      const ms = Date.now() - started;
      const answered = answeredFrom(events);
      const cost = costOf(final.usage, pricesFor[model]);
      const verdict = await judged(question, answered.text);

      spent += cost;
      rows.push({
        id: question.id,
        group: question.group,
        model,
        question: question.question,
        answer: answered.text,
        checks: checkAnswer(question, hits, answered, final.stop_reason ?? ''),
        verdict,
        cost,
        ms,
      });

      process.stdout.write(verdict?.pass ? '.' : 'x');
    }

    process.stdout.write(` ${model}\n`);
  }
}

const percent = (value: number): string => `${Math.round(value * 100)}%`;

if (!previous)
  console.table(
    models.map((model) => {
      const summary = summariseAnswers(
        rows.filter((row) => row.model === model),
      );

      return {
        model,
        answers: summary.answers,
        completed: percent(summary.completed),
        'cites a right source': percent(summary.citesExpected),
        'declines when it should': percent(summary.declinedCorrectly),
        'key facts': percent(summary.factCoverage),
        faithful: percent(summary.faithful),
        'judge pass': percent(summary.judgePass),
        'format clean': percent(summary.formatClean),
        'cost per answer': `$${(summary.costPerAnswer / 1_000_000).toFixed(4)}`,
        'seconds per answer': (summary.msPerAnswer / 1000).toFixed(1),
      };
    }),
  );

const marksPath = argument('marks');

if (marksPath) {
  const marks = JSON.parse(readFileSync(marksPath, 'utf8')) as Record<
    string,
    boolean
  >;
  const compared = rows.flatMap((row) => {
    const mark = marks[`${aliasOf(row.model)}:${row.id}`];

    return mark === undefined || !row.verdict
      ? []
      : [
          {
            key: `${aliasOf(row.model)}:${row.id}`,
            agrees: row.verdict.pass === mark,
          },
        ];
  });

  console.log(
    `\nJudge agreed with Billy on ${compared.filter(({ agrees }) => agrees).length} of ${compared.length}.`,
  );

  for (const { key } of compared.filter(({ agrees }) => !agrees))
    console.log(`  disagreed: ${key}`);
}

console.log(`Spent about $${(spent / 1_000_000).toFixed(2)}`);

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const kind = previous ? 'ask-rejudge' : 'ask-eval';
const jsonPath = join(outDir, `${kind}-${stamp}.json`);
const sheetPath = join(outDir, `${kind}-${stamp}.md`);
const results: Results = { hits: hitsFor, rows };

writeFileSync(jsonPath, `${JSON.stringify(results, null, 2)}\n`);

/* For calibrating the judge: Billy marks each verdict right or wrong, and the
   judge is trusted only if he agrees with nearly all of them. */
writeFileSync(
  sheetPath,
  [
    `# Answer eval review sheet, ${stamp}`,
    '',
    "For each answer: is the judge's verdict right? Mark agree or disagree.",
    '',
    ...rows.flatMap(({ id, model, question, answer: text, verdict }) => [
      `## ${id} (${model})`,
      '',
      `**Question:** ${question}`,
      '',
      `**Answer:** ${text || '(nothing shown)'}`,
      '',
      `**Judge:** ${verdict ? `${verdict.pass ? 'pass' : 'fail'}. ${verdict.reason}` : 'no verdict'}`,
      ...(verdict?.unsupportedClaims.length
        ? [`Unsupported: ${verdict.unsupportedClaims.join('; ')}`]
        : []),
      '',
      'Agree: ',
      '',
    ]),
  ].join('\n'),
);

console.log(`\nAnswers and verdicts: ${jsonPath}\nReview sheet: ${sheetPath}`);
