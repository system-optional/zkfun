export const CSS_CLAIM = `
.zk-claim-box{width:100%;box-sizing:border-box;min-width:0;margin-top:8px;padding:14px 16px}
.zk-claim-all>.zk-claim-box{flex:1 1 100%}
.zk-claim-box-title{font-size:15px;margin:0 0 8px}
.zk-claim-lines{list-style:none;margin:0 0 8px;padding:0;border-top:1px solid var(--line)}
.zk-claim-line{display:flex;justify-content:space-between;align-items:baseline;gap:4px 16px;padding:6px 0;border-bottom:1px solid var(--line);min-width:0}
.zk-claim-line-name{min-width:0;overflow-wrap:anywhere}
.zk-claim-line-amount{white-space:nowrap;text-align:right}
.zk-claim-more{margin:0 0 8px}
.zk-claim-more>summary{cursor:pointer;padding:4px 0;color:var(--muted)}
.zk-claim-lines-folded{max-height:14rem;overflow-y:auto;margin-top:4px}
.zk-claim-sum{display:grid;grid-template-columns:minmax(96px,150px) minmax(0,1fr);gap:6px 16px;margin:0 0 10px}
.zk-claim-sum>div{display:contents}
.zk-claim-sum dt{color:var(--muted)}
.zk-claim-sum dd{margin:0;min-width:0;overflow-wrap:anywhere}
.zk-claim-details{margin:0 0 10px}
.zk-claim-details>summary{cursor:pointer;color:var(--muted)}
.zk-claim-details-body{margin-top:8px;min-width:0;overflow-wrap:anywhere}
.zk-claim-details-body ul,.zk-claim-details-body ol{margin:4px 0 8px;padding-left:18px}
.zk-claim-steps-title{margin:8px 0 2px;color:var(--muted)}
.zk-claim-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;margin-top:4px}
.zk-claim-go{min-width:0;max-width:100%;white-space:normal;text-align:center}
.zk-claim-progress{margin:8px 0 0}
.zk-claim-result{margin:8px 0 0;overflow-wrap:anywhere}
.zk-claim-panel{width:100%;min-width:0}
.zk-claim-panel>p,.zk-claim-panel>button{margin-top:8px}
.zk-earn-table .zk-claim-review-row>td.zk-claim-review-cell{position:static;display:table-cell;padding:0 12px 12px;border-top:0;background:transparent;box-shadow:none;max-width:none;width:auto}
.zk-earn-table .zk-claim-review-row:hover>td{background:transparent}
.zk-earn-row>td{vertical-align:middle}
.zk-earn-row>td.zk-check-detail{display:table-cell;margin:0}
.zk-earn-table .zk-row-actions{flex-wrap:wrap}
.zk-earn-table .zk-row-actions>*{margin:0;flex:none}
.zk-earn-row .zk-claim-inline>div>p{margin:0}
@media (max-width:640px){
  .zk-earn-row>td.zk-check-detail{display:block}
  .zk-earn-table .zk-claim-review-row>td.zk-claim-review-cell{display:block;padding:0 0 10px}
  .zk-claim-box{padding:12px}
  .zk-claim-sum{grid-template-columns:minmax(0,1fr);gap:0}
  .zk-claim-sum dd{margin-bottom:8px}
  .zk-claim-line{flex-wrap:wrap}
  .zk-claim-actions{flex-direction:column;align-items:stretch}
  .zk-claim-actions>*{width:100%}
}
`;
