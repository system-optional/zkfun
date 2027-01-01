export const CSS_INFO = `
[data-testid=privacy-page] .zk-lead,[data-testid=privacy-page] .zk-section>p,[data-testid=privacy-page] .zk-section>ul,[data-testid=verify-page] .zk-lead{max-width:none}
[data-testid=privacy-page] .zk-lead{font-size:18px}
[data-testid=faq-page] .zk-faq{max-width:none;margin-left:0;margin-right:0}
[data-testid=faq-page] .zk-faq .zk-collapse-body p{max-width:none}
[data-testid=privacy-page] .zk-privacy-grid{grid-template-columns:repeat(4,minmax(0,1fr))}
@media (max-width:1000px){[data-testid=privacy-page] .zk-privacy-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (max-width:560px){[data-testid=privacy-page] .zk-privacy-grid{grid-template-columns:minmax(0,1fr)}}
[data-testid=privacy-page] .zk-bullets{list-style:none;margin:8px 0 0;padding:0}
[data-testid=privacy-page] .zk-bullets li{position:relative;padding-left:16px;margin:0 0 4px}
[data-testid=privacy-page] .zk-bullets li::before{content:"";position:absolute;left:2px;top:.65em;width:4px;height:4px;border-radius:50%;background:currentColor}
[data-testid=privacy-page] .zk-privacy-grid .zk-feature{display:grid;grid-template-columns:auto minmax(0,1fr);column-gap:10px;align-content:start;align-items:start}
[data-testid=privacy-page] .zk-privacy-grid .zk-feature-icon{grid-column:1;grid-row:1;align-self:center;width:1.25em;height:1.25em;font-size:16px;line-height:1;font-weight:700;flex:none}
[data-testid=privacy-page] .zk-privacy-grid .zk-feature h3{grid-column:2;grid-row:1;align-self:center;margin:0;line-height:1.25}
[data-testid=privacy-page] .zk-privacy-grid .zk-feature p{grid-column:2;grid-row:2;margin-top:6px}
[data-testid=privacy-page] .zk-privacy-grid .zk-feature{padding-top:14px}
`;
