import Anthropic from '@anthropic-ai/sdk';
import { Index } from '@upstash/vector';

import { answer } from '../src/ask/answer.ts';
import { costOf } from '../src/ask/cost.ts';
import { retrieve } from '../src/ask/retrieve.ts';
import type { Metadata } from '../src/ask/sync.ts';

/* Asks one question the way POST /ask does (retrieval, then a streamed,
   cited answer) and prints it as it arrives, with what it cost. For checking
   answers by hand from a laptop: it skips the HTTP route, the rate limits and
   the spend counter, which the tests cover, so it needs neither Redis nor
   the rest of the service's settings.

   Every run is a billed Claude call, about $0.03-0.07.

   Run: pnpm ask:answer "Has Billy led teams?" */

const env = (name: string): string => {
  const value = process.env[name];

  if (!value) {
    console.error(`${name} is not set. Add it to .env (see .env.example).`);
    process.exit(1);
  }

  return value;
};

const question = process.argv.slice(2).join(' ').trim();

if (!question) {
  console.error('Ask a question: pnpm ask:answer "Has Billy led teams?"');
  process.exit(1);
}

const index = new Index<Metadata>({
  url: env('UPSTASH_VECTOR_REST_URL'),
  token: env('UPSTASH_VECTOR_REST_TOKEN'),
});
const claude = new Anthropic({ apiKey: env('ANTHROPIC_API_KEY') });
const siteUrl = process.env.SITE_URL ?? 'https://www.engaging.engineering';

const started = Date.now();
const hits = await retrieve(index, question, { withText: true });

console.log(`\n${hits.length} chunks retrieved:`);
for (const { id, score } of hits) console.log(`  ${score.toFixed(4)}  ${id}`);
console.log('');

const generator = answer(claude, question, hits, { siteUrl });

for (;;) {
  const next = await generator.next();

  if (next.done) {
    const { usage, stop_reason: stopReason } = next.value;

    console.log(
      `\n\n${Date.now() - started}ms, stop ${stopReason}: ${usage.input_tokens} in, ${usage.output_tokens} out, ${usage.cache_read_input_tokens ?? 0} cached, $${(costOf(usage) / 1_000_000).toFixed(4)}`,
    );
    break;
  }

  const event = next.value;

  if (event.type === 'delta') process.stdout.write(event.text);
  if (event.type === 'citation')
    console.log(`\n  [${event.title}] ${event.url}`);
  if (event.type === 'reset')
    console.log('\n[reset: the text above is withdrawn]');
  if (event.type === 'error') console.log(`\n[error: ${event.reason}]`);
}
