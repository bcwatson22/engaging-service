import type { Author } from '../corpus.types.ts';

/* What the ask box may search, and nothing else. Every source here is already
   public, so the box cannot leak anything a visitor could not read for
   themselves.

   Never indexed, and why:
   - CLAUDE.md and AGENTS.md. Gitignored in all three repos, so not public.
     Phase 3 of the plan decides, on eval results, whether to publish them.
   - .claude/plans/ anywhere. Private working notes, also gitignored.
   - The system-level CLAUDE.md above these repos, and anything under
     ~/.claude/. Not in any repo; the global one describes a client codebase.
   - src/data/snapshot in engaging. A generated copy of the CMS content, which
     the live CV page already covers.
   - Issue comments, review comments and commit diffs. Noisy, and quoted out of
     context they can say the opposite of what was decided.
   - Anything about a past employer beyond what the public CV says. The scan
     in ../scan.ts flags mentions in PRs and docs for Billy to review. */

const owner = 'bcwatson22';

const repos = ['engaging', 'engaging-service', 'engaging-worker'] as const;

type Repo = (typeof repos)[number];

const documents = ['README.md'] as const;

const cvPath = '/cv';

/* PR authors whose work is indexed, mapped to how an answer attributes them.
   An allowlist rather than a blocklist, so a new bot appearing in the history
   is left out until someone decides it belongs. Dependabot is out by omission:
   its bodies are release notes for other people's packages. */
const authors: Readonly<Record<string, Author>> = {
  bcwatson22: 'billy',
  'claude[bot]': 'agent',
};

/* The monthly dependency routine's PRs are a version table and little else,
   and there is one per repo per month, so they would crowd out the PRs that
   carry reasoning. Major upgrades are kept: their bodies explain what broke
   and why. */
const excludedTitles: readonly RegExp[] = [/^chore: bump dependencies for /];

type Clearance = { fingerprint: string; reason: string };

/* Items the scan flagged that Billy has read and cleared, keyed by item key.
   Each is pinned to the fingerprint of the text he read (fingerprintOf in
   ../scan.ts), so an edit afterwards puts the item back through the scan. To
   clear a new one, run `pnpm ask:corpus`, which prints the fingerprint of
   everything it holds back. */
const cleared: Readonly<Record<string, Clearance>> = {
  'pr:engaging#122': {
    fingerprint:
      '20f2fa8de7b709bbde4999565c5d55db17bf24e29ec70e10d2ffddac36041a2d',
    reason:
      'Names Havas Lynx only inside an example role id, which the CV already shows. Cleared by Billy, 2026-11-30.',
  },
  'pr:engaging-service#52': {
    fingerprint:
      '54787c755fc800bff90cddc481dededbe51d6c324de80e7bc0fee168aca3ef92',
    reason:
      'Mentions .claude/plans/ only to describe the rule that drops plan lines; names no plan. Cleared by Billy, 2026-11-30.',
  },
};

export { authors, cleared, cvPath, documents, excludedTitles, owner, repos };
export type { Clearance };
export type { Repo };
