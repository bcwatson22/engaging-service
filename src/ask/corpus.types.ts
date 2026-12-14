/* Shared shapes for the ask corpus: what a source yields, and the chunks the
   index stores. Types only, so plain Node strips this file to nothing when
   scripts/ask-corpus.ts runs the pipeline. */

/* Who opened a pull request. Agent-authored PRs are indexed and attributed as
   such, so an answer can say an agent wrote it under Billy's review rather
   than passing it off as his own prose. */
type Author = 'billy' | 'agent';

type Role = {
  company: string;
  location?: string;
  title: string;
  /* yyyy-mm, from the first <time> element's dateTime. Part of the chunk's
     key, because a title alone repeats (two Front End Developer roles). */
  start: string;
  dates: string;
  capacity?: string;
  bullets: string[];
  /* The role's element id, once the site gives each role one, so a citation
     can land on the role rather than the top of /cv. */
  anchor?: string;
};

type Qualification = {
  institution: string;
  dates: string;
  detail: string;
};

type Cv = {
  summary: string[];
  location?: string;
  /* The CV's "AI experience" paragraphs, kept apart from the summary so a
     question about AI finds them as a chunk of their own. */
  aiExperience: string[];
  roles: Role[];
  skills: string[];
  qualifications: Qualification[];
};

type PullItem = {
  kind: 'pr';
  key: string;
  repo: string;
  number: number;
  title: string;
  body: string;
  author: Author;
  mergedAt: string;
  url: string;
};

type DocItem = {
  kind: 'doc';
  key: string;
  repo: string;
  path: string;
  markdown: string;
  url: string;
  fetchedAt: string;
};

type CvItem = {
  kind: 'cv';
  key: string;
  cv: Cv;
  url: string;
  fetchedAt: string;
};

type Item = PullItem | DocItem | CvItem;

/* How much a run reads: everything, or only the CV after a CMS publish. */
type Scope = 'all' | 'cv';

/* One fetch unit, and the id prefix every chunk it produces starts with.
   Phase 2 deletes stale chunks by that prefix, and only for a source that was
   read successfully: a failure is never mistaken for an empty source, or a
   GitHub outage would empty the index. */
type Source =
  | { key: string; prefix: string; ok: true; items: Item[] }
  | { key: string; prefix: string; ok: false; reason: string };

type Chunk = {
  id: string;
  sourceKey: string;
  source: Item['kind'];
  title: string;
  url: string;
  repo?: string;
  author?: Author;
  updatedAt: string;
  text: string;
  hash: string;
};

export type {
  Author,
  Chunk,
  Cv,
  CvItem,
  DocItem,
  Item,
  PullItem,
  Qualification,
  Role,
  Scope,
  Source,
};
