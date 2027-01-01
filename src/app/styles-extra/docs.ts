export const CSS_DOCS = `
.zk-docs-pager{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px;margin-top:32px;padding-top:18px;border-top:1px solid var(--line)}
.zk-docs-pager a{display:flex;flex-direction:column;gap:2px;padding:12px 14px;border:1px solid var(--mint);border-radius:var(--radius);background:var(--mint-soft);text-decoration:none;color:var(--fg);min-height:44px;overflow-wrap:anywhere}
.zk-docs-pager a:hover{background:var(--mint-soft);box-shadow:inset 0 0 0 1px var(--mint)}
.zk-docs-pager-next{text-align:right;grid-column:2}
.zk-docs-pager-prev{grid-column:1}
.zk-docs-pager-dir{font-size:12px;font-weight:600;color:var(--mint)}
`;
