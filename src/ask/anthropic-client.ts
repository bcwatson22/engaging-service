import Anthropic from '@anthropic-ai/sdk';

import type { StreamClient } from './answer.ts';

/* The injection token for the Claude client, in a file of its own so the
   service that injects it and the module that provides it do not import
   each other. */
const anthropicClient = 'ANTHROPIC_CLIENT';

/* 30 seconds and one retry, rather than the SDK's ten minutes and two: a
   visitor is watching, and an answer that has not started streaming by then
   is better replaced by the fallback links than waited for. A retry repeats
   the whole call, so the worst wait is about a minute. */
const timeoutMs = 30_000;
const maxRetries = 1;

const createAnthropicClient = (apiKey: string): StreamClient =>
  new Anthropic({ apiKey, timeout: timeoutMs, maxRetries });

export { anthropicClient, createAnthropicClient, maxRetries, timeoutMs };
