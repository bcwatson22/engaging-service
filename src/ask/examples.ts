/* The example questions the site offers as buttons, one or two per kind of
   question the box handles well. They are the most-asked questions by
   construction and identical every time, so their answers are cached (see
   answer-cache.store.ts) rather than paid for on every click.

   A contract with the site: its buttons must send exactly these strings, or
   their answers are generated afresh each time. See the contracts table in
   the system CLAUDE.md. */
const exampleQuestions = [
  { id: 'led-teams', question: 'Has Billy led teams? How big were they?' },
  { id: 'pets-at-home', question: 'What did Billy do at Pets at Home?' },
  { id: 'cv-pdf', question: 'How does the CV PDF get rendered?' },
  { id: 'go-worker', question: 'Why is there a separate Go worker?' },
  {
    id: 'ai-agents',
    question: 'How does Billy use AI agents without trusting them blindly?',
  },
] as const;

type Example = (typeof exampleQuestions)[number];

/* Case, spacing and a trailing question mark do not change the question. */
const normalise = (question: string): string =>
  question.trim().replace(/\s+/g, ' ').replace(/\?+$/, '').toLowerCase();

const exampleFor = (question: string): Example | undefined =>
  exampleQuestions.find(
    (example) => normalise(example.question) === normalise(question),
  );

export { exampleFor, exampleQuestions, normalise };
export type { Example };
