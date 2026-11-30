import { chunkItem } from './chunk.ts';
import type { Chunk, Source } from './corpus.types.ts';
import { type Flag, scanItem } from './scan.ts';
import { cleared, documents, repos } from './sources/sources.constants.ts';
import {
  type Context,
  cvSource,
  docSource,
  pullsSource,
} from './sources/sources.ts';

type Flagged = { key: string; flags: Flag[] };

type Report = {
  key: string;
  prefix: string;
  ok: boolean;
  items: number;
  chunks: number;
  reason?: string;
};

type Corpus = {
  chunks: Chunk[];
  sources: Report[];
  flagged: Flagged[];
};

/* Sources are read one after another rather than all at once. There are
   seven, nothing is waiting on the result, and the machine this runs on is
   sized for one thing at a time. */
const readSources = async (context: Context): Promise<Source[]> => {
  const sources: Source[] = [await cvSource(context)];

  for (const repo of repos) {
    for (const path of documents)
      sources.push(await docSource(context, repo, path));

    sources.push(await pullsSource(context, repo));
  }

  return sources;
};

/* Everything from sources to chunks, with no writes anywhere: the index
   store in phase 2 decides what to upsert and delete from this result. */
const buildCorpus = async (context: Context): Promise<Corpus> => {
  const sources = await readSources(context);
  const flagged: Flagged[] = [];
  const chunks: Chunk[] = [];
  const reports: Report[] = sources.map((source) => {
    if (!source.ok)
      return {
        key: source.key,
        prefix: source.prefix,
        ok: false,
        items: 0,
        chunks: 0,
        reason: source.reason,
      };

    const before = chunks.length;

    for (const item of source.items) {
      const flags = item.key in cleared ? [] : scanItem(item);

      if (flags.length > 0) {
        flagged.push({ key: item.key, flags });
        continue;
      }

      chunks.push(...chunkItem(item));
    }

    return {
      key: source.key,
      prefix: source.prefix,
      ok: true,
      items: source.items.length,
      chunks: chunks.length - before,
    };
  });

  return { chunks, sources: reports, flagged };
};

export { buildCorpus };
export type { Corpus, Flagged, Report };
