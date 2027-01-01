export const CSS_CREATOR = `
.zk-creator-form,.zk-creator-summary,.zk-creator-published,.zk-creator-error,.zk-creator-tech{min-width:0;max-width:100%}
.zk-creator-summary{margin:12px 0;padding:12px 14px;border:1px solid var(--line-3);border-radius:var(--radius);background:var(--bg-2)}
.zk-creator-summary p{margin:6px 0}
.zk-creator-summary-title{font-weight:600}
.zk-creator-changes{margin:6px 0;padding-left:18px}
.zk-creator-changes li{overflow-wrap:anywhere;white-space:pre-wrap}
.zk-creator-summary button{margin-top:6px}
.zk-creator-published{margin:12px 0;padding:12px 14px;border-left:2px solid var(--good,var(--line-3));border-radius:0 var(--radius) var(--radius) 0;background:var(--bg-2)}
.zk-creator-published h4{margin:0 0 6px}
.zk-creator-wrap,.zk-creator-published code,.zk-creator-tech code,.zk-creator-tech pre{overflow-wrap:anywhere;word-break:break-word}
.zk-creator-tech pre{white-space:pre-wrap;max-width:100%;overflow-x:auto}
.zk-creator-tech{margin-top:12px}
.zk-creator-actions{display:flex;flex-wrap:wrap;gap:8px 12px;margin-top:12px}
.zk-creator-actions .zk-btn{max-width:100%;white-space:normal}
.zk-creator-error p{margin:4px 0}
@media (max-width:720px){.zk-creator-actions .zk-btn{width:100%}.zk-creator-summary button{width:100%;white-space:normal}}
`;
