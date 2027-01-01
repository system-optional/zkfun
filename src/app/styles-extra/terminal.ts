export const CSS_TERMINAL = `
.zk-launch-foot{display:flex;align-items:center;justify-content:space-between;gap:6px 12px;flex-wrap:wrap;margin:8px 0 0;padding-top:8px;border-top:1px solid var(--line)}
.zk-launch-foot-status{min-width:0}
.zk-launch-foot-actions{display:inline-flex;gap:14px;font-size:13px;white-space:nowrap;overflow-wrap:normal}
.zk-owner-short{display:none}
.zk-owner-addr{max-width:100%;flex-wrap:nowrap}
.zk-table-swipe{display:none;margin:0 0 6px}
@media (max-width:640px){
  .zk-tabs[aria-label="Token lists"]{flex-wrap:nowrap;gap:0 22px;overflow-x:auto;overflow-y:hidden;-webkit-overflow-scrolling:touch;scrollbar-width:none}
  .zk-tabs[aria-label="Token lists"]::-webkit-scrollbar{display:none}
  .zk-tabs[aria-label="Token lists"] button{flex:none;white-space:nowrap;margin-bottom:0}
}
@media (max-width:640px){
  .zk-owner-addr > code:not(.zk-owner-short){display:none}
  .zk-owner-short{display:inline}
  .zk-table-swipe{display:block}
  .zk-table-wrap{-webkit-overflow-scrolling:touch}
  .zk-market-table td,.zk-market-table th{padding:8px 8px;font-size:12.5px}
  .zk-market-table th:first-child,.zk-market-table td:first-child{position:sticky;left:0;z-index:2;background:var(--bg);width:150px;min-width:150px;max-width:150px;overflow:hidden;box-shadow:1px 0 0 var(--line)}
  .zk-market-table .zk-cell-token{min-width:0;gap:8px}
  .zk-market-table .zk-cell-token>.zk-img,.zk-market-table .zk-cell-token>img{flex:none}
  .zk-market-table .zk-cell-token>span{min-width:0;flex:1 1 auto;overflow:hidden}
  .zk-market-table .zk-cell-token .zk-symbol{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .zk-market-table tbody tr:hover td:first-child{background:var(--bg-2)}
  .zk-market-table .zk-cell-token .zk-img,.zk-market-table .zk-cell-token img{width:24px;height:24px}
  .zk-market-table [data-testid=terminal-row-ca]{display:none}
}

main{padding-top:34px;min-height:50vh}
.zk-token-card-body{display:contents}
.zk-token-card-has-extra{display:flex;flex-direction:column}
.zk-token-card-has-extra>.zk-token-card-body{display:grid;grid-template-columns:52px minmax(0,1fr);gap:2px 12px;align-content:start;flex:1 1 auto}
.zk-token-card-has-extra>.zk-token-card-extra{margin-top:auto;padding-top:4px}
`;
