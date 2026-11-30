import { FusionAlgorithm, QueryMode } from '@upstash/vector';

import type { Metadata } from './sync.ts';

/* The three ways the hybrid index can be searched, all against the same
   vectors (phase 0 confirmed queryMode and fusionAlgorithm are per query):

     dense  the text-embedding-3-small vectors alone
     rrf    dense and BM25 fused by rank, 1/(rank + 60) each (Upstash default)
     dbsf   dense and BM25 fused by score, each normalised by its spread

   Dense is the default. Once the search was wide enough (see candidates),
   it matched or beat both hybrid modes on the phase 3 eval, and BM25 here
   uses a fixed average document length of 32 tokens, about a tenth of a
   chunk. The hybrid modes stay for the eval to compare against. */
type Mode = 'dense' | 'rrf' | 'dbsf';

const modes: readonly Mode[] = ['dense', 'rrf', 'dbsf'];

type QueryOptions = {
  queryMode: QueryMode;
  fusionAlgorithm?: FusionAlgorithm;
};

const optionsFor: Record<Mode, QueryOptions> = {
  dense: { queryMode: QueryMode.DENSE },
  rrf: { queryMode: QueryMode.HYBRID, fusionAlgorithm: FusionAlgorithm.RRF },
  dbsf: { queryMode: QueryMode.HYBRID, fusionAlgorithm: FusionAlgorithm.DBSF },
};

type Match = {
  id: string | number;
  score: number;
  metadata?: Metadata;
  data?: string;
};

/* The one call retrieval makes, typed narrowly so the Upstash client and a
   namespace of it both fit, and a test can fake it. One query is one
   billable operation, however many results it returns. */
type QueryClient = {
  query: (
    args: {
      data: string;
      topK: number;
      includeMetadata: true;
      includeData: boolean;
    } & QueryOptions,
  ) => Promise<Match[]>;
};

type Hit = {
  id: string;
  sourceKey: string;
  score: number;
  title: string;
  url: string;
  text?: string;
};

type Options = { topK?: number; mode?: Mode; withText?: boolean };

/* How many results to ask Upstash for, whatever topK is wanted. Its dense
   search is approximate, and with a small topK it can miss the true best
   match outright: on 2026-11-30, "Where is Billy based?" did not return the
   CV profile at topK 5 or 10, yet ranked it first at 50 (20 in a smaller
   namespace). A wider search costs nothing more, since a query is billed
   once whatever it returns, so retrieval asks for this many and keeps the
   best topK.

   It surfaced as just-filled experiment namespaces scoring far better than
   the live index, most likely because vectors still being indexed are
   compared exhaustively. Score a namespace only once info() shows nothing
   pending. */
const candidates = 100;

/* A chunk id is its source key and a part number, so the key can be read
   back from the id when a vector has lost its metadata. */
const sourceKeyOf = (id: string): string => id.replace(/:\d+$/, '');

const toHit = ({ id, score, metadata, data }: Match): Hit => ({
  id: String(id),
  sourceKey: metadata?.sourceKey ?? sourceKeyOf(String(id)),
  score,
  title: metadata?.title ?? '',
  url: metadata?.url ?? '',
  ...(data === undefined ? {} : { text: data }),
});

/* The top chunks for a question, best first. The text comes back only when
   asked for: the eval scores ids, and phase 4's answer needs the text.

   Fifteen by default. On the phase 3 eval (2026-11-30), fifteen of today's
   2,000-character chunks found 83% of expected sources against 73% at ten,
   which beat cutting the chunks smaller. It costs about 1.6k more input
   tokens a question, which phase 4 budgets for. */
const defaultTopK = 15;

const retrieve = async (
  client: QueryClient,
  question: string,
  { topK = defaultTopK, mode = 'dense', withText = false }: Options = {},
): Promise<Hit[]> =>
  (
    await client.query({
      data: question,
      topK: Math.max(topK, candidates),
      includeMetadata: true,
      includeData: withText,
      ...optionsFor[mode],
    })
  )
    .slice(0, topK)
    .map(toHit);

export { candidates, defaultTopK, modes, optionsFor, retrieve, sourceKeyOf };
export type { Hit, Mode, QueryClient };
