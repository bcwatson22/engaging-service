/* The example questions the site offers as buttons, one or two per kind of
   question the box handles well. They are the most-asked questions by
   construction and identical every time, so their answers are cached (see
   answer-cache.store.ts) rather than paid for on every click.

   A contract with the site: its buttons must send exactly these strings, or
   their answers are generated afresh each time. See the contracts table in
   the system CLAUDE.md. */
const exampleQuestions = [
  { id: 'team-sizes', question: 'How big are the teams Billy has led?' },
  { id: 'pets-at-home', question: 'What did Billy do at Pets at Home?' },
  {
    id: 'agent-guardrails',
    question: 'How does Billy put guardrails on AI coding agents?',
  },
  { id: 'tech-stack', question: "What's Billy's main tech stack?" },
  { id: 'cv-pdf', question: "How does this site's CV PDF get rendered?" },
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
