import { createSlugger, plainHeading } from './slug.ts';

type Section = {
  /* The headings above this one and its own, outermost first, so a chunk can
     say where it sits: "Stack > NestJS". Empty for text before any heading. */
  path: string[];
  /* GitHub's anchor for the heading, or empty for text before any heading. */
  slug: string;
  body: string;
};

const headingPattern = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const fencePattern = /^\s*(```|~~~)/;

/* Badges and screenshots carry no words worth searching, and HTML comments
   are notes to the next editor (PR templates are full of them). Line endings
   are normalised first: a PR body written in GitHub's web editor arrives with
   CRLF, and a stray \r would end up inside every chunk. */
const cleanMarkdown = (markdown: string): string =>
  markdown
    .replace(/\r\n?/g, '\n')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\[!\[[^\]]*\]\([^)]*\)\]\([^)]*\)/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '');

/* Splits a document at every ATX heading, at any level. A heading inside a
   fenced code block is code, not structure, so fences are tracked. Setext
   headings (underlined with === or ---) are not used in any of the sources,
   and --- is far more often a rule there. */
const sectionsOf = (markdown: string): Section[] => {
  const slugFor = createSlugger();
  const sections: Section[] = [];
  const stack: { level: number; text: string }[] = [];
  let current: Section = { path: [], slug: '', body: '' };
  let fenced = false;

  const close = (): void => {
    const body = current.body.trim();

    if (body) sections.push({ ...current, body });
  };

  for (const line of cleanMarkdown(markdown).split('\n')) {
    if (fencePattern.test(line)) fenced = !fenced;

    const heading = fenced ? null : headingPattern.exec(line);

    if (!heading) {
      current.body += `${line}\n`;
      continue;
    }

    close();

    const level = heading[1].length;
    const text = plainHeading(heading[2]);

    while (stack.length > 0 && stack[stack.length - 1].level >= level)
      stack.pop();

    stack.push({ level, text });

    current = {
      path: stack.map((entry) => entry.text),
      slug: slugFor(heading[2]),
      body: '',
    };
  }

  close();

  return sections;
};

/* For the stripHtml experiment (see ChunkOptions in chunk.ts). Tags go and
   the text inside them stays: an <img> or a <table> carries no words, a <td>
   or a <code> does. The gaps they leave are then closed up. */
const withoutHtml = (markdown: string): string =>
  markdown
    .replace(/<[^>]+>/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

export { cleanMarkdown, sectionsOf, withoutHtml };
export type { Section };
