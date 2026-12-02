import type Anthropic from '@anthropic-ai/sdk';

/* What an answer costs, in whole micro-dollars so Redis can count it with
   INCRBY, which takes integers only.

   Per model, checked against the claude-api skill on 2026-12-01. A dollar
   per million tokens is a micro-dollar per token. Output includes thinking,
   which is billed as output; cache writes are 1.25x input on the 5-minute
   TTL. Opus 5.5 answers visitors; Sonnet 5.5 and Haiku 5.5 are here so the
   answer eval can price a cheaper model before Billy decides on one. Haiku's
   prices are for prompts of 100K tokens or fewer, which every answer is. */
type Model = 'claude-opus-5-5' | 'claude-sonnet-5-5' | 'claude-haiku-5-5';

type Prices = {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
};

const pricesFor: Record<Model, Prices> = {
  'claude-opus-5-5': { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
  'claude-sonnet-5-5': {
    input: 2,
    output: 10,
    cacheWrite: 2.5,
    cacheRead: 0.1,
  },
  'claude-haiku-5-5': {
    input: 0.1,
    output: 0.5,
    cacheWrite: 0.125,
    cacheRead: 0.01,
  },
};

/* What visitors are answered with. */
const microsPerToken = pricesFor['claude-opus-5-5'];

/* The service's own cap on a day's answers, UTC: $1.50. The Anthropic-side
   backstop is a prepaid balance with auto-reload off. */
const dailyCapMicros = 1_500_000;

/* A conservative three characters a token for English and markdown (the
   tokenizer averages closer to four), so a reservation errs high. */
const charsPerToken = 3;

/* What one answer actually cost. input_tokens excludes cached tokens, which
   are reported and priced separately. */
const costOf = (
  usage: Anthropic.Usage,
  prices: Prices = microsPerToken,
): number =>
  Math.ceil(
    usage.input_tokens * prices.input +
      usage.output_tokens * prices.output +
      (usage.cache_creation_input_tokens ?? 0) * prices.cacheWrite +
      (usage.cache_read_input_tokens ?? 0) * prices.cacheRead,
  );

/* The most an answer can cost before it is made: every character of the
   prompt counted as uncached input, and the whole max_tokens as output.
   Reserved against the daily cap before the call, so concurrent answers
   cannot overshoot it, and settled to costOf afterwards. */
const reservationFor = (promptChars: number, maxTokens: number): number =>
  Math.ceil(promptChars / charsPerToken) * microsPerToken.input +
  maxTokens * microsPerToken.output;

export {
  charsPerToken,
  costOf,
  dailyCapMicros,
  microsPerToken,
  pricesFor,
  reservationFor,
};
export type { Model, Prices };
