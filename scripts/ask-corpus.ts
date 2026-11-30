import { buildCorpus } from '../src/ask/corpus.ts';

/* Prints the corpus the ask index would hold, for a person to read before
   anything is upserted. Reads the live CV and GitHub, writes nothing.

   Outside src on purpose, like scripts/dependencies.ts: it only parses
   arguments and prints. Everything it calls lives in src/ask, where it is
   tested; src/ask uses .ts import extensions so this runs under plain Node
   (see tsconfig.json).

   Run: pnpm ask:corpus [--full]
   --full prints every chunk's text rather than its first line. */

const token = process.env.GITHUB_TOKEN;
const siteUrl = process.env.SITE_URL ?? 'https://www.engaging.engineering';
const full = process.argv.includes('--full');

if (!token) {
  console.error('GITHUB_TOKEN is not set. Add it to .env (see .env.example).');
  process.exit(1);
}

const corpus = await buildCorpus({
  fetch,
  token,
  siteUrl,
  now: () => new Date(),
});

console.log('\nSources');
console.table(
  corpus.sources.map(({ key, ok, items, chunks, reason }) => ({
    source: key,
    ok,
    items,
    chunks,
    reason: reason ?? '',
  })),
);

console.log(`\nFlagged for review (${corpus.flagged.length}), not indexed`);
for (const { key, flags, fingerprint } of corpus.flagged)
  console.log(
    `  ${key}: ${flags.map(({ kind, match }) => `${kind} "${match}"`).join(', ')}\n    fingerprint ${fingerprint}`,
  );

const sizes = corpus.chunks
  .map(({ text }) => text.length)
  .sort((a, b) => a - b);
const median = sizes[Math.floor(sizes.length / 2)] ?? 0;

console.log(
  `\nChunks (${corpus.chunks.length}; median ${median} chars, longest ${sizes.at(-1) ?? 0})`,
);
for (const chunk of corpus.chunks) {
  console.log(`\n- ${chunk.id}  [${chunk.text.length} chars]`);
  console.log(`  ${chunk.title}`);
  console.log(`  ${chunk.url}`);
  console.log(
    full
      ? chunk.text.replace(/^/gm, '    ')
      : `    ${chunk.text.split('\n').find((line, index) => index > 0 && line.trim()) ?? ''}`,
  );
}
