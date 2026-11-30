import { buildCorpus } from '../src/ask/corpus.ts';
import { syncCorpus } from '../src/ask/sync.ts';
import { createVectorIndex } from '../src/ask/vector-index.ts';

/* Compares the corpus with what the ask index holds and prints what a run
   would change. Writes nothing unless told to.

   Outside src on purpose, like scripts/ask-corpus.ts: it reads arguments and
   prints, and everything it calls is tested in src/ask.

   It takes no lock. The deployed service locks its runs in Redis, and this
   is for checking by hand, so a --write here should not be run alongside
   the 03:40 nightly run or within ten minutes of a CMS publish.

   Run: pnpm ask:sync [--write] [--force]
   --write  upserts and deletes for real (bills Upstash per vector written)
   --force  deletes from a source even if it has shrunk by more than half */

const env = (name: string): string => {
  const value = process.env[name];

  if (!value) {
    console.error(`${name} is not set. Add it to .env (see .env.example).`);
    process.exit(1);
  }

  return value;
};

const write = process.argv.includes('--write');
const force = process.argv.includes('--force');

const corpus = await buildCorpus({
  fetch,
  token: env('GITHUB_TOKEN'),
  siteUrl: process.env.SITE_URL ?? 'https://www.engaging.engineering',
  now: () => new Date(),
});

const { run, changes } = await syncCorpus(
  createVectorIndex(
    env('UPSTASH_VECTOR_REST_URL'),
    env('UPSTASH_VECTOR_REST_TOKEN'),
  ),
  corpus,
  { force, write },
);

console.log(write ? '\nWritten' : '\nDry run: nothing written');
console.table(run.sources);
console.log(
  `Totals: ${run.upserted} ${write ? 'upserted' : 'to upsert'}, ${run.unchanged} unchanged, ${run.deleted} ${write ? 'deleted' : 'to delete'}, ${run.withheld} withheld`,
);

if (run.failed.length > 0) console.log(`Not read: ${run.failed.join(', ')}`);
if (run.flagged.length > 0)
  console.log(`Held back by the scan: ${run.flagged.join(', ')}`);

for (const [key, { upserted, deleted }] of Object.entries(changes)) {
  if (upserted.length + deleted.length === 0) continue;

  console.log(`\n${key}`);
  for (const id of upserted) console.log(`  + ${id}`);
  for (const id of deleted) console.log(`  - ${id}`);
}
