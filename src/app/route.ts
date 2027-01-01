import { isAddress, type Address } from '@solana/kit';

import { PAPER_SLUGS, type PaperSlug } from './papers';

export const PAGE_NAMES = ['terminal', 'launch', 'positions', 'verify', 'stats', 'docs', 'privacy', 'faq', 'network', 'dev', 'trenches', 'trending', 'launches', 'papers'] as const;
export type PageName = (typeof PAGE_NAMES)[number];

export const DOCS_SECTIONS = [
  'start',
  'wallets',
  'mobile',
  'android',
  'launching',
  'trading',
  'graduation',
  'ownership',
  'fees',
  'positions',
  'terminal',
  'boosting',
  'verification',
  'rpc',
  'privacy',
  'zec',
  'risks',
  'troubleshooting',
  'faq',
  'architecture',
  'developers',
  'papers',
] as const;
export type DocsSection = (typeof DOCS_SECTIONS)[number];

export type Route =
  | Readonly<{ name: 'home' }>
  | Readonly<{ name: Exclude<PageName, 'docs'> }>
  | Readonly<{ name: 'docs'; section?: DocsSection }>
  | Readonly<{ name: 'paper'; slug: PaperSlug }>
  | Readonly<{ name: 'token'; mint: Address }>
  | Readonly<{ name: 'invalid-token'; raw: string }>;

const TOKEN_SUFFIX = /^(.*\/)token\/([^/]*)\/?$/;
const PAGE_SUFFIX = /^(.*\/)(terminal|launch|trenches|trending|positions|launches|verify|stats|docs|privacy|faq|network|dev|papers)\/?$/;
const PAPER_SUFFIX = /^(.*\/)papers\/([a-z0-9-]+)\/?$/;
const DOCS_SUFFIX = /^(.*\/)docs\/([a-z]+)\/?$/;
const ARWEAVE_ID_SEGMENT = /^(.*\/[A-Za-z0-9_-]{43})$/;

function fromTokenSegment(match: RegExpMatchArray): Route {
  let raw = match[2] ?? '';
  try {
    raw = decodeURIComponent(raw);
  } catch {
    return { name: 'invalid-token', raw };
  }
  return isAddress(raw) ? { name: 'token', mint: raw } : { name: 'invalid-token', raw: raw.slice(0, 64) };
}

function fromPath(path: string): Route {
  const token = path.match(TOKEN_SUFFIX);
  if (token) return fromTokenSegment(token);
  const docs = path.match(DOCS_SUFFIX);
  if (docs && (DOCS_SECTIONS as readonly string[]).includes(docs[2]!)) return { name: 'docs', section: docs[2] as DocsSection };
  const paper = path.match(PAPER_SUFFIX);
  if (paper && (PAPER_SLUGS as readonly string[]).includes(paper[2]!)) return { name: 'paper', slug: paper[2] as PaperSlug };
  const page = path.match(PAGE_SUFFIX);
  if (page) return { name: page[2] as Exclude<PageName, 'docs'> };
  return { name: 'home' };
}

function hashPath(hash: string): string {
  const q = hash.indexOf('?');
  return q < 0 ? hash : hash.slice(0, q);
}

export function parseRoute(pathname: string, hash: string): Route {
  if (hash.startsWith('#/')) return fromPath(`/${hashPath(hash).slice(2)}`);
  return fromPath(pathname);
}

export function routeQuery(hash: string): URLSearchParams {
  const q = hash.indexOf('?');
  return new URLSearchParams(q < 0 ? '' : hash.slice(q + 1));
}

export function replaceRouteQuery(params: URLSearchParams): void {
  const base = hashPath(location.hash || '#/');
  const text = params.toString();
  history.replaceState(history.state, '', `${location.pathname}${location.search}${base}${text ? `?${text}` : ''}`);
}

export function tidyAddress(pathname: string, search: string, hash: string): string | null {
  if (fromPath(pathname).name === 'home') return null;
  const root = appRootPath(pathname);
  if (hash.startsWith('#/')) return `${root}${search}${hash}`;
  return hash === '' || hash === '#' ? `${root}${search}#/${pathname.slice(root.length).replace(/\/$/, '')}` : null;
}

export function appRootPath(pathname: string): string {
  const token = pathname.match(TOKEN_SUFFIX);
  if (token) return token[1]!;
  const docs = pathname.match(DOCS_SUFFIX);
  if (docs) return docs[1]!;
  const paper = pathname.match(PAPER_SUFFIX);
  if (paper) return paper[1]!;
  const page = pathname.match(PAGE_SUFFIX);
  if (page) return page[1]!;
  const id = pathname.match(ARWEAVE_ID_SEGMENT);
  if (id) return `${id[1]!}/`;
  return pathname.endsWith('/') ? pathname : pathname.replace(/[^/]*$/, '');
}

export function tokenPath(root: string, mint: Address): string {
  return `${root.endsWith('/') ? root : `${root}/`}token/${mint}`;
}

export function tokenHref(mint: Address): string {
  return `#/token/${mint}`;
}
