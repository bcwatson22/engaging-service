import { Index } from '@upstash/vector';

import { type ChunkOptions, defaultChunkOptions } from '../src/ask/chunk.ts';
import { buildCorpus } from '../src/ask/corpus.ts';
import { type Metadata, syncCorpus } from '../src/ask/sync.ts';

/* Fills a namespace of the ask index with the corpus cut a different way, so
   it can be scored with `pnpm eval:retrieval --namespace exp-<name>` without
   touching the live vectors in the default namespace. Delete it afterwards
   with --drop.

   Outside src on purpose, like the other scripts: it reads arguments and
   prints. A fill re-embeds the whole corpus, about 310 upserts, so about
   $0.0013 at pay-as-you-go prices.

   Run: pnpm ask:experiment --name strip --strip-html [--cv-bullets 3]
                            [--max-chars 1000] [--overlap 100]
        pnpm ask:experiment --name strip --drop */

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

const name = argument('name');

if (!name || !/^[a-z0-9-]+$/.test(name)) {
  console.error('--name is required: lower case letters, digits and hyphens.');
  process.exit(1);
}

const namespace = `exp-${name}`;
const index = new Index<Metadata>({
  url: env('UPSTASH_VECTOR_REST_URL'),
  token: env('UPSTASH_VECTOR_REST_TOKEN'),
});

if (process.argv.includes('--drop')) {
  await index.deleteNamespace(namespace);
  console.log(`Deleted namespace ${namespace}`);
  process.exit(0);
}

const number = (flag: string, fallback: number): number => {
  const value = argument(flag);

  return value === undefined ? fallback : Number(value);
};

const bullets = argument('cv-bullets');
const options: ChunkOptions = {
  maxChars: number('max-chars', defaultChunkOptions.maxChars),
  overlapChars: number('overlap', defaultChunkOptions.overlapChars),
  stripHtml: process.argv.includes('--strip-html'),
  cvBullets: bullets === undefined ? null : Number(bullets),
};

const corpus = await buildCorpus(
  {
    fetch,
    token: env('GITHUB_TOKEN'),
    siteUrl: process.env.SITE_URL ?? 'https://www.engaging.engineering',
    now: () => new Date(),
  },
  'all',
  options,
);

/* force, because a namespace being refilled with a new cut has nothing in it
   worth protecting from a shrinking source. */
const { run } = await syncCorpus(index.namespace(namespace), corpus, {
  force: true,
});

const sizes = corpus.chunks
  .map(({ text }) => text.length)
  .sort((a, b) => a - b);

console.log(`\n${namespace}: ${JSON.stringify(options)}`);
console.log(
  `${corpus.chunks.length} chunks (median ${sizes[Math.floor(sizes.length / 2)]} chars): ${run.upserted} upserted, ${run.unchanged} unchanged, ${run.deleted} deleted`,
);
console.log(`Score it: pnpm eval:retrieval --namespace ${namespace}`);
