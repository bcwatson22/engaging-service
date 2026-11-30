import { createHash } from 'node:crypto';

import type {
  Chunk,
  CvItem,
  DocItem,
  Item,
  PullItem,
  Role,
} from './corpus.types.ts';
import { cleanMarkdown, sectionsOf } from './markdown.ts';
import { slugOf } from './slug.ts';
import { splitText } from './split.ts';

/* Bumped whenever chunking changes. It is part of every hash, so a new
   chunker re-upserts the whole index instead of leaving old and new chunks
   side by side. */
const chunkerVersion = 1;

/* About 500 tokens. Phase 0 priced a question at up to ten chunks of 600
   tokens; this leaves room for the header line every chunk opens with.
   Phase 3 tunes both numbers against the retrieval eval. */
const maxChars = 2000;
const overlapChars = 200;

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
const chunksOf = ({ parts, ...draft }: Draft): Chunk[] =>
  parts
    .flatMap(({ header, body }) =>
      body
        ? splitText(body, maxChars - header.length - 2, overlapChars).map(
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

const pullChunks = (pull: PullItem): Chunk[] => {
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
  return chunksOf({
    sourceKey: pull.key,
    source: 'pr',
    title: `PR #${pull.number}: ${pull.title}`,
    url: pull.url,
    repo: pull.repo,
    author: pull.author,
    updatedAt: pull.mergedAt,
    parts: [{ header, body: pullBody(pull.body) }],
  });
};

const docChunks = (doc: DocItem): Chunk[] =>
  sectionsOf(doc.markdown).flatMap((section) => {
    const where = [`${doc.path} in ${doc.repo}`, ...section.path].join(' > ');

    return chunksOf({
      sourceKey: `${doc.key}#${section.slug || 'top'}`,
      source: 'doc',
      title: where,
      url: section.slug ? `${doc.url}#${section.slug}` : doc.url,
      repo: doc.repo,
      updatedAt: doc.fetchedAt,
      parts: [{ header: where, body: section.body }],
    });
  });

const roleKey = ({ company, title, start }: Role): string =>
  `cv:${slugOf(company)}/${slugOf(title)}-${start}`;

const cvChunks = ({ cv, url, fetchedAt }: CvItem): Chunk[] => {
  const draft = (
    sourceKey: string,
    title: string,
    body: string,
    anchor?: string,
  ): Chunk[] =>
    body
      ? chunksOf({
          sourceKey,
          source: 'cv',
          title: `CV: ${title}`,
          url: anchor ? `${url}#${anchor}` : url,
          updatedAt: fetchedAt,
          parts: [{ header: `${owner}, CV: ${title}`, body }],
        })
      : [];

  return [
    ...draft(
      'cv:profile',
      'Profile',
      [
        ...cv.summary,
        ...(cv.location ? [`Based in ${cv.location}.`] : []),
      ].join('\n\n'),
    ),
    ...cv.roles.flatMap((role) =>
      draft(
        roleKey(role),
        `${role.title} at ${role.company}${role.location ? ` (${role.location})` : ''}`,
        [
          [role.dates, role.capacity].filter(Boolean).join(', '),
          role.bullets.map((bullet) => `- ${bullet}`).join('\n'),
        ]
          .filter(Boolean)
          .join('\n\n'),
        role.anchor,
      ),
    ),
    ...draft('cv:skills', 'Skills', cv.skills.join('\n\n')),
    ...draft(
      'cv:qualifications',
      'Qualifications',
      cv.qualifications
        .map(({ institution, dates, detail }) =>
          [`${institution}, ${dates}`, detail].filter(Boolean).join(': '),
        )
        .join('\n'),
    ),
  ];
};

const chunkItem = (item: Item): Chunk[] => {
  if (item.kind === 'pr') return pullChunks(item);
  if (item.kind === 'doc') return docChunks(item);

  return cvChunks(item);
};

export { chunkItem, chunkerVersion, hashOf, maxChars, overlapChars, roleKey };
