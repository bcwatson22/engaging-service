import type { Corpus } from './corpus.ts';
import type { Chunk, Scope } from './corpus.types.ts';

/* What the index keeps beside each vector. The text itself goes in as `data`,
   which Upstash embeds and hands back with a query, so it is not repeated
   here. The hash is what lets a run skip a chunk that has not changed. */
type Metadata = Omit<Chunk, 'id' | 'text'>;

type Indexed = { id: string | number; metadata?: Metadata };

/* The three calls a run makes, typed narrowly so the Upstash client fits it
   and a test can fake it. */
type IndexClient = {
  range: (args: {
    cursor: string | number;
    limit: number;
    prefix: string;
    includeMetadata: true;
  }) => Promise<{ nextCursor: string; vectors: Indexed[] }>;
  upsert: (
    vectors: { id: string; data: string; metadata: Metadata }[],
  ) => Promise<unknown>;
  delete: (ids: string[]) => Promise<{ deleted: number }>;
};

type SourceRun = {
  key: string;
  upserted: number;
  unchanged: number;
  deleted: number;
  /* Stale chunks left in place because deleting them would have more than
     halved the source. See planSource. */
  withheld: number;
};

/* What a run did, in counts and keys only. It is kept for the status page,
   and GET /status is public, so no error text goes in here; that goes to the
   log. */
type Run = {
  at: string;
  scope: Scope;
  sources: SourceRun[];
  failed: string[];
  flagged: string[];
  upserted: number;
  unchanged: number;
  deleted: number;
  withheld: number;
};

/* The ids a run touched, for a person checking a run by hand. Not stored:
   the first run alone would put 300 ids in Redis. */
type Changes = Record<string, { upserted: string[]; deleted: string[] }>;

/* Command costs, per run. Upstash Vector bills a range as one operation per
   request and an upsert or delete as one per vector:

     read      one range per source, 1,000 ids a page    7 ops (304 chunks)
     write     changed chunks only                       0-5 ops on a quiet day
     delete    chunks a source no longer produces         usually 0

   A daily run on an unchanged corpus is therefore 7 operations, and the first
   full fill about 311. The hashes live in the vector metadata rather than a
   Redis hash per source: the range that lists a source's ids returns them in
   the same request, so a second store would only add commands and a way for
   the two to disagree. */
const pageSize = 1_000;
const batchSize = 100;

/* A cap on range pages, as in github.ts, so a cursor that never ends cannot
   hold a run open. 50 pages of 1,000 is far beyond any source here. */
const maxPages = 50;

const metadataOf = ({ id: _id, text: _text, ...metadata }: Chunk): Metadata =>
  metadata;

const readIndexed = async (
  client: IndexClient,
  prefix: string,
): Promise<Map<string, string | undefined>> => {
  const hashes = new Map<string, string | undefined>();
  let cursor: string | number = 0;

  for (let page = 0; page < maxPages; page += 1) {
    const { nextCursor, vectors } = await client.range({
      cursor,
      limit: pageSize,
      prefix,
      includeMetadata: true,
    });

    for (const { id, metadata } of vectors)
      hashes.set(String(id), metadata?.hash);

    if (!nextCursor) break;

    cursor = nextCursor;
  }

  return hashes;
};

type Plan = {
  upsert: Chunk[];
  unchanged: number;
  remove: string[];
  withheld: number;
};

/* Upsert what is new or changed, delete what the source no longer produces.

   Deletion is held back when the source has shrunk to less than half of what
   is indexed. That is the shape of a read that half-worked (an error page
   that still parsed, a PR list cut short) rather than of real edits: a
   README restructured under new headings produces about as many chunks as
   before, just with new ids, and goes through. A manual run with force
   deletes anyway. Shrinkage rather than "deletes more than half" for that
   reason; the plan's first wording would have stalled every renamed
   README. */
const planSource = (
  chunks: Chunk[],
  indexed: Map<string, string | undefined>,
  force: boolean,
): Plan => {
  const wanted = new Set(chunks.map(({ id }) => id));
  const upsert = chunks.filter(({ id, hash }) => indexed.get(id) !== hash);
  const stale = [...indexed.keys()].filter((id) => !wanted.has(id));
  const withhold = !force && chunks.length < indexed.size / 2;

  return {
    upsert,
    unchanged: chunks.length - upsert.length,
    remove: withhold ? [] : stale,
    withheld: withhold ? stale.length : 0,
  };
};

const batchesOf = <T>(items: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  );

type Options = {
  scope?: Scope;
  force?: boolean;
  /* False to work out what a run would do without writing anything. */
  write?: boolean;
  now?: () => Date;
};

const total = (sources: SourceRun[], field: keyof Omit<SourceRun, 'key'>) =>
  sources.reduce((sum, source) => sum + source[field], 0);

/* Brings the index in step with a corpus, one source at a time.

   A source that could not be read is skipped entirely: its chunks stay as
   they were, because a failed read says nothing about what it would have
   produced. Only sources read successfully have anything deleted. */
const syncCorpus = async (
  client: IndexClient,
  corpus: Corpus,
  {
    scope = 'all',
    force = false,
    write = true,
    now = () => new Date(),
  }: Options = {},
): Promise<{ run: Run; changes: Changes }> => {
  const sources: SourceRun[] = [];
  const changes: Changes = {};

  for (const report of corpus.sources) {
    if (!report.ok) continue;

    const chunks = corpus.chunks.filter(({ id }) =>
      id.startsWith(report.prefix),
    );
    const plan = planSource(
      chunks,
      await readIndexed(client, report.prefix),
      force,
    );

    if (write) {
      for (const batch of batchesOf(plan.upsert, batchSize))
        await client.upsert(
          batch.map((chunk) => ({
            id: chunk.id,
            data: chunk.text,
            metadata: metadataOf(chunk),
          })),
        );

      if (plan.remove.length > 0) await client.delete(plan.remove);
    }

    sources.push({
      key: report.key,
      upserted: plan.upsert.length,
      unchanged: plan.unchanged,
      deleted: plan.remove.length,
      withheld: plan.withheld,
    });
    changes[report.key] = {
      upserted: plan.upsert.map(({ id }) => id),
      deleted: plan.remove,
    };
  }

  return {
    run: {
      at: now().toISOString(),
      scope,
      sources,
      failed: corpus.sources.filter(({ ok }) => !ok).map(({ key }) => key),
      flagged: corpus.flagged.map(({ key }) => key),
      upserted: total(sources, 'upserted'),
      unchanged: total(sources, 'unchanged'),
      deleted: total(sources, 'deleted'),
      withheld: total(sources, 'withheld'),
    },
    changes,
  };
};

export { batchSize, maxPages, pageSize, planSource, readIndexed, syncCorpus };
export type { Changes, IndexClient, Metadata, Run, SourceRun };
