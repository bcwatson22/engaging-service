/* Splits text that is too long for one chunk, at the most natural boundary
   available: between blocks first (paragraphs, list runs, whole code fences),
   then between lines, then between words. Each part after the first opens
   with the tail of the one before, so a sentence that leans on the previous
   paragraph still has some of it.

   Sizes are in characters, not tokens: the pipeline has no tokenizer, and
   at about four characters a token the error is small next to the margins. */

const fencePattern = /^\s*(```|~~~)/;

const separator = '\n\n';

const headingPattern = /^#{1,6}\s/;

/* Blocks are separated by blank lines, except inside a code fence, where a
   blank line is part of the code. A block that is only a heading is joined to
   the block after it, so a split never leaves "## Why" at the end of one part
   and its answer at the start of the next. */
const blocksOf = (text: string): string[] => {
  const blocks: string[] = [];
  let lines: string[] = [];
  let fenced = false;

  const close = (): void => {
    if (lines.length === 0) return;

    const block = lines.join('\n');
    const previous = blocks.at(-1);

    if (
      previous !== undefined &&
      headingPattern.test(previous) &&
      !previous.includes('\n')
    )
      blocks[blocks.length - 1] = `${previous}${separator}${block}`;
    else blocks.push(block);

    lines = [];
  };

  for (const line of text.split('\n')) {
    if (fencePattern.test(line)) fenced = !fenced;

    if (!fenced && line.trim() === '') {
      close();
      continue;
    }

    lines.push(line);
  }

  close();

  return blocks;
};

/* Packs pieces greedily into runs no longer than max, joined by separator.
   A piece longer than max on its own becomes its own run, to be broken
   further by the caller. */
const pack = (pieces: string[], max: number, separator: string): string[] => {
  const runs: string[] = [];
  let run = '';

  for (const piece of pieces) {
    const joined = run ? `${run}${separator}${piece}` : piece;

    if (joined.length <= max) {
      run = joined;
      continue;
    }

    if (run) runs.push(run);
    run = piece;
  }

  return [...runs, run].filter(Boolean);
};

const byWords = (text: string, max: number): string[] =>
  pack(text.split(/ +/), max, ' ').flatMap((run) =>
    run.length <= max
      ? [run]
      : Array.from({ length: Math.ceil(run.length / max) }, (_, index) =>
          run.slice(index * max, (index + 1) * max),
        ),
  );

const byLines = (text: string, max: number): string[] =>
  pack(text.split('\n'), max, '\n').flatMap((run) =>
    run.length <= max ? [run] : byWords(run, max),
  );

/* The last `overlap` characters, started at a word boundary so the next part
   does not open mid-word. */
const tailOf = (text: string, overlap: number): string => {
  /* slice(-0) is the whole string, so no overlap has to be said outright. */
  if (overlap <= 0) return '';
  if (text.length <= overlap) return text;

  const tail = text.slice(-overlap);
  const space = tail.search(/\s/);

  return space === -1 ? tail : tail.slice(space).trimStart();
};

const splitText = (text: string, max: number, overlap: number): string[] => {
  if (text.length <= max) return [text];

  /* Room is left for the overlap and the blank line after it, so a part plus
     the tail it opens with still fits inside max. */
  const room = max - overlap - separator.length;
  const parts = pack(blocksOf(text), room, separator).flatMap((run) =>
    run.length <= room ? [run] : byLines(run, room),
  );

  return parts.map((part, index) => {
    const tail = index === 0 ? '' : tailOf(parts[index - 1], overlap);

    return tail ? `${tail}${separator}${part}` : part;
  });
};

export { blocksOf, splitText, tailOf };
