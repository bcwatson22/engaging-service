import { createHash } from 'node:crypto';

import type { Item } from './corpus.types.ts';

/* A last look at every PR and document before it is indexed, for anything
   that should not be searchable even though it is technically public: a
   secret pasted into a PR body, someone's email address, or detail about a
   past employer beyond what the CV says. A flagged item is skipped, not
   indexed with the match removed, and reported for Billy to read. He clears
   it in sources.constants.ts once he has.

   It runs on every index run, not once, so a PR merged next month gets the
   same check without anyone remembering to look. The CV is not scanned: it
   is the public record these checks compare against. */

type Kind = 'secret' | 'email' | 'employer' | 'private-path';

type Flag = { kind: Kind; match: string };

const secretPatterns: readonly RegExp[] = [
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}/g,
  /\bre_[A-Za-z0-9_]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /* `openssl rand -hex 32` makes 64 characters. A commit SHA is 40, and PR
     bodies quote those constantly, so the bar sits above it. */
  /\b[a-f0-9]{48,}\b/gi,
  /* Long runs mixing upper case, lower case and digits, which is what most
     generated tokens look like and almost no prose does. */
  /\b(?=[A-Za-z0-9+/_-]*[a-z])(?=[A-Za-z0-9+/_-]*[A-Z])(?=[A-Za-z0-9+/_-]*\d)[A-Za-z0-9+/_-]{32,}/g,
];

const emailPattern = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/* Addresses that are public by design or are not anyone's inbox. */
const allowedEmails: readonly RegExp[] = [
  /^hello@engaging\.engineering$/i,
  /^noreply@anthropic\.com$/i,
  /^git@github\.com$/i,
  /@users\.noreply\.github\.com$/i,
];

/* Every employer on the CV, plus the shorthands Billy's last client used in
   its own code. A mention is not wrong in itself; it is worth a person
   checking that it says no more than the CV does. Case-sensitive, so the
   word "absurd" in a sentence is not mistaken for the agency. */
const employerPatterns: readonly RegExp[] = [
  /\bPets at Home\b/g,
  /\bPAH\b/g,
  /\bpet-?care\b/gi,
  /\bIAM Cloud\b/g,
  /\bPollen\b/g,
  /\bAbsurd\b/g,
  /\bPlusnet\b/g,
  /\bHavas Lynx\b/g,
];

const privatePathPatterns: readonly RegExp[] = [
  /\.claude\/plans\b/g,
  /~\/\.claude\b/g,
];

/* Enough of a secret to recognise it in the report, never the whole thing,
   so the report cannot itself become the leak. */
const redact = (secret: string): string => `${secret.slice(0, 6)}...`;

const matchesOf = (text: string, patterns: readonly RegExp[]): string[] =>
  patterns.flatMap((pattern) => text.match(pattern) ?? []);

const unique = (values: string[]): string[] => [...new Set(values)];

const scanText = (text: string): Flag[] => [
  ...unique(matchesOf(text, secretPatterns)).map((match): Flag => ({
    kind: 'secret',
    match: redact(match),
  })),
  ...unique(matchesOf(text, [emailPattern]))
    .filter((email) => !allowedEmails.some((allowed) => allowed.test(email)))
    .map((match): Flag => ({ kind: 'email', match })),
  ...unique(matchesOf(text, employerPatterns)).map((match): Flag => ({
    kind: 'employer',
    match,
  })),
  ...unique(matchesOf(text, privatePathPatterns)).map((match): Flag => ({
    kind: 'private-path',
    match,
  })),
];

/* The text the scan reads for an item, or nothing for the CV. */
const scannedText = (item: Item): string => {
  if (item.kind === 'pr') return `${item.title}\n${item.body}`;
  if (item.kind === 'doc') return item.markdown;

  return '';
};

const scanItem = (item: Item): Flag[] => scanText(scannedText(item));

/* What a clearance in sources.constants.ts is pinned to. Billy clears an item
   as he read it, so an edit afterwards (a PR description rewritten, a README
   section added) changes this and puts the item back through the scan,
   rather than a clearance by key alone exempting it for good. */
const fingerprintOf = (item: Item): string =>
  createHash('sha256').update(scannedText(item)).digest('hex');

export { fingerprintOf, scanItem, scanText };
export type { Flag, Kind };
