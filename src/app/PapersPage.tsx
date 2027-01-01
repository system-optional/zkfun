import { PAPERS, PAPERS_WHERE_NOTE, RESEARCH_REPO_URL, paperBySlug, paperHref, paperName, type PaperSlug } from './papers';

function ResearchLink({ testId }: { testId: string }) {
  return (
    <a href={RESEARCH_REPO_URL} target="_blank" rel="noopener noreferrer" data-testid={testId}>
      Read the paper and its evidence on GitHub
    </a>
  );
}

export function PapersList() {
  return (
    <ul className="zk-papers-list" data-testid="papers-list">
      {PAPERS.map((p) => (
        <li key={p.slug} data-testid={`papers-item-${p.slug}`}>
          <a href={paperHref(p.slug)}>
            <strong>{paperName(p)}</strong>
          </a>
          <span className="zk-small zk-muted" style={{ display: 'block' }}>
            {p.summary}
          </span>
          <span className="zk-small" style={{ display: 'block' }}>
            <ResearchLink testId={`papers-link-${p.slug}`} />
          </span>
        </li>
      ))}
    </ul>
  );
}

export function PapersPage() {
  return (
    <article className="zk-paper" data-testid="papers-page">
      <div className="zk-page-head">
        <div>
          <h1>Papers</h1>
          <p className="zk-muted">Why zkfun was built the way it is. Each paper has its own page here, and the papers and their evidence are on GitHub.</p>
          <p className="zk-small zk-muted" data-testid="papers-where-note">
            {PAPERS_WHERE_NOTE}
          </p>
        </div>
      </div>
      <PapersList />
    </article>
  );
}

export function PaperPage({ slug }: { slug: PaperSlug }) {
  const paper = paperBySlug(slug)!;
  return (
    <article className="zk-paper" data-testid="paper-page" data-slug={slug}>
      <p className="zk-small">
        <a href="#/papers">← Papers</a>
      </p>
      <header className="zk-paper-head">
        <p className="zk-small zk-muted" style={{ margin: 0 }}>
          {paper.number}
        </p>
        <h1 data-testid="paper-title">{paper.title}</h1>
        <p className="zk-paper-summary">{paper.summary}</p>
      </header>
      <p data-testid="paper-link">
        <ResearchLink testId="paper-repo-link" />
      </p>
    </article>
  );
}
