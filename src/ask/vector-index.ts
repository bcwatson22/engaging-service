import { Index } from '@upstash/vector';

import type { QueryClient } from './retrieve.ts';
import type { IndexClient, Metadata } from './sync.ts';

/* The injection token for the Upstash Vector client, in a file of its own so
   the service that injects it and the module that provides it do not import
   each other. */
const vectorIndex = 'VECTOR_INDEX';

/* Typed as the narrow IndexClient and QueryClient, so nothing in the service
   can reach for a command whose cost has not been worked out (see the sums
   in sync.ts and retrieve.ts). */
const createVectorIndex = (
  url: string,
  token: string,
): IndexClient & QueryClient => new Index<Metadata>({ url, token });

export { createVectorIndex, vectorIndex };
