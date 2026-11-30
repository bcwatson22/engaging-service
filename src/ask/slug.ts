/* Heading anchors as GitHub renders them, so a citation lands on the right
   section of a README. Follows github-slugger, the reference implementation
   of GitHub's rule: lowercase, drop anything that is not a letter, mark,
   number, connector (underscore), hyphen or space, then turn each space into
   a hyphen. Spaces are replaced one for one, so "oxlint & oxfmt" becomes
   "oxlint--oxfmt", not "oxlint-oxfmt".

   Written here rather than taken as a dependency: it is a few lines, and the
   tests pin it against every real heading in the three READMEs. */

const removed = /[^\p{L}\p{M}\p{N}\p{Pc} -]/gu;

/* GitHub slugs the rendered heading, so markdown syntax goes first: the text
   of inline code and links stays, the punctuation that made them does not.
   Underscores are left alone, because GFM does not treat an intraword
   underscore as emphasis and keeps it in the slug. */
const plainHeading = (heading: string): string =>
  heading
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/(\*\*|\*|~~)(.+?)\1/g, '$2')
    .trim();

const slugOf = (heading: string): string =>
  plainHeading(heading).toLowerCase().replace(removed, '').replace(/ /g, '-');

/* A document's second "Stack" heading is "stack-1", its third "stack-2". */
const createSlugger = (): ((heading: string) => string) => {
  const seen = new Map<string, number>();

  return (heading: string): string => {
    const base = slugOf(heading);
    const count = seen.get(base) ?? 0;

    seen.set(base, count + 1);

    return count === 0 ? base : `${base}-${count}`;
  };
};

export { createSlugger, plainHeading, slugOf };
