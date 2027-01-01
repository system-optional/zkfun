export const CSS_LAUNCH = `
.zk-launch-cost{margin:14px 0 12px;padding:12px 14px;border:1px solid var(--line-2);border-radius:var(--radius);background:var(--bg-2)}
.zk-launch-cost-line{display:flex;flex-wrap:wrap;gap:4px 10px;align-items:baseline;font-size:16px;color:var(--fg)}
.zk-launch-cost-line b{font-family:var(--font-num);font-weight:700}
.zk-launch-cost-note{margin:6px 0 0;font-size:12.5px;color:var(--dim)}
.zk-launch-status{margin:12px 0 0;min-height:26px;font-size:15px;color:var(--fg-2)}
.zk-launch-status[data-kind=problem][data-tone=bad]{color:var(--bad)}
.zk-launch-status[data-kind=problem][data-tone=notice]{color:var(--fg)}
.zk-launch-status[data-kind=live]{color:var(--ok)}
.zk-launch-wallet{display:inline-flex;align-items:center;gap:8px;padding:7px 12px;border-radius:var(--radius);background:var(--warnbg);border:1px solid var(--warn);color:var(--fg);font-weight:700}
.zk-launch-dot{width:9px;height:9px;border-radius:50%;background:var(--warn);animation:zk-launch-pulse 1.1s ease-in-out infinite}
@keyframes zk-launch-pulse{0%,100%{opacity:.35;transform:scale(.8)}50%{opacity:1;transform:scale(1.15)}}
@media (prefers-reduced-motion:reduce){.zk-launch-dot{animation:none}}
.zk-launch-progress{height:3px;margin-top:8px;background:var(--line);border-radius:2px;overflow:hidden}
.zk-launch-progress>span{display:block;height:100%;background:var(--mint);transition:width .4s ease}
.zk-drop{position:relative;display:inline-grid;place-items:center;flex:none;width:176px;height:96px;border:2px dashed var(--line-3);border-radius:var(--radius);color:var(--fg-2);font-size:12.5px;line-height:1.35;text-align:center;cursor:pointer;background:transparent;padding:8px 12px}
.zk-drop[data-over=true]{border-color:var(--mint);background:color-mix(in srgb,var(--mint) 12%,transparent);color:var(--fg)}
.zk-drop-area{display:flex;gap:14px;align-items:flex-start;flex-wrap:wrap;margin:0 0 14px;padding:0;border-radius:var(--radius)}
.zk-drop-area[data-over=true]{outline:2px dashed var(--mint);outline-offset:8px;background:color-mix(in srgb,var(--mint) 8%,transparent)}
.zk-drop-area>.zk-drop{max-width:100%}
@media (max-width:640px),(hover:none),(pointer:coarse){.zk-drop{display:grid;width:100%;height:auto;min-height:132px;padding:28px 20px;font-size:16px;line-height:1.4}.zk-drop-hint{flex:1 1 100%;max-width:none}}
.zk-drop-hint{font-size:12.5px;color:var(--dim);max-width:46ch}
.zk-image-facts{display:flex;flex-direction:column;gap:3px}
.zk-image-facts>span{display:block}
.zk-image-facts>button{align-self:flex-start;width:auto;margin-top:4px}
.zk-launch-wallet-row .zk-btn-primary:disabled{opacity:1;background:var(--bg-3);color:var(--fg-2);border-color:var(--line-3);box-shadow:none;cursor:progress}
.zk-launch-next{margin:4px 0 0;font-size:13px;color:var(--dim)}
.zk-launch-wallet-row{display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center}
.zk-live-dot{display:inline-block;width:9px;height:9px;margin-right:8px;border-radius:50%;background:var(--ok);animation:zk-live-pulse 1.1s ease-in-out infinite}
@keyframes zk-live-pulse{0%,100%{opacity:.35}50%{opacity:1}}
@media (prefers-reduced-motion:reduce){.zk-live-dot{animation:none}}
.zk-nowrap{white-space:nowrap}
@media (max-width:560px){.zk-metrics.zk-metrics-oracle{grid-template-columns:1fr!important}}
@media (max-width:480px){
.zk-cost>table,.zk-cost>table>tbody,.zk-cost>table>tbody>tr,.zk-cost>table>tbody>tr>td{display:block;width:auto}
.zk-cost>table>tbody>tr{padding:9px 0;border-bottom:1px solid var(--line)}
.zk-cost>table>tbody>tr:last-child{border-bottom:0}
.zk-cost>table>tbody>tr.zk-cost-sub-row{padding-top:0}
.zk-cost>table>tbody>tr.zk-cost-total{border-top:3px double var(--line-2);border-bottom:0}
.zk-cost>table>tbody>tr>td,.zk-cost>table>tbody>tr>td:first-child,.zk-cost>table>tbody>tr>td:last-child{width:auto;padding:0;border:0;text-align:left}
.zk-cost>table>tbody>tr>td:last-child{margin-top:4px;white-space:normal}
.zk-cost>table>tbody>tr.zk-cost-total>td{border-top:0}
.zk-cost>table>tbody>tr.zk-cost-total>td:last-child.zk-cost-total-value,.zk-cost>table>tbody>tr:not(.zk-cost-sub-row)>td:last-child{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px}
.zk-cost>table>tbody>tr>td:last-child .zk-estimate{order:2;margin:0}
.zk-cost>table>tbody>tr>td:last-child .zk-cost-pending{max-width:none;text-align:left}
.zk-cost-who{max-width:none}
}
`;
