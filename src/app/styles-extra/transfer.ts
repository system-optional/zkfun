export const CSS_TRANSFER = `
.zk-transfer{border:1px solid var(--line-2);border-radius:var(--radius);padding:12px 14px;margin:8px 0;background:var(--bg)}
.zk-transfer-input{width:100%;box-sizing:border-box;padding:8px 10px;font:13px var(--font-num);color:var(--fg);background:var(--bg);border:1px solid var(--line-2);border-radius:var(--radius)}
.zk-transfer-input:focus{outline:2px solid var(--accent,var(--fg-2));outline-offset:1px}
.zk-transfer .zk-review{margin-top:8px}
.zk-transfer .zk-alert{padding:8px 10px}
.zk-check .zk-row-send{display:inline-block;margin-top:8px;min-height:32px;padding:4px 14px}
.zk-check>.zk-transfer{display:block;padding:12px 14px;margin:0 0 14px;max-width:100%;overflow-wrap:anywhere}
.zk-check>.zk-split-note{margin:0 0 14px 34px;overflow-wrap:anywhere}
.zk-earn-row>details>summary{grid-template-columns:32px minmax(0,1fr) auto;align-items:center;gap:12px;padding:10px 0}
.zk-earn-row .zk-check-title .zk-symbol{margin-left:4px}
.zk-earn-row .zk-check-state{font-size:13px;color:var(--fg)}
.zk-earn-row .zk-check-body{padding:0 0 14px 44px}
.zk-earn-row .zk-row-actions{display:flex;flex-wrap:wrap;gap:8px;align-items:flex-start;padding:0 0 12px 44px}
.zk-earn-row .zk-row-actions .zk-row-send{margin-top:0}
.zk-earn-row .zk-claim-inline{min-width:0}
.zk-earn-row .zk-row-actions:has(.zk-review){flex-direction:column}
.zk-earn-row .zk-claim-inline>div>p:first-child{display:none}
.zk-earn-row .zk-claim-inline p{margin:4px 0}
.zk-earn-row>.zk-transfer{margin-left:44px}
.zk-earn-row>.zk-split-note{margin-left:44px}
.zk-launches-table .zk-launch-extra td{padding-top:0;padding-left:52px;border-top:0}
.zk-launches-table .zk-launch-group>tr:first-child td{border-bottom:0}
.zk-launches-table .zk-launch-foot{margin:0}
.zk-earn-table .zk-row-actions{padding:0;justify-content:flex-end}
.zk-earn-table .zk-earn-extra td:empty{display:none}
.zk-earn-table .zk-earn-extra .zk-check-body{padding:0 0 8px 0}
.zk-earn-table .zk-earn-extra>td>.zk-transfer{margin-left:0}
.zk-earn-table .zk-earn-extra>td>.zk-split-note{margin-left:0}
.zk-earn-table .zk-sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
@media (max-width:640px){
  .zk-launches-table,.zk-launches-table tbody,.zk-launches-table tr,.zk-launches-table td{display:block;width:auto}
  .zk-launches-table thead{display:none}
  .zk-launches-table .zk-launch-group{border-bottom:1px solid var(--line);padding:10px 0}
  .zk-launches-table td,.zk-launches-table .zk-launch-group>tr:first-child td{border:0;padding:2px 0;text-align:left}
  .zk-launches-table td:first-child,.zk-launches-table th:first-child{position:static;width:auto;min-width:0;max-width:none;box-shadow:none;overflow:visible;background:transparent}
  .zk-launches-table tbody tr:hover td:first-child{background:transparent}
  .zk-launches-table .zk-launch-group>tr:first-child{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px 12px}
  .zk-launches-table .zk-launch-group>tr:first-child>td:first-child{grid-column:1/-1}
  .zk-launches-table td[data-label]::before{content:attr(data-label);display:block;font-size:10.5px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
  .zk-launches-table .zk-launch-extra td{padding:6px 0 0 0}
  .zk-launches-table td[data-label=Price]{grid-column:span 2}
  .zk-earn-table .zk-earn-group>tr:first-child{grid-template-columns:minmax(0,1fr) auto}
  .zk-earn-table .zk-earn-group>tr:first-child>td:last-child{grid-column:1/-1}
  .zk-earn-table .zk-row-actions{justify-content:flex-start}
  .zk-earn-table .zk-n{text-align:right}
  .zk-earn-table .zk-n::before{text-align:right}
  .zk-positions-table,.zk-positions-table thead,.zk-positions-table tbody{display:block}
  .zk-positions-table thead tr{display:flex;flex-wrap:wrap;gap:4px 16px;padding:0 0 8px;border-bottom:1px solid var(--line)}
  .zk-positions-table thead th,.zk-positions-table thead th:first-child{display:block;position:static;width:auto;min-width:0;max-width:none;padding:0;border:0;box-shadow:none;background:transparent;text-align:left}
  .zk-positions-table thead th button{min-height:32px}
  .zk-positions-table tbody tr{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px 12px;padding:12px 0;border-bottom:1px solid var(--line)}
  .zk-positions-table tbody td,.zk-positions-table tbody td:first-child{display:block;position:static;width:auto;min-width:0;max-width:none;padding:0;border:0;box-shadow:none;background:transparent;text-align:left;overflow:visible}
  .zk-positions-table tbody td:first-child{grid-column:1/-1}
  .zk-positions-table tbody tr:hover td:first-child{background:transparent}
  .zk-positions-table td[data-label]::before{content:attr(data-label);display:block;font-size:10.5px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
}
@media (max-width:640px){.zk-transfer .zk-kv{grid-template-columns:minmax(0,1fr);gap:2px 0}.zk-transfer .zk-kv dd{margin-bottom:8px}}
`;
