import { createHash } from 'node:crypto';

import type {
  Chunk,
  CvItem,
  DocItem,
  Item,
  PullItem,
  Role,
} from './corpus.types.ts';
import { cleanMarkdown, sectionsOf, withoutHtml } from './markdown.ts';
import { slugOf } from './slug.ts';
import { splitText } from './split.ts';

/* Bumped whenever chunking changes. It is part of every hash, so a new
   chunker re-upserts the whole index instead of leaving old and new chunks
   side by side. */
const chunkerVersion = 1;

/* How the corpus is cut. The defaults are what the live index holds; phase
   3's experiments vary them in namespaces of their own, and whatever wins
   becomes the default (with chunkerVersion bumped).

   maxChars       about 500 tokens. Phase 0 priced a question at up to ten
                  chunks of 600 tokens; this leaves room for the header line.
   overlapChars   how much of the previous part each later part repeats.
   stripHtml      drop HTML tags from README sections. The Stack sections are
                  mostly <table> and <img> markup around a sentence or two.
   cvBullets      the most bullets in one CV role chunk, or null for a role
                  per chunk. Seven unrelated bullets in one chunk dilute it:
                  "Piloted AI tools" was outranked by chunks merely about AI. */
type ChunkOptions = {
  maxChars: number;
  overlapChars: number;
  stripHtml: boolean;
  cvBullets: number | null;
};

const defaultChunkOptions: ChunkOptions = {
  maxChars: 2000,
  overlapChars: 200,
  stripHtml: false,
  cvBullets: null,
};

const { maxChars, overlapChars } = defaultChunkOptions;

const owner = 'Billy Watson';

type Part = { header: string; body: string };

type Draft = Pick<
  Chunk,
  'sourceKey' | 'source' | 'title' | 'url' | 'updatedAt'
> &
  Partial<Pick<Chunk, 'repo' | 'author'>> & { parts: Part[] };

const hashOf = (text: string): string =>
  createHash('sha256').update(`${chunkerVersion}\n${text}`).digest('hex');

/* Every chunk opens with a header saying what it is from, because the body
   alone often does not: a bullet about "15 engineers" is useless to a
   question about Pets at Home unless the chunk names the company. */
const chunksOf = (
  { parts, ...draft }: Draft,
  { maxChars: max, overlapChars: overlap }: ChunkOptions,
): Chunk[] =>
  parts
    .flatMap(({ header, body }) =>
      body
        ? splitText(body, max - header.length - 2, overlap).map(
            (part) => `${header}\n\n${part}`,
          )
        : [header],
    )
    .map((text, index) => ({
      id: `${draft.sourceKey}:${index}`,
      ...draft,
      text,
      hash: hashOf(text),
    }));

/* Attribution lines are boilerplate, and the CLAUDE.md rule is that they
   should not be there at all. */
const attributionPattern =
  /^.*(Generated with \[?Claude Code|Co-Authored-By:).*$/gim;

const pullBody = (body: string): string =>
  cleanMarkdown(body).replace(attributionPattern, '').trim();

const pullChunks = (pull: PullItem, options: ChunkOptions): Chunk[] => {
  const by =
    pull.author === 'agent'
      ? `opened by an agent (Claude) under ${owner}'s review`
      : `by ${owner}`;
  const header = `Pull request #${pull.number} in ${pull.repo}, ${by}, merged ${pull.mergedAt.slice(0, 10)}: ${pull.title}`;

  /* One chunk when it fits. When it does not, its sections are packed
     together up to the size limit rather than given a chunk each: a long PR
     tends to have several two-line sections, and a chunk per section made
     fragments too small to answer from. Headings stay in the text, attached
     to the paragraph they introduce (see blocksOf). */
  return chunksOf(
    {
      sourceKey: pull.key,
      source: 'pr',
      title: `PR #${pull.number}: ${pull.title}`,
      url: pull.url,
      repo: pull.repo,
      author: pull.author,
      updatedAt: pull.mergedAt,
      parts: [{ header, body: pullBody(pull.body) }],
    },
    options,
  );
};

const docChunks = (doc: DocItem, options: ChunkOptions): Chunk[] =>
  sectionsOf(doc.markdown).flatMap((section) => {
    const where = [`${doc.path} in ${doc.repo}`, ...section.path].join(' > ');
    const body = options.stripHtml ? withoutHtml(section.body) : section.body;

    return body
      ? chunksOf(
          {
            sourceKey: `${doc.key}#${section.slug || 'top'}`,
            source: 'doc',
            title: where,
            url: section.slug ? `${doc.url}#${section.slug}` : doc.url,
            repo: doc.repo,
            updatedAt: doc.fetchedAt,
            parts: [{ header: where, body }],
          },
          options,
        )
      : [];
  });

const roleKey = ({ company, title, start }: Role): string =>
  `cv:${slugOf(company)}/${slugOf(title)}-${start}`;

/* A role's bullets in groups of at most `size`, spread as evenly as the
   count allows (seven in threes is 3, 2, 2 rather than 3, 3, 1), so no chunk
   is a lone bullet. All of them in one group when size is null. */
const groupsOf = (bullets: string[], size: number | null): string[][] => {
  if (size === null || bullets.length <= size) return [bullets];

  const count = Math.ceil(bullets.length / size);
  const base = Math.floor(bullets.length / count);
  const extra = bullets.length % count;

  return Array.from({ length: count }, (_, index) => {
    const start = index * base + Math.min(index, extra);

    return bullets.slice(start, start + base + (index < extra ? 1 : 0));
  });
};

const cvChunks = (
  { cv, url, fetchedAt }: CvItem,
  options: ChunkOptions,
): Chunk[] => {
  const draft = (
    sourceKey: string,
    title: string,
    bodies: string[],
    anchor?: string,
  ): Chunk[] =>
    bodies.some(Boolean)
      ? chunksOf(
          {
            sourceKey,
            source: 'cv',
            title: `CV: ${title}`,
            url: anchor ? `${url}#${anchor}` : url,
            updatedAt: fetchedAt,
            parts: bodies.map((body) => ({
              header: `${owner}, CV: ${title}`,
              body,
            })),
          },
          options,
        )
      : [];

  return [
    ...draft('cv:profile', 'Profile', [
      [
        ...cv.summary,
        ...(cv.location ? [`Based in ${cv.location}.`] : []),
      ].join('\n\n'),
    ]),
    /* Every part of a split role repeats its dates and contract type, so
       each one says when and on what terms the bullets in it happened. */
    ...cv.roles.flatMap((role) =>
      draft(
        roleKey(role),
        `${role.title} at ${role.company}${role.location ? ` (${role.location})` : ''}`,
        groupsOf(role.bullets, options.cvBullets).map((bullets) =>
          [
            [role.dates, role.capacity].filter(Boolean).join(', '),
            bullets.map((bullet) => `- ${bullet}`).join('\n'),
          ]
            .filter(Boolean)
            .join('\n\n'),
        ),
        role.anchor,
      ),
    ),
    ...draft('cv:skills', 'Skills', [cv.skills.join('\n\n')]),
    ...draft('cv:qualifications', 'Qualifications', [
      cv.qualifications
        .map(({ institution, dates, detail }) =>
          [`${institution}, ${dates}`, detail].filter(Boolean).join(': '),
        )
        .join('\n'),
    ]),
    ...draft('cv:ai-experience', 'AI experience', [
      cv.aiExperience.join('\n\n'),
    ]),
  ];
};

const chunkItem = (
  item: Item,
  options: ChunkOptions = defaultChunkOptions,
): Chunk[] => {
  if (item.kind === 'pr') return pullChunks(item, options);
  if (item.kind === 'doc') return docChunks(item, options);

  return cvChunks(item, options);
};

export {
  chunkItem,
  chunkerVersion,
  defaultChunkOptions,
  groupsOf,
  hashOf,
  maxChars,
  overlapChars,
  roleKey,
};
export type { ChunkOptions };
