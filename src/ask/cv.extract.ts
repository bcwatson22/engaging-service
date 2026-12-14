import { type DefaultTreeAdapterTypes, parse } from 'parse5';

import type { Cv, Qualification, Role } from './corpus.types.ts';

type Node = DefaultTreeAdapterTypes.Node;
type ParentNode = DefaultTreeAdapterTypes.ParentNode;
type Element = DefaultTreeAdapterTypes.Element;
type TextNode = DefaultTreeAdapterTypes.TextNode;

const noMainMessage = 'Could not find a <main> element on the CV page';
const noRolesMessage = 'Found no roles on the CV page';

/* Not text a reader sees. aria-hidden covers the decorative words the page
   pairs with its icons ("Bullet", "Divider"), which would otherwise land in
   every chunk. */
const skippedTags = new Set(['script', 'style', 'svg', 'template', 'noscript']);

/* React's streaming SSR sends a Suspense boundary's content after the shell,
   in <div hidden id="S:n">, and a $RC("B:n","S:n") script that moves it into
   the <template id="B:n"> placeholder in the browser. On the CV every
   company's header arrives that way, so without the move no role chunk would
   name its company. The pairs are read from the scripts rather than assumed
   from matching numbers, because that is what the browser does. */
const completionPattern = /\$RC\("([^"]+)","([^"]+)"\)/g;

const isElement = (node: Node): node is Element => 'tagName' in node;

const isText = (node: Node): node is TextNode => node.nodeName === '#text';

const attribute = (element: Element, name: string): string | undefined =>
  element.attrs.find((attr) => attr.name === name)?.value;

const hasClass = (element: Element, name: string): boolean =>
  (attribute(element, 'class') ?? '').split(/\s+/).includes(name);

const elementsIn = (node: ParentNode): Element[] =>
  node.childNodes
    .filter(isElement)
    .flatMap((child) => [child, ...elementsIn(child)]);

const first = (
  node: ParentNode,
  predicate: (element: Element) => boolean,
): Element | undefined => elementsIn(node).find(predicate);

const all = (
  node: ParentNode,
  predicate: (element: Element) => boolean,
): Element[] => elementsIn(node).filter(predicate);

const tagged =
  (tag: string, className?: string) =>
  (element: Element): boolean =>
    element.tagName === tag &&
    (className === undefined || hasClass(element, className));

const rawText = (node: ParentNode): string =>
  node.childNodes
    .filter(isText)
    .map((child) => child.value)
    .join('');

const visibleText = (node: Node): string => {
  if (isText(node)) return node.value;
  if (!isElement(node)) return '';
  if (skippedTags.has(node.tagName)) return '';
  if (attribute(node, 'aria-hidden') === 'true') return '';

  return node.childNodes.map(visibleText).join('');
};

const textOf = (node: Node | undefined): string =>
  node ? visibleText(node).replace(/\s+/g, ' ').trim() : '';

const splice = (document: ParentNode): void => {
  const elements = elementsIn(document);
  const byId = new Map(
    elements.flatMap((element) => {
      const id = attribute(element, 'id');

      return id ? [[id, element] as const] : [];
    }),
  );
  const scripts = elements
    .filter(tagged('script'))
    .map((script) => rawText(script))
    .join('\n');

  for (const [, placeholderId, segmentId] of scripts.matchAll(
    completionPattern,
  )) {
    const placeholder = byId.get(placeholderId);
    const segment = byId.get(segmentId);
    const parent = placeholder?.parentNode;

    if (!placeholder || !segment || !parent) continue;

    const moved = segment.childNodes;

    for (const child of moved) child.parentNode = parent;

    parent.childNodes.splice(
      parent.childNodes.indexOf(placeholder),
      1,
      ...moved,
    );
    segment.childNodes = [];
  }
};

/* The heading the roles sit under. The site renamed it from "Experience" to
   "Employment" when the "AI experience" section went in above it; both are
   read so this service can deploy before the site does, and a page from
   either side of the rename still yields its roles. */
const roleHeadings = new Set(['Employment', 'Experience']);

/* "Experience: Divider" with the aria-hidden word gone is "Experience:". */
const sectionName = (heading: Element): string =>
  textOf(heading).replace(/:$/, '').trim();

const dateOf = (element: Element): string => {
  const time = first(element, tagged('time'));
  const value = time ? attribute(time, 'datetime') : undefined;

  return value ? value.slice(0, 7) : '';
};

/* The paragraph that holds the dates is the one with <time> elements in it,
   which is steadier to find than its utility classes. */
const datesOf = (element: Element): string =>
  textOf(all(element, tagged('p')).find((p) => first(p, tagged('time'))));

const roleFrom =
  (company: string, location: string | undefined) =>
  (element: Element): Role => {
    const heading = first(element, tagged('h4'));
    const anchor =
      attribute(element, 'id') ?? (heading && attribute(heading, 'id'));

    return {
      company,
      ...(location ? { location } : {}),
      title: textOf(heading),
      start: dateOf(element),
      dates: datesOf(element),
      ...(first(element, tagged('p', 'capacity'))
        ? { capacity: textOf(first(element, tagged('p', 'capacity'))) }
        : {}),
      bullets: all(element, tagged('li')).map(textOf).filter(Boolean),
      ...(anchor ? { anchor } : {}),
    };
  };

const rolesIn = (section: Element): Role[] =>
  all(section, tagged('section', 'gig')).flatMap((gig) => {
    const header = first(gig, tagged('header', 'company'));
    const company = textOf(header && first(header, tagged('h3')));
    const location = textOf(header && first(header, tagged('p'))) || undefined;

    return all(gig, tagged('div', 'role')).map(roleFrom(company, location));
  });

const qualificationsIn = (section: Element): Qualification[] =>
  all(section, tagged('section', 'qualification')).map((qualification) => {
    const paragraphs = all(qualification, tagged('p'));

    return {
      institution: textOf(first(qualification, tagged('h3'))),
      dates: datesOf(qualification),
      detail: textOf(paragraphs.find((p) => !first(p, tagged('time')))),
    };
  });

const locationIn = (section: Element): string | undefined => {
  const parts = [
    first(section, tagged('span', 'p-locality')),
    first(section, tagged('span', 'p-region')),
  ]
    .map(textOf)
    .filter(Boolean);

  return parts.length > 0 ? parts.join(', ') : undefined;
};

/* Reads the live CV page into the parts worth answering from.

   Left out on purpose: the phone number and email (questions about contact go
   to /contact), the profile links, and the References section, which names
   third parties who gain nothing from being searchable. Billy agreed the
   last on 2026-11-27. */
const extractCv = (html: string): Cv => {
  const document = parse(html);

  splice(document);

  const main = first(document, tagged('main'));

  if (!main) throw new Error(noMainMessage);

  const header = first(main, tagged('header', 'header'));
  const cv: Cv = {
    summary: header ? all(header, tagged('p')).map(textOf).filter(Boolean) : [],
    aiExperience: [],
    roles: [],
    skills: [],
    qualifications: [],
  };

  let current = '';

  for (const element of elementsIn(main)) {
    if (tagged('h2', 'divider')(element)) current = sectionName(element);

    if (!tagged('article', 'section')(element)) continue;

    if (current === 'Digits') {
      const location = locationIn(element);

      if (location) cv.location = location;
    }

    if (current === 'AI experience')
      cv.aiExperience.push(
        ...all(element, tagged('p')).map(textOf).filter(Boolean),
      );

    if (roleHeadings.has(current)) cv.roles.push(...rolesIn(element));

    if (current === 'Skills')
      cv.skills.push(...all(element, tagged('p')).map(textOf).filter(Boolean));

    if (current === 'Qualifications')
      cv.qualifications.push(...qualificationsIn(element));
  }

  if (cv.roles.length === 0) throw new Error(noRolesMessage);

  return cv;
};

export { extractCv, noMainMessage, noRolesMessage };
