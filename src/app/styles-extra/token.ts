export const CSS_TOKEN = `
.zk-arweave-id{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;overflow-wrap:anywhere}
.zk-arweave-id code{overflow-wrap:anywhere}
.zk-arweave-id .zk-btn-sm{padding:2px 8px;font-size:12px}
@media (max-width:720px){
.zk-token-hero{grid-template-columns:auto minmax(0,1fr);gap:8px 12px;padding:2px 0 12px}
.zk-token-hero .zk-img{width:56px;height:56px;outline-offset:2px}
.zk-token-hero h1{font-size:22px;line-height:1.15;margin:0;overflow-wrap:anywhere}
.zk-token-name-row{gap:4px 10px;margin:0 0 4px;flex-wrap:nowrap;justify-content:space-between}
.zk-token-name-row .zk-boost-shortcut,.zk-token-name-row button.zk-boost-shortcut{padding:3px 11px;font-size:12.5px;font-weight:600;letter-spacing:.02em;border-width:1px;box-shadow:none;flex:none}
.zk-token-hero .zk-id-line{gap:3px 12px;font-size:12.5px}
.zk-token-hero .zk-id-line>.zk-copy,.zk-token-hero .zk-id-line>.zk-creator{flex:1 1 100%;display:flex;align-items:center;gap:6px;white-space:nowrap;min-width:0}
.zk-token-hero .zk-creator .zk-small{white-space:normal}
.zk-token-hero .zk-copy button{padding:1px 7px;font-size:11.5px}
.zk-token-hero .zk-hero-links{flex-wrap:wrap;gap:2px 12px;margin:6px 0 0;font-size:12.5px}
.zk-token-hero-price{gap:3px}
.zk-token-hero-price strong{font-size:22px;line-height:1.2}
.zk-token-hero-price .zk-unit{font-size:.55em}
[data-testid=trade-panel]{padding:12px}
[data-testid=trade-panel] h2{margin:0 0 4px;font-size:18px}
[data-testid=trade-panel] p{margin:6px 0;line-height:1.35}
[data-testid=trade-panel] details{margin:4px 0}
[data-testid=trade-panel] summary{padding:2px 0}
[data-testid=trade-panel] .zk-trade-dir{margin:8px 0 0;gap:6px}
[data-testid=trade-panel] .zk-trade-dir .zk-side{padding:7px 8px;font-size:14px}
[data-testid=trade-panel] .zk-trade-assets{padding:5px 10px;margin:6px 0;gap:4px 8px;font-size:13px}
[data-testid=trade-panel] .zk-field{margin-bottom:6px;gap:3px}
[data-testid=trade-panel] .zk-field .zk-row{flex-wrap:nowrap;gap:6px}
[data-testid=trade-panel] .zk-field input{flex:1 1 auto;min-width:0;padding:7px 10px}
[data-testid=trade-panel] .zk-field .zk-row button{flex:none;padding:6px 10px}
[data-testid=trade-panel] .zk-intervals{gap:4px;margin:0 0 4px}
[data-testid=trade-panel] [aria-label="Slippage protection"]{display:flex;flex-wrap:wrap;align-items:center;gap:4px 6px;margin-top:4px!important}
[data-testid=trade-panel] [aria-label="Slippage protection"] .zk-btn-sm{padding:3px 9px}
[data-testid=trade-panel] [aria-label="Slippage protection"]>.zk-row{flex:1 1 100%;margin-top:0!important;gap:6px;flex-wrap:wrap}
[data-testid=trade-panel] [aria-label="Slippage protection"] input{width:64px;flex:none;padding:4px 8px}
[data-testid=trade-panel] [data-testid=trade-owner],[data-testid=trade-panel] [data-testid=damm-owner]{font-size:11.5px;overflow-wrap:anywhere}
[data-testid=trade-panel] .zk-review{padding:10px}
[data-testid=trade-panel] .zk-btn-primary.zk-side-action{padding:9px 14px;width:100%}
}

[data-testid=trade-panel]{padding:12px 14px}
[data-testid=trade-panel] h2{margin:0 0 2px;font-size:18px}
[data-testid=trade-panel] p{margin:4px 0;line-height:1.35}
[data-testid=trade-panel] details{margin:2px 0}
[data-testid=trade-panel] summary{padding:1px 0;cursor:pointer}
[data-testid=trade-panel] .zk-trade-wallet>summary{font-family:var(--font-num);font-size:12px;color:var(--fg-2);overflow-wrap:anywhere}
[data-testid=trade-panel] .zk-trade-wallet-full{margin:2px 0;overflow-wrap:anywhere}
[data-testid=trade-panel] .zk-trade-wallet-full code{font-size:11.5px}
[data-testid=trade-panel] .zk-plain-list{margin:2px 0 4px}
[data-testid=trade-panel] .zk-trade-dir{display:grid;grid-template-columns:1fr 1fr;gap:0;margin:6px 0 8px;border:1px solid var(--line-2);border-radius:var(--radius);overflow:hidden}
[data-testid=trade-panel] .zk-trade-dir .zk-side{width:100%;border:0;border-radius:0;padding:8px 6px;font-size:14px}
[data-testid=trade-panel] .zk-trade-dir .zk-side+.zk-side{border-left:1px solid var(--line-2)}
[data-testid=trade-panel] .zk-trade-amount{margin:0 0 6px;gap:3px}
[data-testid=trade-panel] .zk-trade-label{display:flex;justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:wrap}
[data-testid=trade-panel] .zk-trade-amount .zk-row{flex-wrap:nowrap;gap:6px}
[data-testid=trade-panel] .zk-trade-amount input{flex:1 1 auto;min-width:0;padding:7px 10px}
[data-testid=trade-panel] .zk-trade-quick{display:flex;flex-wrap:nowrap;gap:4px;margin:0 0 6px}
[data-testid=trade-panel] .zk-trade-quick .zk-btn-sm{flex:1 1 0;min-width:0;padding:4px 2px;white-space:nowrap;font-size:12.5px}
[data-testid=trade-panel] .zk-trade-slippage>summary{color:var(--fg-2)}
[data-testid=trade-panel] .zk-trade-slippage-body{display:flex;flex-wrap:wrap;align-items:center;gap:4px 6px;padding:4px 0}
[data-testid=trade-panel] .zk-trade-slippage-body .zk-btn-sm{padding:3px 9px}
[data-testid=trade-panel] .zk-trade-slippage-body>.zk-row{flex:1 1 100%;gap:6px;flex-wrap:wrap}
[data-testid=trade-panel] .zk-trade-slippage-body input{width:64px;flex:none;padding:4px 8px}
[data-testid=trade-panel] .zk-trade-estimate{margin:6px 0;padding:6px 10px;border:1px solid var(--line);border-radius:var(--radius);background:var(--bg);font-size:13px}
[data-testid=trade-panel] .zk-trade-estimate .zk-kv{grid-template-columns:auto minmax(0,1fr);gap:1px 12px}
[data-testid=trade-panel] .zk-trade-estimate .zk-kv dd{margin:0;text-align:right}
[data-testid=trade-panel] .zk-trade-estimate .zk-alert{margin:4px 0}
[data-testid=trade-panel] .zk-trade-actions{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 0}
[data-testid=trade-panel] .zk-trade-actions .zk-side-action{flex:1 1 100%;width:100%;padding:9px 14px}
[data-testid=trade-panel] .zk-trade-review{margin-top:8px;padding:10px}
[data-testid=trade-panel] .zk-trade-review .zk-trade-actions .zk-side-action{flex:1 1 100%}
[data-testid=trade-panel] .zk-trade-form-actions{flex-wrap:nowrap}
[data-testid=trade-panel] .zk-trade-form-actions .zk-side-action{flex:1 1 auto;min-width:0}
[data-testid=trade-panel] .zk-trade-form-actions button:not(.zk-side-action){flex:none}
[data-testid=trade-panel] .zk-trade-review-kv{grid-template-columns:auto minmax(0,1fr);gap:4px 12px;margin-top:8px;font-size:13.5px}
[data-testid=trade-panel] .zk-trade-review-kv dd{text-align:right}
[data-testid=trade-panel] .zk-trade-review-kv details{text-align:left}
[data-testid=trade-panel] .zk-trade-review .zk-kv{grid-template-columns:auto minmax(0,1fr)}
[data-testid=trade-panel] .zk-trade-technical .zk-kv,[data-testid=trade-panel] [data-testid=trade-technical] .zk-kv{grid-template-columns:minmax(0,1fr);gap:0}
[data-testid=trade-panel] [data-testid=trade-technical] .zk-kv dd{text-align:left;margin-bottom:4px}
[data-testid=trade-panel] .zk-trade-result{margin:8px 0 0;padding:8px 10px;border:1px solid var(--line-2);border-left:3px solid var(--up);border-radius:var(--radius);overflow-wrap:anywhere}
[data-testid=trade-panel] .zk-trade-result[data-status=failed],[data-testid=trade-panel] .zk-trade-result[data-status=expired]{border-left-color:var(--down)}
[data-testid=trade-panel] [data-testid=trade-form][hidden]{display:none}
@media (max-width:420px){[data-testid=trade-panel] .zk-trade-quick .zk-btn-sm{font-size:12px}[data-testid=trade-panel] .zk-trade-review-kv{grid-template-columns:minmax(0,1fr)}[data-testid=trade-panel] .zk-trade-review-kv dd{text-align:left}}
`;
