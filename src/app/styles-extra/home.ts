export const CSS_HOME = `
@media (max-width:700px){
.zk-lifecycle{text-align:center}
.zk-lifecycle li{padding:30px 0 22px 0}
.zk-lifecycle li::before,.zk-lifecycle li:first-child::before,.zk-lifecycle li:last-child::before{display:none}
.zk-lifecycle li::after{top:4px;left:calc(50% - 6px)}
.zk-lifecycle span{margin:4px auto 0}
}
.zk-footer-checks{margin:10px 0 0;text-align:center}
.zk-footer-checks .zk-status-line{border-top:0;padding-top:0;gap:4px 12px;font-size:11.5px}
.zk-footer-checks .zk-badge{font-size:11.5px;gap:5px}
.zk-checks-compact{display:none}
.zk-checks-full{display:contents}
@media (max-width:700px){
.zk-footer-checks .zk-status-line{flex-wrap:nowrap;justify-content:center;gap:4px;white-space:nowrap;font-size:12px}
.zk-checks-full{display:none}
.zk-checks-compact{display:inline;color:var(--mint)}
.zk-checks-compact[data-ok=false]{color:var(--warn);font-weight:600}
.zk-checks-details::before{content:"\\00b7";margin-right:4px;color:var(--muted)}
}
@media (max-width:340px){.zk-footer-checks .zk-status-line{flex-wrap:wrap;white-space:normal}}
@media (max-width:760px){
.zk-footer{margin-top:56px}
.zk-footer-cols{grid-template-columns:1fr 1fr;gap:22px 16px}
.zk-footer-cols>div:first-child{grid-column:1/-1;text-align:center;padding-bottom:6px;border-bottom:1px solid var(--line)}
.zk-footer-cols>div:first-child p{margin:8px auto 0!important}
.zk-footer-cols>nav:last-child{grid-column:1/-1}
.zk-footer-cols>nav:last-child ul{grid-template-columns:1fr 1fr;gap:7px 16px;justify-items:start;align-items:center}
.zk-footer-cols>nav ul{gap:7px 16px}
.zk-footer-cols .zk-btn-link{padding:0;margin:0;min-height:0;line-height:inherit;text-align:left}
.zk-footer-note{margin-top:20px;text-align:center}
}
`;
