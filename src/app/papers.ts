export type PaperSlug = 'paper-1' | 'zkfun-experiment';

export const RESEARCH_REPO_URL = 'https://github.com/system-optional/research';

export type Paper = Readonly<{
  slug: PaperSlug;
  number: string;
  title: string;
  summary: string;
}>;

export const PAPERS: readonly Paper[] = Object.freeze([
  {
    slug: 'paper-1',
    number: 'Paper 1',
    title: 'Another day online',
    summary: 'The wider Web2 identity, tracking and data-harvesting problem that zkfun responds to.',
  },
  {
    slug: 'zkfun-experiment',
    number: 'Paper 2',
    title: 'The zkfun experiment',
    summary: 'The zkfun experiment in full: the usual stack, what was removed, what was chosen instead and why, what it cost, and what could not be removed.',
  },
]);

export const PAPERS_WHERE_NOTE =
  'The papers and their evidence are on GitHub first, a regular web2 site, so anyone can read them today. A permanent copy goes on Arweave after release, added with a normal zkfun site update, the same way every zkfun update works.';

export const PAPER_SLUGS: readonly PaperSlug[] = PAPERS.map((p) => p.slug);

export const paperBySlug = (slug: string): Paper | null => PAPERS.find((p) => p.slug === slug) ?? null;

export const paperHref = (slug: PaperSlug): string => `#/papers/${slug}`;

export const paperName = (p: Paper): string => `${p.number} — ${p.title}`;
