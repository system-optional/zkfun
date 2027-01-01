import interLicense from '../assets/fonts/LICENSE-Inter.txt?url';
import monoLicense from '../assets/fonts/LICENSE-JetBrainsMono.txt?url';
import serifLicense from '../assets/fonts/LICENSE-Noto.txt?url';
import inter400 from '../assets/fonts/inter-latin-400-normal.woff2';
import inter500 from '../assets/fonts/inter-latin-500-normal.woff2';
import inter600 from '../assets/fonts/inter-latin-600-normal.woff2';
import mono400 from '../assets/fonts/jetbrains-mono-latin-400-normal.woff2';
import mono600 from '../assets/fonts/jetbrains-mono-latin-600-normal.woff2';
import serif400 from '../assets/fonts/noto-serif-display-latin-400.ttf';
import serifText700 from '../assets/fonts/noto-serif-latin-700.ttf';
import { CSS_CLAIM } from './styles-extra/claim';
import { CSS_CREATOR } from './styles-extra/creator';
import { CSS_DOCS } from './styles-extra/docs';
import { CSS_HOME } from './styles-extra/home';
import { CSS_INFO } from './styles-extra/info';
import { CSS_LAUNCH } from './styles-extra/launch';
import { CSS_TERMINAL } from './styles-extra/terminal';
import { CSS_TOKEN } from './styles-extra/token';
import { CSS_TRANSFER } from './styles-extra/transfer';

export type ThemeMode = 'dark' | 'light';

export type ThemeColors = Readonly<{
  bg: string;
  bg2: string;
  bg3: string;
  chart: string;
  fg: string;
  fg2: string;
  muted: string;
  dim: string;
  mint: string;
  up: string;
  down: string;
  warn: string;
  info: string;
}>;

export const THEMES: Readonly<Record<ThemeMode, ThemeColors>> = Object.freeze({
  dark: Object.freeze({
    bg: '#0b0e0d',
    bg2: '#0f1613',
    bg3: '#16211c',
    chart: '#060807',
    fg: '#e7ece8',
    fg2: '#c6d0c9',
    muted: '#9caba2',
    dim: '#82948a',
    mint: '#7fe0ae',
    up: '#5fd896',
    down: '#ff8c84',
    warn: '#f0c76e',
    info: '#a9c8d6',
  }),
  light: Object.freeze({
    bg: '#f5f2e7',
    bg2: '#ece8da',
    bg3: '#e2ddca',
    chart: '#fbf9f2',
    fg: '#0c1e15',
    fg2: '#21352a',
    muted: '#475a4e',
    dim: '#53645a',
    mint: '#0b6a3c',
    up: '#0c6e3c',
    down: '#ad2a1f',
    warn: '#7d5300',
    info: '#2b5a70',
  }),
});

export const THEME = THEMES.dark;

export const FONT_LICENSES: readonly Readonly<{ font: string; url: string }>[] = [
  { font: 'Noto Serif Display and Noto Serif', url: serifLicense },
  { font: 'Inter', url: interLicense },
  { font: 'JetBrains Mono', url: monoLicense },
];

const rosette = (stroke: string, opacity: number) =>
  `url("data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns='http://www.w3.org/2000/svg' width='600' height='600' viewBox='0 0 600 600' fill='none' stroke='${stroke}' stroke-opacity='${opacity}' stroke-width='0.8'>${Array.from(
      { length: 22 },
      (_, i) => `<ellipse cx='${(300 + Math.cos(i / 2.86) * 22).toFixed(2)}' cy='${(300 + Math.sin(i / 2.86) * 22).toFixed(2)}' rx='${110 + i * 6.8}' ry='${86 + i * 7.6}' transform='rotate(${i * 8.2} 300 300)'/>`,
    ).join('')}<circle cx='300' cy='300' r='292' stroke-opacity='${opacity * 0.8}'/><circle cx='300' cy='300' r='286' stroke-opacity='${opacity * 0.5}' stroke-dasharray='1 3'/></svg>`,
  )}")`;
const wave = (stroke: string, opacity: number) =>
  `url("data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns='http://www.w3.org/2000/svg' width='48' height='8' viewBox='0 0 48 8' fill='none' stroke='${stroke}' stroke-opacity='${opacity}' stroke-width='0.7'><path d='M0 4 C 6 0, 18 0, 24 4 S 42 8, 48 4'/><path d='M0 4 C 6 8, 18 8, 24 4 S 42 0, 48 4'/></svg>`,
  )}")`;

const tokens = (t: ThemeColors, mode: ThemeMode) => `color-scheme:${mode};
--bg:${t.bg};--bg-2:${t.bg2};--bg-3:${t.bg3};--chart-bg:${t.chart};
--fg:${t.fg};--fg-2:${t.fg2};--muted:${t.muted};--dim:${t.dim};
--mint:${t.mint};--up:${t.up};--down:${t.down};--warn:${t.warn};--info:${t.info};--ok:${t.up};--bad:${t.down};
${
  mode === 'dark'
    ? `--line:rgba(198,208,201,.12);--line-2:rgba(198,208,201,.22);--line-3:rgba(198,208,201,.4);
--mint-soft:rgba(127,224,174,.1);--okbg:rgba(95,216,150,.09);--badbg:rgba(255,140,132,.1);--warnbg:rgba(240,199,110,.09);--infobg:rgba(169,200,214,.09);
--buy-bg:rgba(95,216,150,.15);--sell-bg:rgba(255,140,132,.15);--on-buy:#04170c;--on-sell:#2b0906;
--silver:linear-gradient(180deg,#f3f6f4 0%,#d3dbd5 55%,#b9c4bc 100%);--silver-edge:#dfe6e1;--on-silver:#06200f;--boost-edge:${t.warn};
--track:rgba(198,208,201,.14);--fill:linear-gradient(90deg,#9db3a5,${t.mint});--glow:rgba(127,224,174,.06);
--rosette:${rosette('#c6d0c9', 0.075)};--wave:${wave('#c6d0c9', 0.32)};`
    : `--line:rgba(12,30,21,.13);--line-2:rgba(12,30,21,.24);--line-3:rgba(12,30,21,.42);
--mint-soft:rgba(11,106,60,.08);--okbg:rgba(12,110,60,.08);--badbg:rgba(173,42,31,.07);--warnbg:rgba(125,83,0,.08);--infobg:rgba(43,90,112,.07);
--buy-bg:rgba(12,110,60,.08);--sell-bg:rgba(173,42,31,.08);--on-buy:#f7f4ea;--on-sell:#fbf4ee;
--silver:linear-gradient(180deg,#245a3c 0%,#123d27 100%);--silver-edge:#0c2e1c;--on-silver:#f5f2e7;--boost-edge:${t.up};
--track:rgba(12,30,21,.12);--fill:linear-gradient(90deg,#4f7a62,${t.mint});--glow:rgba(11,106,60,.05);
--rosette:${rosette('#0c3a24', 0.09)};--wave:${wave('#0c3a24', 0.35)};`
}`;

const FONT_FACES = [
  ['zk-serif', serif400, 'truetype', 400],
  ['zk-serif-text', serifText700, 'truetype', 700],
  ['zk-sans', inter400, 'woff2', 400],
  ['zk-sans', inter500, 'woff2', 500],
  ['zk-sans', inter600, 'woff2', 600],
  ['zk-mono', mono400, 'woff2', 400],
  ['zk-mono', mono600, 'woff2', 600],
]
  .map(([family, url, format, weight]) => `@font-face{font-family:"${family}";src:url("${url}") format("${format}");font-weight:${weight};font-style:normal;font-display:swap}`)
  .join('\n');

export const APP_CSS = `
${FONT_FACES}
:root{${tokens(THEMES.dark, 'dark')}
--font-display:"zk-serif","Noto Serif Display",Georgia,serif;
--font-heading:"zk-serif-text","Noto Serif",Georgia,serif;
--font-text:"zk-sans",Inter,"Segoe UI",system-ui,sans-serif;
--font-num:"zk-mono","JetBrains Mono",ui-monospace,Menlo,Consolas,monospace;
--radius:3px;--gutter:clamp(16px,3vw,32px)}
:root[data-theme=light]{${tokens(THEMES.light, 'light')}}
@media (prefers-color-scheme:light){:root:not([data-theme]){${tokens(THEMES.light, 'light')}}}
*{box-sizing:border-box}
html{background:var(--bg)}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.6 var(--font-text);font-feature-settings:"cv11","ss01";-webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility}
.zk-app{max-width:1320px;margin:0 auto;padding:0 var(--gutter) 40px;overflow-wrap:anywhere}
.zk-row>*,.zk-grid>*,.zk-wallet>*,.zk-metrics>*,.zk-token-layout>*,.zk-feature-grid>*,.zk-launch-grid>*,.zk-split>*{min-width:0}
.zk-skip{position:absolute;left:-9999px;top:0}.zk-skip:focus{left:16px;top:8px;background:var(--bg-3);padding:8px 12px;z-index:10;border:1px solid var(--line-2)}

.zk-header{display:flex;align-items:center;gap:12px 28px;padding:18px 0 14px;position:relative;border-bottom:1px solid var(--line-2)}
.zk-header::after{content:"";position:absolute;left:0;right:0;bottom:-11px;height:8px;background:var(--wave) repeat-x left center/48px 8px;opacity:.55;pointer-events:none}
.zk-brand{display:inline-flex;align-items:center;gap:10px;color:var(--fg);text-decoration:none;font:400 26px/1 var(--font-display);letter-spacing:.015em}
.zk-mark{width:30px;height:30px;flex:none}
.zk-nav ul{display:flex;gap:2px 24px;list-style:none;margin:0;padding:0}
.zk-nav a{color:var(--fg-2);text-decoration:none;padding:6px 0 4px;display:inline-block;border-bottom:3px double transparent;font-size:14.5px;letter-spacing:.01em}
.zk-nav a:hover{color:var(--fg)}
.zk-nav a[aria-current=page]{color:var(--fg);border-bottom:3px double var(--mint)}
.zk-header-actions{margin-left:auto;display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center;justify-content:flex-end}
.zk-menu-btn{display:none}
.zk-nav-theme{display:none}
.zk-theme-switch{display:inline-flex;border:1px solid var(--line-2);border-radius:var(--radius);overflow:hidden}
.zk-theme-switch button{border:0;border-radius:0;padding:4px 8px;font-size:12px;color:var(--muted);background:none}
.zk-theme-switch button+button{border-left:1px solid var(--line-2)}
.zk-theme-switch button[aria-pressed=true]{color:var(--fg);background:var(--bg-3)}
.zk-drawer-backdrop{position:fixed;inset:0;z-index:60;background:rgba(0,0,0,.32)}
.zk-rpc-panel{position:fixed;top:0;right:0;bottom:0;z-index:61;width:min(480px,100vw);overflow:auto;scrollbar-gutter:stable;padding:22px 22px 28px;border-left:1px solid var(--line-2);box-shadow:inset 3px 0 0 var(--bg),inset 4px 0 0 var(--line),-12px 0 40px rgba(0,0,0,.25);background:var(--bg)}
.zk-rpc-panel:focus{outline:none}
.zk-rpc-panel input{max-width:100%}
.zk-drawer-close{position:absolute;top:24px;right:22px;margin:0;z-index:1}
.zk-rpc-panel h2{display:flex;align-items:center;min-height:34px;padding-right:88px;font:600 15px var(--font-text);margin:0 0 6px;color:var(--fg)}
.zk-wallet{display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center;position:relative}
.zk-wallet-list{display:flex;flex-direction:column;gap:6px}
.zk-wallet-chooser{position:absolute;top:calc(100% + 6px);right:0;z-index:30;display:flex;flex-direction:column;gap:10px;width:min(340px,calc(100vw - 32px));max-height:calc(100vh - 96px);overflow-y:auto;scrollbar-gutter:stable;padding:12px;border:1px solid var(--line-2);border-radius:var(--radius);background:var(--bg);box-shadow:0 8px 24px rgba(0,0,0,.25);white-space:normal;overflow-wrap:anywhere}
.zk-wallet-chooser p{margin:0}
.zk-wallet-chooser-title{font-weight:600}
.zk-wallet-row{display:flex;align-items:center;gap:12px;width:100%;min-height:48px;padding:8px 12px;text-align:left;border:1px solid var(--line-2);background:var(--bg-2);color:var(--fg);font-size:15px;font-weight:600}
.zk-wallet-row:hover:not(:disabled),.zk-wallet-row:focus-visible{border-color:var(--mint);background:var(--bg-3)}
.zk-wallet-row[aria-disabled=true]{opacity:.7;cursor:progress}
.zk-wallet-row[data-last-used=true]{border-color:var(--line-3)}
.zk-wallet-row-text{flex:1 1 auto;min-width:0}
.zk-wallet-row-text .zk-small{font-weight:400;line-height:1.35}
.zk-wallet-row-tag{flex:none;font-weight:400;white-space:nowrap}
.zk-wallet-icon{flex:none;width:28px;height:28px;border-radius:6px;object-fit:contain}
.zk-wallet-icon-empty{color:var(--muted);background:var(--bg-3);padding:3px;box-sizing:border-box}
.zk-wallet-status{display:flex;align-items:flex-start;gap:10px;padding:10px 12px;border:1px solid var(--line-3);border-radius:var(--radius);background:var(--bg-3);font-size:14px}
.zk-wallet-status strong{display:block;font-weight:600}
.zk-wallet-spinner{flex:none;width:14px;height:14px;margin-top:3px;border:2px solid var(--line-3);border-top-color:var(--mint);border-radius:50%;animation:zk-wallet-spin .9s linear infinite}
@keyframes zk-wallet-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.zk-wallet-spinner{animation:none}}
.zk-wallet-failed{padding:10px 12px;border:1px solid var(--down);border-radius:var(--radius);background:var(--bg-2)}
.zk-wallet-failed p+p{margin-top:4px}
@media (max-width:560px){.zk-wallet{position:static}.zk-wallet-chooser{left:0;right:0;width:auto;top:calc(100% + 8px)}}
.zk-nav a,.zk-header:not([data-compact=true]) .zk-header-actions>*{white-space:nowrap}
.zk-header-measure{width:max-content;max-width:none}
.zk-header-measure .zk-header-actions,.zk-header-measure .zk-wallet{flex-wrap:nowrap}
.zk-nav-group-label,.zk-nav-extra,.zk-menu-backdrop{display:none}
.zk-header:not([data-compact=true]) .zk-brand{order:0}
.zk-header:not([data-compact=true]) .zk-nav{order:1}
.zk-header:not([data-compact=true]) .zk-header-actions{order:2}
.zk-nav-group-label{margin:0}
.zk-menu-icon{flex:none;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round}
.zk-nav-rpc-state{font:13px var(--font-num);color:var(--muted)}
.zk-header[data-compact=true]{flex-wrap:wrap;gap:8px 10px}
.zk-header[data-compact=true] .zk-brand{flex:none;order:0}
.zk-header[data-compact=true][data-brand=mark] .zk-mark{width:30px!important}
.zk-header[data-compact=true] .zk-header-actions{order:1;margin-left:auto;flex-wrap:nowrap;gap:0 10px}
.zk-header[data-compact=true] .zk-header-actions>.zk-theme-switch,.zk-header[data-compact=true] .zk-header-actions>.zk-rpc-indicator{display:none}
.zk-header[data-compact=true] .zk-wallet{flex-wrap:nowrap}
.zk-header[data-compact=true] .zk-menu-btn{display:inline-flex;order:2}
.zk-header[data-compact=true] .zk-menu-btn,.zk-header[data-compact=true] .zk-wallet .zk-btn-primary,.zk-header[data-compact=true] .zk-wallet .zk-btn-sm{align-items:center;justify-content:center;gap:8px;min-height:44px;padding:0 14px;font-size:14.5px;font-weight:600;line-height:1.2;white-space:nowrap}
.zk-header[data-compact=true] .zk-nav{order:3;display:none;position:absolute;top:calc(100% + 8px);left:0;right:0;z-index:5;max-height:calc(100dvh - 120px);overflow-y:auto;padding:4px 0 10px;border:1px solid var(--line-2);border-radius:var(--radius);background:var(--bg);box-shadow:0 14px 34px rgba(0,0,0,.3)}
.zk-header[data-compact=true] .zk-nav:focus{outline:none}
.zk-header[data-compact=true] .zk-nav[data-open=true]{display:block}
.zk-header[data-compact=true] .zk-nav-group-label{display:block;padding:12px 16px 4px;font:600 11px/1.5 var(--font-text);letter-spacing:.12em;text-transform:uppercase;color:var(--muted)}
.zk-header[data-compact=true] .zk-nav-extra{display:block}
.zk-header[data-compact=true] .zk-nav ul{flex-direction:column;gap:0}
.zk-header[data-compact=true] .zk-nav li{border:0}
.zk-header[data-compact=true] .zk-nav a,.zk-header[data-compact=true] .zk-nav button.zk-nav-rpc{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;min-height:44px;padding:0 16px 0 13px;border:0;border-left:3px solid transparent;border-radius:0;background:none;color:var(--fg);font-size:16px;line-height:1.3;text-align:left;text-decoration:none;letter-spacing:0}
.zk-header[data-compact=true] .zk-nav a:hover,.zk-header[data-compact=true] .zk-nav button.zk-nav-rpc:hover:not(:disabled){background:var(--bg-3);color:var(--fg)}
.zk-header[data-compact=true] .zk-nav a[aria-current=page]{color:var(--mint);border-bottom:0;border-left-color:var(--mint);background:color-mix(in srgb,var(--mint) 9%,transparent);font-weight:600}
.zk-header[data-compact=true] .zk-nav .zk-nav-theme{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:48px;margin-top:8px;padding:10px 16px 0;border-top:1px solid var(--line)}
.zk-header[data-compact=true] .zk-nav .zk-theme-switch button{padding:8px 14px;font-size:13px}
.zk-header[data-compact=true][data-menu=open]{z-index:50;background:var(--bg);box-shadow:0 0 0 var(--gutter) var(--bg)}
.zk-header[data-compact=true]~.zk-menu-backdrop{display:block;position:fixed;inset:0;z-index:40;background:rgba(0,0,0,.42)}
main{padding-top:34px;min-height:50vh}main:focus{outline:none}

h1,h2,.zk-display{font-family:var(--font-display);font-weight:400;letter-spacing:.005em;color:var(--fg)}
h3,h4{font-family:var(--font-text);font-weight:600;color:var(--fg);letter-spacing:0}
h1{font-size:clamp(32px,4vw,46px);line-height:1.1;margin:4px 0 10px;overflow-wrap:anywhere}
h2{font-family:var(--font-heading);font-weight:700;font-size:23px;line-height:1.25;margin:0 0 12px;letter-spacing:0}
h3{font-size:16px;margin:0 0 8px}
h4{margin:14px 0 8px;font-size:14.5px}
p{margin:0 0 12px}
a{color:var(--fg);text-decoration-color:var(--line-3);text-underline-offset:3px}a:hover{text-decoration-color:var(--mint)}
:focus-visible{outline:2px solid var(--mint);outline-offset:2px}
.zk-num,.zk-stats dd,.zk-metric-value,td.zk-n,th.zk-n{font-family:var(--font-num);font-variant-numeric:tabular-nums;letter-spacing:-.01em}
code,pre{font-family:var(--font-num);font-size:12.5px;overflow-wrap:anywhere;word-break:break-word;color:var(--fg-2)}
pre{white-space:pre-wrap;background:var(--bg-2);border:1px solid var(--line);border-radius:var(--radius);padding:12px;overflow:auto;max-height:420px}
ul,ol{padding-left:22px}
.zk-muted{color:var(--muted)}.zk-dim{color:var(--dim)}.zk-small{font-size:13px}
.zk-lead{font-size:17px;color:var(--fg-2);max-width:720px}
.zk-kicker,.zk-label{font:600 11.5px/1.4 var(--font-text);letter-spacing:.16em;text-transform:uppercase;color:var(--muted);margin:0 0 12px}
.zk-row{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center}
.zk-between{justify-content:space-between}
.zk-center{text-align:center}
.zk-frame{border:1px solid var(--line-2);box-shadow:inset 0 0 0 3px var(--bg),inset 0 0 0 4px var(--line);border-radius:var(--radius)}

button{font:inherit;font-size:14px;padding:7px 14px;border:1px solid var(--line-2);border-radius:var(--radius);background:transparent;color:var(--fg);cursor:pointer;max-width:100%}
button:hover:not(:disabled){border-color:var(--line-3);background:var(--bg-3)}
button:disabled{opacity:.45;cursor:not-allowed}
button[aria-pressed=true]{border-color:var(--fg-2);background:var(--bg-3);color:var(--fg)}
input,textarea,select{font:inherit;padding:9px 11px;border:1px solid var(--line-2);border-radius:var(--radius);background:var(--bg-2);color:var(--fg);max-width:100%}
input::placeholder,textarea::placeholder{color:var(--dim)}
input:focus,textarea:focus,select:focus{border-color:var(--mint);outline:none}
select{padding-right:28px}
label{overflow-wrap:anywhere}
.zk-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;padding:11px 22px;border-radius:var(--radius);border:1px solid var(--line-3);background:transparent;color:var(--fg);text-decoration:none;font-weight:600;cursor:pointer;font-size:15px;letter-spacing:.01em}
.zk-btn:hover:not(:disabled){background:var(--bg-3)}
.zk-btn-primary:disabled,button.zk-btn-primary:disabled{opacity:.55}
button[aria-busy=true],button[aria-busy=true]:disabled,.zk-btn-primary[aria-busy=true]:disabled{opacity:1;cursor:progress;background:var(--bg-3);color:var(--fg);border-color:var(--line-3);box-shadow:none;filter:none}
button[aria-busy=true]::before{content:"";width:.85em;height:.85em;flex:none;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;margin-right:8px;animation:zk-spin .9s linear infinite}
@keyframes zk-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){button[aria-busy=true]::before{animation:none}}
.zk-btn-primary,button.zk-btn-primary{background:var(--silver);border-color:var(--silver-edge);color:var(--on-silver);box-shadow:inset 0 0 0 1px rgba(255,255,255,.18)}
.zk-btn-primary:hover:not(:disabled){filter:brightness(1.05);background:var(--silver)}
.zk-btn-sm{padding:4px 10px;font-size:13px;font-weight:600}
.zk-btn-link{border:0;padding:0;background:none;color:var(--fg-2);text-decoration:underline;text-decoration-color:var(--line-3);text-underline-offset:3px;font-size:inherit;font-weight:inherit}
.zk-btn-link:hover:not(:disabled){background:none;color:var(--fg)}
.zk-actions{display:flex;flex-wrap:wrap;gap:12px;margin:28px 0}
.zk-seg{display:inline-flex;border:1px solid var(--line-2);border-radius:var(--radius);overflow:hidden}
.zk-seg button{border:0;border-radius:0;padding:6px 12px;font-size:13px;color:var(--fg-2)}
.zk-seg button+button{border-left:1px solid var(--line-2)}
.zk-seg button[aria-pressed=true]{background:var(--fg-2);color:var(--bg)}
.zk-tabs{display:flex;flex-wrap:wrap;gap:4px 24px;margin:0;border-bottom:1px solid var(--line)}
.zk-tabs button{border:0;border-radius:0;padding:10px 0 9px;background:none;color:var(--muted);font-size:15px;border-bottom:2px solid transparent;margin-bottom:-1px}
.zk-tabs button:hover:not(:disabled){background:none;color:var(--fg)}
.zk-tabs button[aria-pressed=true],.zk-tabs button[aria-selected=true]{color:var(--fg);border-bottom-color:var(--mint);background:none}
.zk-tab-count{font:12px var(--font-num);color:var(--dim);margin-left:6px}
.zk-copy{display:inline-flex;align-items:center;gap:6px}
.zk-copy button{padding:2px 8px;font-size:12px;white-space:nowrap;overflow-wrap:normal;flex:none}

.zk-section{margin-top:64px}
.zk-section-head{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:8px 16px;margin-bottom:18px}
.zk-section-head h2{margin:0}
.zk-section-head-center{justify-content:center;text-align:center;flex-direction:column;align-items:center;gap:4px}
.zk-page-head{display:flex;flex-wrap:wrap;align-items:flex-end;justify-content:space-between;gap:12px 24px;margin-bottom:24px;padding-bottom:16px;border-bottom:3px double var(--line-2)}
.zk-page-head h1{margin:0 0 4px}.zk-page-head p{margin:0}
.zk-rule{border:0;border-top:1px solid var(--line);margin:32px 0}
.zk-rule-double{border:0;border-top:3px double var(--line-2);margin:32px 0}
.zk-card{background:var(--bg-2);border:1px solid var(--line);border-radius:var(--radius);padding:18px 20px}
.zk-card+.zk-card{margin-top:14px}
.zk-card-accent{border-color:var(--line-2)}
.zk-panel{border-top:1px solid var(--line-2);padding-top:16px}
.zk-panel>h2,.zk-panel>h3{margin-top:0}
.zk-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,232px),1fr));gap:14px}
.zk-token-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px}
@media (max-width:1180px){.zk-token-grid{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media (max-width:860px){.zk-token-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (max-width:560px){.zk-token-grid{grid-template-columns:minmax(0,1fr)}}
.zk-feature-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,230px),1fr));gap:22px 28px}
.zk-feature{border-top:1px solid var(--line-2);padding-top:14px}
.zk-feature h3{font-size:16px;margin:8px 0 6px}.zk-feature p{margin:0;color:var(--muted);font-size:14px}
.zk-feature-icon{width:26px;height:26px;display:grid;place-items:center;font:600 13px var(--font-num);color:var(--mint);border:1px solid var(--line-2);border-radius:50%}
.zk-feature-warn .zk-feature-icon{color:var(--warn)}.zk-feature-info .zk-feature-icon{color:var(--info)}
.zk-alert{border-left:2px solid var(--warn);background:var(--warnbg);padding:10px 14px;border-radius:0 var(--radius) var(--radius) 0}
.zk-alert-bad{border-left-color:var(--bad);background:var(--badbg)}
.zk-wallet-continue{position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:60;width:min(420px,calc(100vw - 32px));padding:14px 16px;border:1px solid var(--line-3);border-radius:var(--radius);background:var(--bg-2);box-shadow:0 8px 30px rgba(0,0,0,.35)}
.zk-wallet-continue p{margin:0 0 10px}
.zk-alert-ok{border-left:2px solid var(--ok);background:var(--okbg);padding:10px 14px;border-radius:0 var(--radius) var(--radius) 0}
.zk-note{border-left:2px solid var(--line-3);padding:4px 12px;color:var(--muted);margin-top:16px}

.zk-metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:0;border-top:1px solid var(--line);border-bottom:1px solid var(--line)}
.zk-metric{padding:12px 16px 12px 0;border-right:1px solid var(--line);margin-right:16px}
.zk-metric:last-child{border-right:0;margin-right:0}
.zk-metric-label{font:600 11px/1.5 var(--font-text);letter-spacing:.12em;text-transform:uppercase;color:var(--muted)}
.zk-metric-value{font-size:19px;font-weight:600;line-height:1.35;color:var(--fg)}
.zk-metric-hint{font-size:12px;color:var(--dim);margin-top:2px}
.zk-metric-good .zk-metric-value{color:var(--mint)}.zk-metric-accent .zk-metric-value{color:var(--fg)}
@media (max-width:560px){.zk-metric{border-right:0;margin-right:0;border-bottom:1px solid var(--line)}.zk-metric:last-child{border-bottom:0}}
.zk-kv{display:grid;grid-template-columns:minmax(130px,220px) minmax(0,1fr);gap:8px 16px;margin:0}.zk-kv dt{color:var(--muted)}.zk-kv dd{margin:0;overflow-wrap:anywhere;min-width:0}
.zk-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin:0}
.zk-stats dt{font-size:11.5px;color:var(--dim)}
.zk-stats dd{margin:0;font-size:13px;color:var(--fg-2)}
.zk-table-wrap{overflow-x:auto;max-width:100%}table{border-collapse:collapse;width:100%}
th,td{text-align:left;padding:9px 10px;border-bottom:1px solid var(--line);vertical-align:middle}
th{color:var(--muted);font-weight:500;text-align:left}
thead th{font:600 11px/1.4 var(--font-text);letter-spacing:.12em;text-transform:uppercase;white-space:nowrap;border-bottom:3px double var(--line-2)}
tbody th[scope=row]{width:44%;font-size:13.5px;color:var(--fg-2);font-weight:600}
td.zk-n,th.zk-n{text-align:right}

.zk-badge{display:inline-flex;align-items:center;gap:6px;font-size:12px;font-weight:600;letter-spacing:.04em;vertical-align:middle;white-space:nowrap;color:var(--fg-2)}
.zk-badge::before{content:"";width:7px;height:7px;border-radius:50%;background:currentColor;flex:none}
.zk-badge-official{color:var(--mint)}.zk-badge-non-official,.zk-badge-invalid{color:var(--bad)}
.zk-badge-unverified,.zk-badge-unavailable{color:var(--warn)}.zk-badge-info{color:var(--info)}
.zk-badge-checking,.zk-badge-neutral{color:var(--muted)}
.zk-pill{display:inline-block;font-size:12px;padding:1px 0;color:var(--muted);white-space:nowrap}
.zk-pill-live{color:var(--mint)}
.zk-pill-pending{color:var(--warn)}
.zk-symbol{color:var(--muted);font-weight:500;font-family:var(--font-num);font-size:.8em;letter-spacing:.02em}
.zk-unit{font-size:.72em;color:var(--muted);font-weight:500;font-family:var(--font-text)}
.zk-img{border-radius:2px;object-fit:cover;background:var(--bg-3);flex:none;display:block}
.zk-img-empty{display:inline-flex;align-items:center;justify-content:center;overflow:hidden;background:radial-gradient(circle at 30% 30%,var(--bg-3),var(--bg-2));color:var(--fg-2);font-family:var(--font-num);font-weight:600;letter-spacing:.02em;line-height:1;user-select:none}
.zk-progress{height:4px;background:var(--track);border-radius:1px;overflow:hidden}
.zk-progress>span{display:block;height:100%;background:var(--fill)}
.zk-progress[data-near=true]>span{background:linear-gradient(90deg,var(--mint),var(--mint))}
.zk-fresh{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;font-size:13px;color:var(--muted)}
.zk-dot{width:7px;height:7px;border-radius:50%;background:var(--mint);display:inline-block}.zk-dot-busy{background:var(--dim)}.zk-dot-bad{background:var(--warn)}
.zk-fresh-error{color:var(--warn)}
.zk-buy,.zk-up{color:var(--up)}.zk-sell,.zk-down{color:var(--down)}.zk-buy,.zk-sell{font-weight:600}

details>summary{cursor:pointer}
details.zk-collapse{border-top:1px solid var(--line);margin-top:0}
details.zk-collapse:last-of-type{border-bottom:1px solid var(--line)}
details.zk-collapse>summary{list-style:none;cursor:pointer;padding:14px 0;font-weight:600;display:flex;justify-content:space-between;gap:12px;color:var(--fg-2)}
details.zk-collapse>summary:hover{color:var(--fg)}
details.zk-collapse>summary::-webkit-details-marker{display:none}
details.zk-collapse>summary::after{content:"+";color:var(--muted);font-weight:400;font-family:var(--font-num)}
details.zk-collapse[open]>summary::after{content:"\\2212"}
.zk-collapse-body{padding:0 0 18px}
.zk-fold{padding:0;background:none;border:0;border-top:1px solid var(--line);border-radius:0}
.zk-fold+.zk-fold,.zk-card+.zk-fold{margin-top:0}
.zk-fold>summary{list-style:none;cursor:pointer;display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 16px;padding:14px 26px 14px 0;position:relative}
.zk-fold>summary::-webkit-details-marker{display:none}
.zk-fold>summary h2{margin:0;font-size:18px}
.zk-fold>summary::after{content:"+";position:absolute;right:0;top:14px;color:var(--muted);font:18px/1 var(--font-num)}
.zk-fold[open]>summary::after{content:"\\2212"}
.zk-fold-body{padding:0 0 18px}
.zk-subsection{border-top:1px solid var(--line);padding:16px 0 8px}
.zk-subsection>.zk-subsection-head{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 16px;margin-bottom:12px}
.zk-subsection>.zk-subsection-head h3{margin:0;font-size:15px}
.zk-group{border-top:3px double var(--line-2);margin-top:30px}
.zk-group+.zk-group{margin-top:0}
.zk-group>summary{list-style:none;cursor:pointer;display:flex;align-items:baseline;justify-content:space-between;gap:12px;padding:16px 0}
.zk-group>summary::-webkit-details-marker{display:none}
.zk-group>summary h2{margin:0;font-size:22px}
.zk-group>summary .zk-group-hint{color:var(--muted);font-size:13px;flex:1}
.zk-group>summary::after{content:"+";color:var(--muted);font:20px/1 var(--font-num)}
.zk-group[open]>summary::after{content:"\\2212"}
.zk-group-body{padding-bottom:12px}
.zk-group-body>.zk-card,.zk-group-body>section.zk-card{margin-top:12px}

.zk-hero{position:relative;padding:72px 0 56px;text-align:center;isolation:isolate}
.zk-hero::before{content:"";position:absolute;inset:8px 0 0;z-index:-1;background:radial-gradient(680px 320px at 50% 44%,var(--glow),transparent 70%)}
.zk-hero::after{content:"";position:absolute;top:8px;bottom:0;left:max(0px,calc(50% - 300px));right:max(0px,calc(50% - 300px));z-index:-1;pointer-events:none;background:var(--rosette) center/contain no-repeat}
.zk-hero h1{font-size:clamp(2.1rem,6.6vw,4.7rem);line-height:1.04;letter-spacing:0;margin:0 auto 22px;max-width:none}
.zk-hero h1 .zk-hero-line{display:block;white-space:nowrap}
@media (max-width:380px){.zk-hero h1 .zk-hero-line{white-space:normal}}
.zk-hero-sub{font-size:clamp(1.02rem,2vw,1.2rem);color:var(--fg-2);max-width:64ch;margin:0 auto;text-wrap:balance}
.zk-hero .zk-actions{justify-content:center;margin:30px 0 18px}
#creator-info-heading{scroll-margin-top:24px}
.zk-sr-only{position:absolute!important;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
.zk-chart-phase{margin:0;font:600 10.5px var(--font-text);letter-spacing:.12em;text-transform:uppercase;color:var(--muted)}
.zk-econ-strip{margin:0 0 18px;padding:10px 14px;border:1px solid var(--line-2);border-left:3px solid var(--mint);background:var(--bg-2);font-size:14px}
.zk-econ-strip>p{margin:0}
.zk-econ-strip>p+p{margin-top:3px}
.zk-econ-strip .zk-econ-head{font-size:13px;color:var(--fg-2)}
.zk-econ-strip .zk-econ-head b{font:600 10.5px var(--font-text);letter-spacing:.12em;text-transform:uppercase;color:var(--mint)}
.zk-econ-strip [data-testid=graduated-economics-fee]>b{font:600 14px var(--font-num)}
.zk-econ-strip [data-testid=graduated-economics-shares]{color:var(--fg-2)}
.zk-econ-strip [data-testid=graduated-economics-shares]>span{white-space:nowrap}
@media (max-width:560px){.zk-econ-strip [data-testid=graduated-economics-shares]{display:block;font-size:13px}}
.zk-remains{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0 32px;margin:14px 0 0;border-top:1px solid var(--line-2)}
.zk-remains>div{padding:12px 0;border-bottom:1px solid var(--line)}
.zk-remains dt{font-weight:600;color:var(--fg);margin-bottom:3px}
.zk-remains dd{margin:0;color:var(--muted);font-size:14px}
@media (max-width:720px){.zk-remains{grid-template-columns:minmax(0,1fr)}}
.zk-zeros{font-size:.68em;line-height:0;vertical-align:-.28em;padding:0 .08em;opacity:.85}
.zk-paper-link{display:inline-block;margin:2px auto 0;font-size:13.5px;color:var(--muted);text-decoration:underline;text-decoration-color:var(--line-3);text-underline-offset:3px}
.zk-paper-link:hover{color:var(--fg);text-decoration-color:var(--mint)}
.zk-zec-line{margin:18px auto 0;max-width:760px;text-align:center;color:var(--fg-2);font-size:14.5px}
.zk-zec-line p{margin:0 0 4px}
.zk-zec-line a{font-size:13px}
.zk-home-faq{max-width:780px;margin-left:auto;margin-right:auto}
.zk-home-faq-title{text-align:center;font-size:clamp(30px,3.2vw,40px);font-family:var(--font-display);font-weight:400;margin:0 0 12px}
.zk-home-faq .zk-faq-tools{justify-content:center;margin:0 0 14px}
.zk-home-faq details.zk-collapse>summary{font:500 17px/1.45 var(--font-text);color:var(--fg)}
.zk-home-faq .zk-collapse-body p{color:var(--fg-2);max-width:70ch}
.zk-terms{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));margin:0;border-top:3px double var(--line-2);border-bottom:1px solid var(--line-2)}
.zk-terms>div{padding:20px 20px 18px;text-align:center}
.zk-terms>div+div{border-left:1px solid var(--line)}
.zk-terms dt{font:600 22px var(--font-num);color:var(--fg);margin-bottom:6px}
.zk-terms dd{margin:0 auto;color:var(--muted);font-size:13.5px;max-width:30ch}
@media (max-width:860px){.zk-terms{grid-template-columns:1fr 1fr}.zk-terms>div:nth-child(n){border-left:0}.zk-terms>div:nth-child(2n){border-left:1px solid var(--line)}.zk-terms>div:nth-child(n+3){border-top:1px solid var(--line)}}
@media (max-width:480px){.zk-terms{grid-template-columns:1fr}.zk-terms>div:nth-child(n){border-left:0}.zk-terms>div:nth-child(n+2){border-top:1px solid var(--line)}}
.zk-highlights{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));border-top:1px solid var(--line-2);border-bottom:1px solid var(--line-2);text-align:center}
.zk-highlight{padding:26px 22px 26px}
.zk-highlight+.zk-highlight{border-left:1px solid var(--line)}
.zk-highlight h3{margin:0 0 8px;font:700 18px/1.25 var(--font-heading)}
.zk-highlight p{margin:0 auto;color:var(--muted);font-size:14px;max-width:34ch}
.zk-highlight .zk-note-mark{width:44px;height:18px;display:block;margin:0 auto 12px}
@media (max-width:960px){.zk-highlights{grid-template-columns:1fr 1fr}.zk-highlight:nth-child(n){border-left:0}.zk-highlight:nth-child(2n){border-left:1px solid var(--line)}.zk-highlight:nth-child(n+3){border-top:1px solid var(--line)}}
@media (max-width:560px){.zk-highlights{grid-template-columns:1fr}.zk-highlight:nth-child(n){border-left:0}.zk-highlight:nth-child(n+2){border-top:1px solid var(--line)}}
.zk-lifecycle{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));list-style:none;margin:0 auto;padding:0;max-width:1080px;text-align:center}
.zk-lifecycle li{position:relative;padding:36px 14px 0}
.zk-lifecycle li::before{content:"";position:absolute;top:10px;left:0;right:0;height:1px;background:var(--line-2)}
.zk-lifecycle li:first-child::before{left:50%}
.zk-lifecycle li:last-child::before{right:50%}
.zk-lifecycle li::after{content:"";position:absolute;top:4px;left:calc(50% - 6px);width:11px;height:11px;border-radius:50%;background:var(--bg);border:1px solid var(--mint);box-shadow:0 0 0 3px var(--bg),0 0 0 4px var(--line-2)}
.zk-lifecycle strong{display:block;font:700 18px var(--font-heading)}
.zk-lifecycle span{display:block;color:var(--muted);font-size:13.5px;margin:4px auto 0;max-width:24ch}
@media (max-width:700px){.zk-lifecycle{grid-template-columns:1fr;text-align:left;max-width:420px}.zk-lifecycle li{padding:0 0 20px 30px}.zk-lifecycle li::before{top:12px;bottom:-4px;left:5px;right:auto;width:1px;height:auto}.zk-lifecycle li:first-child::before{left:5px}.zk-lifecycle li:last-child::before{display:none}.zk-lifecycle li::after{top:2px;left:0}.zk-lifecycle span{margin:4px 0 0}}
.zk-faq{max-width:820px;margin-left:auto;margin-right:auto}
.zk-faq-tools{display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:6px 18px;margin:0 0 6px;font-size:14px}
.zk-faq details.zk-collapse>summary{font:500 16.5px/1.45 var(--font-text);color:var(--fg)}
.zk-faq .zk-collapse-body p{color:var(--fg-2);max-width:68ch}
.zk-more{display:flex;flex-wrap:wrap;justify-content:center;gap:6px 22px;font-size:14px}
.zk-status-line{display:flex;flex-wrap:wrap;justify-content:center;gap:6px 22px;border-top:1px solid var(--line);padding-top:14px}
.zk-status-line .zk-badge{white-space:normal;max-width:100%;text-align:center}

.zk-token-card-pending{border-style:dashed;background:transparent;box-shadow:none}
.zk-token-card-pending .zk-pending-mark{width:52px;height:52px;border-radius:var(--radius);border:1px dashed var(--line-2);grid-row:span 3}
.zk-token-card-pending[aria-busy=true] .zk-pending-mark{animation:zk-pending 1.2s ease-in-out infinite alternate}
@keyframes zk-pending{from{opacity:.35}to{opacity:1}}
@media (prefers-reduced-motion:reduce){.zk-token-card-pending[aria-busy=true] .zk-pending-mark{animation:none}}
.zk-row-pending td{color:var(--muted)}
.zk-token-card{position:relative;display:grid;grid-template-columns:52px minmax(0,1fr);gap:2px 12px;padding:13px 14px 12px;border:1px solid var(--line);border-radius:var(--radius);background:var(--bg-2);box-shadow:inset 0 0 0 3px var(--bg-2),inset 0 0 0 4px transparent;transition:border-color .15s,background .15s,box-shadow .15s}
.zk-token-card:hover{border-color:var(--line-3);box-shadow:inset 0 0 0 3px var(--bg-2),inset 0 0 0 4px var(--line)}
.zk-token-card .zk-img{grid-row:span 2}
.zk-token-card-head{display:flex;gap:12px;align-items:center}
.zk-token-card h3{margin:0;font-size:15px;line-height:1.3;display:flex;align-items:baseline;justify-content:space-between;gap:8px;min-width:0}
.zk-token-card h3 a{color:var(--fg);text-decoration:none;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.zk-token-card h3 .zk-symbol{white-space:nowrap;flex:none}
.zk-token-card h3 a::after{content:"";position:absolute;inset:0;border-radius:var(--radius)}
.zk-token-card h3 a:focus-visible::after{outline:2px solid var(--mint)}
.zk-token-card-extra{position:relative;z-index:1;grid-column:1/-1}
.zk-card-line{display:flex;align-items:baseline;gap:8px;white-space:nowrap;font-size:12.5px;color:var(--muted);min-width:0}
.zk-card-price{font:600 17px/1.3 var(--font-num);color:var(--fg);letter-spacing:-.01em}
.zk-card-stats{grid-column:1/-1;display:grid;grid-template-columns:minmax(0,auto) minmax(0,auto) auto;justify-content:space-between;gap:4px 10px;margin:10px 0 0;padding:8px 0 0;border-top:1px solid var(--line)}
.zk-card-stats div{display:flex;flex-direction:column;min-width:0}
.zk-card-stats dt{font:600 10px/1.4 var(--font-text);letter-spacing:.12em;text-transform:uppercase;color:var(--dim)}
.zk-card-stats dd{margin:0;font:500 13px/1.35 var(--font-num);color:var(--fg-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.zk-card-progress{grid-column:1/-1;display:grid;grid-template-columns:minmax(0,1fr);gap:5px;margin-top:10px;font:12px var(--font-num);color:var(--fg-2)}
.zk-card-progress-text{display:flex;justify-content:space-between;gap:8px;white-space:nowrap}
.zk-card-progress-text b{font-weight:600;color:var(--fg)}
.zk-card-progress[data-state=migrated]{color:var(--mint)}
.zk-card-meta{grid-column:1/-1;display:flex;flex-wrap:wrap;gap:2px 14px;margin-top:8px;font:11.5px var(--font-num);color:var(--dim)}
.zk-card-meta b{font-weight:500;color:var(--muted)}
.zk-ca{display:inline-flex;align-items:center;gap:5px;font:11.5px var(--font-num);color:var(--dim);white-space:nowrap}
.zk-ca-label{font:600 10px/1 var(--font-text);letter-spacing:.1em;color:var(--dim)}
.zk-ca code{font:inherit;color:var(--muted);background:none;padding:0}
button.zk-ca-copy{position:relative;z-index:1;font:600 10.5px/1.2 var(--font-text);padding:2px 6px;border-color:var(--line-2);color:var(--fg-2)}
.zk-cell-token .zk-ca{margin-top:2px}
.zk-state{font-size:12px;color:var(--muted);white-space:nowrap}
.zk-state[data-state=graduated]{color:var(--mint)}.zk-state[data-state=curve-complete]{color:var(--warn)}
.zk-price{display:flex;flex-direction:column}
.zk-price strong{font:600 18px var(--font-num)}
.zk-token-card .zk-kv,.zk-token-card .zk-review .zk-kv{grid-template-columns:minmax(0,1fr);gap:2px}
.zk-token-card .zk-kv dt{font-size:12px;color:var(--dim)}
.zk-token-card .zk-kv dd{margin-bottom:8px}

.zk-toolbar{display:flex;flex-wrap:wrap;gap:10px 14px;align-items:center;margin:16px 0 14px}
.zk-toolbar .zk-search{flex:1 1 260px;min-width:0}
.zk-toolbar .zk-search input{width:100%}
.zk-toolbar label{display:inline-flex;align-items:center;gap:8px;font-size:13px;color:var(--muted)}
.zk-boosted{margin:0 0 22px;padding:12px 0 14px;border-top:1px solid var(--line-2);border-bottom:1px solid var(--line-2)}
.zk-boosted-label{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;font-size:12.5px;color:var(--muted);margin:0 0 10px}
.zk-boosted-terminal{border-top:4px double color-mix(in srgb,var(--boost-edge) 60%,var(--line-2))}
.zk-boosted-tag-lg{font-size:12.5px;padding:2px 8px}
.zk-boosted-steps{display:inline-flex;gap:6px;margin-left:auto}
.zk-boosted-steps button{min-width:34px;font-size:16px;line-height:1}
.zk-boosted-grid{display:grid;gap:14px}
.zk-boosted-grid .zk-boost-card{width:auto;max-width:none;padding:16px 18px 17px;gap:11px;background-color:color-mix(in srgb,var(--boost-edge) 5%,var(--bg-2))}
.zk-boosted-grid .zk-boost-card-id{grid-template-columns:64px minmax(0,1fr)}
.zk-boosted-grid .zk-boost-card-text a{font-size:17px}
.zk-boosted-grid .zk-boost-card-stats dd{font-size:16px}
.zk-boosted-home{margin:0 0 30px;padding:16px 0 18px}
.zk-boosted-home .zk-section-head{margin-bottom:6px}
.zk-boosted-sub{display:inline-block;font-family:var(--font-ui,inherit);font-size:12px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:var(--boost-edge);border:1px solid currentColor;border-radius:3px;padding:2px 7px;margin-left:12px;vertical-align:middle;line-height:1.3}
.zk-boosted-heading{font-size:clamp(24px,2.6vw,30px);letter-spacing:.08em;text-transform:uppercase}
.zk-boosted-home{border-top:4px double color-mix(in srgb,var(--boost-edge) 60%,var(--line-2))}
.zk-boosted-note{margin:0 0 12px}
.zk-boosted-tag{display:inline-block;font-size:10.5px;font-weight:700;letter-spacing:.09em;text-transform:uppercase;color:var(--boost-edge);border:1px solid currentColor;border-radius:3px;padding:1px 5px;line-height:1.35;white-space:nowrap}
.zk-boosted-row{display:flex;gap:12px;overflow-x:auto;padding:2px 2px 4px;scrollbar-width:thin}
.zk-boosted-row-home{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));overflow:visible}
@media (max-width:860px){.zk-boosted-row-home{display:flex;overflow-x:auto}}
.zk-boosted-row-home .zk-boost-card{width:auto}
@media (max-width:860px){.zk-boosted-row-home .zk-boost-card{width:272px}}
.zk-boost-card{position:relative;flex:0 0 auto;display:flex;flex-direction:column;gap:9px;width:272px;max-width:84vw;padding:12px 14px 13px;border:2px solid color-mix(in srgb,var(--boost-edge) 62%,var(--line-2));border-top:5px double color-mix(in srgb,var(--boost-edge) 80%,var(--line-2));border-radius:var(--radius);background-color:var(--bg-2);background-image:repeating-linear-gradient(135deg,transparent 0 7px,color-mix(in srgb,var(--boost-edge) 7%,transparent) 7px 8px);box-shadow:inset 0 0 0 3px var(--bg-2),inset 0 0 0 4px color-mix(in srgb,var(--boost-edge) 34%,transparent)}
.zk-boost-card-top{display:flex;align-items:center;justify-content:space-between;gap:8px}
.zk-boost-card-left{font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums;white-space:nowrap}
.zk-boost-card-id{display:grid;grid-template-columns:56px minmax(0,1fr);gap:12px;align-items:center}
.zk-boost-card-text{display:flex;flex-direction:column;min-width:0}
.zk-boost-card-text a{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;font-size:15px}
.zk-boost-card-stats{display:grid;grid-template-columns:1fr 1fr;gap:4px 12px;margin:0}
.zk-boost-card-stats div{min-width:0}
.zk-boost-card-stats div:first-child{grid-column:1/-1}
.zk-boost-card-stats dt{font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.06em}
.zk-boost-card-stats dd{margin:0;font-weight:600;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.zk-boost-card-state{display:flex;flex-direction:column;gap:5px;font-size:12px;color:var(--muted)}
.zk-token-name-row{display:flex;flex-wrap:wrap;align-items:center;gap:6px 14px;min-width:0}
.zk-token-name-row{margin:0 0 6px}
.zk-token-name-row h1{min-width:0;margin:0}
.zk-boost-shortcut,button.zk-boost-shortcut{white-space:nowrap;padding:7px 18px;font-size:14.5px;font-weight:700;letter-spacing:.04em;border-width:2px;box-shadow:inset 0 0 0 1px rgba(255,255,255,.24),0 1px 3px rgba(0,0,0,.28)}
.zk-paper{max-width:760px}
.zk-paper-head h1{margin:2px 0 10px}
.zk-paper-summary{font-size:17px;line-height:1.55;color:var(--fg-2)}
.zk-paper-body p{font-size:16.5px;line-height:1.7}
.zk-papers-list{list-style:none;padding:0;margin:0}
.zk-papers-list li{margin:0 0 14px}
.zk-boost-tiers{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr));gap:10px;margin:10px 0}
.zk-boost-tier{display:block;padding:12px 14px;border:1px solid var(--line);border-radius:var(--radius);background:var(--bg-2);cursor:pointer}
.zk-boost-tier[data-selected=true]{border-color:var(--fg-2)}
.zk-boost-tier input{margin-right:8px}
.zk-terminal-status{display:flex;flex-wrap:wrap;justify-content:space-between;gap:6px 16px;font-size:13px;color:var(--muted);margin:0 0 14px}
.zk-terminal-hint-slot{display:block}
@media (max-width:700px){.zk-terminal-hint-slot{flex:1 1 100%;min-height:calc(2 * 1.5em);line-height:1.5;overflow:hidden}}
@media (max-width:400px){.zk-terminal-hint-slot{min-height:calc(3 * 1.5em)}}
.zk-market-table td,.zk-market-table th{padding:10px 12px}
.zk-market-table td.zk-n{white-space:nowrap;overflow-wrap:normal}
.zk-market-table tbody tr{position:relative}
.zk-market-table tbody tr:hover{background:var(--bg-2)}
.zk-market-table th button{border:0;padding:0;background:none;color:inherit;font:inherit;letter-spacing:inherit;text-transform:inherit;display:inline-flex;gap:4px;align-items:center}
.zk-market-table th button:hover:not(:disabled){background:none;color:var(--fg)}
.zk-market-table th[aria-sort] button{color:var(--fg)}
.zk-market-table th[aria-sort=descending] button::after{content:"\\2193";color:var(--mint)}
.zk-market-table th[aria-sort=ascending] button::after{content:"\\2191";color:var(--mint)}
.zk-cell-token{display:flex;align-items:center;gap:10px;min-width:180px}
.zk-cell-token a{color:var(--fg);text-decoration:none;font-weight:600}
.zk-cell-token a::after{content:"";position:absolute;inset:0}
.zk-cell-progress{display:grid;grid-template-columns:72px auto;gap:8px;align-items:center;justify-content:end}
.zk-pager{display:flex;flex-wrap:wrap;gap:6px;align-items:center;justify-content:center;margin:24px 0 8px}
.zk-pager button{min-width:36px;padding:5px 8px;font-family:var(--font-num);font-size:13px}
.zk-pager [aria-current=page]{background:var(--fg-2);color:var(--bg);border-color:var(--fg-2)}
.zk-list-note{font-size:12.5px;color:var(--dim);margin-top:14px}
.zk-empty{padding:36px 0;text-align:center;color:var(--muted);border-top:1px solid var(--line);border-bottom:1px solid var(--line)}

.zk-token-hero{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:18px 22px;align-items:start;padding:4px 0 20px;border-bottom:3px double var(--line-2)}
.zk-token-hero h1{margin:0 0 6px;font-size:clamp(30px,3.4vw,40px)}
.zk-token-hero .zk-img{border-radius:2px;outline:1px solid var(--line-2);outline-offset:3px}
.zk-id-line{display:flex;flex-wrap:wrap;align-items:center;gap:6px 16px;font-size:13px;color:var(--muted)}
.zk-id-line code{color:var(--fg-2)}
.zk-hero-links{list-style:none;display:flex;flex-wrap:wrap;align-items:center;gap:4px 14px;margin:10px 0 0;padding:0;font-size:13px}
.zk-hero-links a{color:var(--fg-2)}
.zk-about-card h3{margin:14px 0 0}.zk-about-card h3+p{margin-top:4px}.zk-about-card p{margin:8px 0 0;font-size:14px;overflow-wrap:anywhere;color:var(--fg-2)}
.zk-hero-host{overflow-wrap:anywhere;font-variant-ligatures:none}
.zk-token-hero-price{min-width:220px;display:flex;flex-direction:column;gap:6px;text-align:right}
.zk-token-hero-price strong{font:600 30px/1.15 var(--font-num)}
.zk-token-hero-price .zk-row{justify-content:flex-end}
.zk-token-stats{display:flex;flex-wrap:wrap;gap:4px 28px;margin:12px 0 0;padding:0;list-style:none}
.zk-token-stats li{display:flex;flex-direction:column;font-size:12px;color:var(--muted)}
.zk-token-stats b{font:600 15px var(--font-num);color:var(--fg)}
.zk-token-layout{display:grid;grid-template-columns:minmax(0,1fr) 360px;gap:28px;align-items:start;margin-top:22px}
.zk-token-main{display:flex;flex-direction:column;gap:6px;min-width:0}
.zk-token-main>details.zk-collapse{margin-top:0}
.zk-token-side{display:flex;flex-direction:column;gap:16px;min-width:0}
.zk-token-side>section{background:var(--bg-2);border:1px solid var(--line-2);box-shadow:inset 0 0 0 3px var(--bg-2),inset 0 0 0 4px var(--line);border-radius:var(--radius);padding:18px 20px;margin:0}
.zk-token-side>section h2{font-size:20px}
.zk-token-side [role=group]{display:flex;flex-wrap:wrap;gap:6px;align-items:center}
.zk-trade-dir .zk-side{font-weight:600;color:var(--muted);padding:9px 12px}
.zk-trade-dir .zk-side-buy:hover:not(:disabled){border-color:var(--up);color:var(--up);background:transparent}
.zk-trade-dir .zk-side-sell:hover:not(:disabled){border-color:var(--down);color:var(--down);background:transparent}
.zk-trade-dir .zk-side-buy[aria-pressed=true]{background:var(--buy-bg);border-color:var(--up);color:var(--up);box-shadow:inset 0 -2px 0 var(--up)}
.zk-trade-dir .zk-side-sell[aria-pressed=true]{background:var(--sell-bg);border-color:var(--down);color:var(--down);box-shadow:inset 0 -2px 0 var(--down)}
.zk-btn-primary.zk-side-action[data-side=buy]{background:var(--up);border-color:var(--up);color:var(--on-buy);box-shadow:none}
.zk-btn-primary.zk-side-action[data-side=sell]{background:var(--down);border-color:var(--down);color:var(--on-sell);box-shadow:none}
.zk-btn-primary.zk-side-action[data-side=buy]:hover:not(:disabled){background:var(--up)}
.zk-btn-primary.zk-side-action[data-side=sell]:hover:not(:disabled){background:var(--down)}
.zk-review[data-side=buy]{border-left:3px solid var(--up)}
.zk-review[data-side=sell]{border-left:3px solid var(--down)}
.zk-token-side [data-testid=trade-amount],.zk-token-side [data-testid=damm-amount]{width:100%;font:500 18px var(--font-num)}
.zk-token-side [data-testid=trade-quote],.zk-token-side [data-testid=trade-submit],.zk-token-side [data-testid=damm-quote],.zk-token-side [data-testid=damm-submit]{width:100%;padding:12px}
.zk-token-side ul,.zk-token-side ol{padding-left:18px}
.zk-token-lower{margin-top:12px}
.zk-pool-actions{flex-wrap:wrap}
.zk-pool-actions>*{white-space:nowrap}
.zk-pool-actions+.zk-pool-reason{margin-top:-4px}
@media (max-width:1040px){.zk-token-layout{grid-template-columns:minmax(0,1fr)}.zk-token-side{order:-1}}
@media (max-width:1040px){
  .zk-token-layout[data-graduated]{row-gap:14px}
  .zk-token-layout[data-graduated]>.zk-token-main,.zk-token-layout[data-graduated]>.zk-token-side{display:contents}
  .zk-token-layout[data-graduated]>.zk-token-side>*{order:1}
  .zk-token-layout[data-graduated]>.zk-token-main>*{order:3}
  .zk-token-layout[data-graduated]>.zk-token-main>[data-testid=graduated-economics]{order:2;margin:0}
  .zk-token-layout[data-graduated]>.zk-token-main>[data-testid=recent-trades]{order:4}
  .zk-token-layout[data-graduated]>.zk-token-side>:not([data-testid=trade-panel]){order:5}
  .zk-token-layout[data-graduated]>.zk-token-main>.zk-token-lower{order:6;margin-top:0}
}
@media (max-width:720px){.zk-token-hero{grid-template-columns:auto minmax(0,1fr)}.zk-token-hero-price{grid-column:1/-1;min-width:0;text-align:left}.zk-token-hero-price .zk-row{justify-content:flex-start}}
.zk-raw{color:var(--dim);font-size:12px;font-family:var(--font-num)}
.zk-price-usd,.zk-price-main{display:block}
.zk-price-zec,.zk-price-alt{display:block;font-size:13px;font-weight:400;color:var(--muted)}
.zk-impact-warn{color:var(--warn)}
.zk-impact-severe{color:var(--bad);font-weight:600}
.zk-trade-shortcuts{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0}
.zk-chart-toolbar{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;margin:12px 0 8px}
.zk-chart-toolbar .zk-intervals{margin:0}
.zk-chart-statusrow{display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:4px 14px;min-height:22px;margin:0 0 8px;font-size:12.5px}
.zk-chart-statusrow .zk-chart-phase{margin-right:auto}
.zk-chart-statusrow .zk-fresh{font-size:12.5px;gap:4px 8px}
.zk-chart-statusrow .zk-fresh-error{flex:1 0 100%;margin:0;text-align:right;overflow-wrap:anywhere}
.zk-trade-dir{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin:12px 0 0}
.zk-trade-assets{display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 12px;border:1px solid var(--line);border-radius:var(--radius);background:var(--bg);margin:10px 0}
.zk-trade-assets strong{color:var(--fg)}
.zk-plain-list{list-style:none;padding:0;margin:10px 0}
.zk-review{border:1px solid var(--line-2);border-radius:var(--radius);padding:12px 14px;margin-top:12px;background:var(--bg)}
.zk-review .zk-kv{grid-template-columns:minmax(96px,140px) minmax(0,1fr)}
.zk-chart-section{padding:0}
.zk-chart-frame{position:relative;margin:8px 0}
.zk-chart-frame>.zk-chart-box{margin:0}
.zk-grad-line{position:absolute;top:1px;width:0;border-left:1px dashed var(--fg-2);opacity:.75;pointer-events:none;z-index:2}
.zk-grad-label{position:absolute;top:8px;left:5px;white-space:nowrap;font:600 11px/1.3 var(--font-text);letter-spacing:.02em;color:var(--fg);background:var(--chart-bg);border:1px solid var(--line-3);border-radius:var(--radius);padding:2px 6px}
.zk-grad-label[data-flip=true]{left:auto;right:5px}
.zk-grad-jump{position:absolute;top:9px;z-index:3;background:var(--chart-bg);font-size:11.5px;padding:3px 8px}
.zk-chart-about{margin:2px 0 6px}
.zk-chart-about dl{display:grid;grid-template-columns:84px minmax(0,1fr);gap:8px 14px;margin:8px 0 4px}
.zk-chart-about dt{font:600 10.5px var(--font-text);letter-spacing:.12em;text-transform:uppercase;color:var(--muted);padding-top:2px}
.zk-chart-about dd{margin:0}
.zk-chart-about dd p{margin:0 0 4px}
@media (max-width:560px){.zk-chart-about dl{grid-template-columns:minmax(0,1fr);gap:2px}.zk-chart-about dd{margin-bottom:8px}}
.zk-chart-box{position:relative;height:440px;width:100%;margin:8px 0 8px;border:1px solid var(--line-2);border-radius:var(--radius);overflow:hidden;background:var(--chart-bg)}
@media (max-width:720px){.zk-chart-box{height:300px}}
.zk-market-stats{margin-bottom:6px}
.zk-market-stats .zk-metric-value{font-size:18px;white-space:nowrap}
@media (min-width:561px){.zk-market-stats{display:flex;flex-wrap:wrap}.zk-market-stats .zk-metric{flex:1 1 auto;padding-right:12px;margin-right:12px}.zk-market-stats .zk-metric:last-child{margin-right:0;padding-right:0}.zk-market-stats .zk-metric-hint{width:min-content;min-width:100%}}
.zk-max{flex:none;white-space:nowrap}
.zk-intervals{display:flex;flex-wrap:wrap;gap:4px}
.zk-intervals .zk-btn-sm{padding:3px 9px;font-family:var(--font-num);font-weight:500}
.zk-trades{font-size:13px;font-family:var(--font-num);font-variant-numeric:tabular-nums}.zk-trades td,.zk-trades th{white-space:nowrap;padding:7px 8px}
.zk-curve-card h2{font-size:18px}
.zk-grid-wide{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,380px),1fr));gap:16px}
.zk-link-list{list-style:none;padding:0;margin:0;display:flex;flex-wrap:wrap;gap:6px 18px}
.zk-link-list li{min-width:0;overflow-wrap:anywhere}

.zk-checks{list-style:none;margin:0;padding:0;border-top:3px double var(--line-2)}
.zk-check{border-bottom:1px solid var(--line)}
.zk-check>details>summary,.zk-check>div{list-style:none;display:grid;grid-template-columns:22px minmax(0,1fr) auto;gap:12px;align-items:baseline;padding:14px 0}
.zk-check>details>summary::-webkit-details-marker{display:none}
.zk-check>details>summary .zk-check-state::after{content:" +";color:var(--dim);font-family:var(--font-num)}
.zk-check>details[open]>summary .zk-check-state::after{content:" \\2212"}
.zk-check-mark{font:600 15px var(--font-num);text-align:center}
.zk-check[data-state=verified] .zk-check-mark{color:var(--mint)}
.zk-check[data-state=problem] .zk-check-mark{color:var(--bad)}
.zk-check[data-state=unavailable] .zk-check-mark{color:var(--warn)}
.zk-check[data-state=not-applicable] .zk-check-mark,.zk-check[data-state=pending] .zk-check-mark{color:var(--dim)}
.zk-check-title{font:600 15.5px var(--font-text)}
.zk-check-detail{display:block;font:13px var(--font-text);color:var(--muted);margin-top:2px}
.zk-check-state{font-size:12.5px;color:var(--muted);white-space:nowrap}
.zk-check[data-state=verified] .zk-check-state{color:var(--mint)}.zk-check[data-state=problem] .zk-check-state{color:var(--bad)}.zk-check[data-state=unavailable] .zk-check-state{color:var(--warn)}
.zk-check-body{padding:0 0 16px 34px}
.zk-explain{margin:0 0 12px;display:grid;grid-template-columns:minmax(90px,130px) minmax(0,1fr);gap:4px 14px;font-size:13.5px}
.zk-explain dt{color:var(--muted)}.zk-explain dd{margin:0;color:var(--fg-2);min-width:0}
.zk-explain+.zk-explain{border-top:1px solid var(--line);padding-top:10px}
.zk-verdict{display:flex;flex-wrap:wrap;align-items:center;gap:10px 18px;padding:18px 0}
.zk-verdict h2{margin:0}
.zk-split{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:28px 40px}
@media (max-width:820px){.zk-split{grid-template-columns:1fr}}
.zk-inline-form{display:flex;gap:8px;flex-wrap:wrap}
.zk-inline-form input{flex:1 1 280px;min-width:0}

.zk-launch-grid{display:grid;grid-template-columns:minmax(0,1fr) 400px;gap:32px;align-items:start}
@media (max-width:1040px){.zk-launch-grid{grid-template-columns:minmax(0,1fr)}}
.zk-form-group{border-top:1px solid var(--line-2);padding:18px 0 6px}
.zk-form-group-head{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:4px 12px;margin-bottom:12px}
.zk-form-group-head h3{margin:0;font:700 17px var(--font-heading)}
.zk-tag{font:600 11px var(--font-text);letter-spacing:.12em;text-transform:uppercase;color:var(--muted);white-space:nowrap}
.zk-tag-permanent{color:var(--warn)}.zk-tag-editable{color:var(--mint)}
.zk-field{display:flex;flex-direction:column;gap:5px;margin-bottom:14px}
.zk-field-label{display:flex;justify-content:space-between;gap:8px;align-items:baseline}
.zk-field label{font-size:13px;color:var(--fg-2);font-weight:600}
.zk-field-count{font:12px var(--font-num);color:var(--dim)}
.zk-field-count[data-over=true]{color:var(--bad)}
.zk-field-hint{font-size:12.5px;color:var(--dim)}
.zk-field input,.zk-field textarea{width:100%}
.zk-field-error{color:var(--bad);font-size:12.5px}
.zk-form-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:0 14px}
.zk-image-picker{display:flex;gap:14px;align-items:center;margin-bottom:14px;flex-wrap:wrap}
.zk-cost{border:1px solid var(--line-2);box-shadow:inset 0 0 0 3px var(--bg-2),inset 0 0 0 4px var(--line);border-radius:var(--radius);background:var(--bg-2);padding:18px 20px}
.zk-cost h3{margin:0 0 10px;font:700 18px var(--font-heading)}
.zk-cost table td{padding:9px 0;border-bottom:1px solid var(--line);vertical-align:top}
.zk-cost table td:last-child{text-align:right;font-family:var(--font-num);white-space:nowrap;padding-left:10px}
.zk-cost table tr:last-child td{border-bottom:0}
.zk-cost table td:first-child{width:62%}
.zk-cost table td.zk-cost-total-value{white-space:normal}
.zk-cost .zk-cost-total td{border-top:3px double var(--line-2);font-weight:600;color:var(--fg)}
.zk-cost-who{display:block;font-size:12px;color:var(--dim);max-width:34ch}
.zk-cost .zk-cost-sub-row>td{padding-top:0}
.zk-cost .zk-cost-sub-row>td:first-child{width:auto}
.zk-cost table tr.zk-cost-sub-row>td{white-space:normal;text-align:left;font-family:var(--font-text);padding-left:0;min-width:0}
.zk-cost table.zk-cost-sub{table-layout:fixed}
.zk-cost table.zk-cost-sub td:first-child{width:auto;overflow-wrap:anywhere}
.zk-cost table.zk-cost-sub td:last-child{width:8.5em;white-space:normal;overflow-wrap:anywhere}
.zk-cost table.zk-cost-sub .zk-cost-who{max-width:none}
.zk-cost table.zk-cost-sub{width:100%;margin:6px 0 2px}
.zk-cost table.zk-cost-sub td{padding:6px 0;font-size:12.5px}
.zk-image-button{position:relative;display:inline-grid;place-items:center;padding:0;border:1px dashed var(--line-3);background:transparent;color:var(--fg-2);font-size:12px;cursor:pointer;flex:none}
.zk-image-button:has(img){border-style:solid;border-color:var(--line-2)}
.zk-image-button:hover:not(:disabled),.zk-image-button:focus-visible{border-color:var(--mint);color:var(--fg)}
.zk-image-button:focus-visible{outline:2px solid var(--mint);outline-offset:2px}
.zk-image-button-label{position:absolute;left:0;right:0;bottom:0;padding:2px 0;font-size:11px;background:color-mix(in srgb,var(--bg) 78%,transparent);color:var(--fg);opacity:0;transition:opacity .15s}
.zk-image-button:hover .zk-image-button-label,.zk-image-button:focus-visible .zk-image-button-label{opacity:1}
.zk-estimate{display:inline-block;font:600 10px var(--font-text);letter-spacing:.12em;text-transform:uppercase;color:var(--muted);border:1px solid var(--line-2);padding:1px 5px;margin-right:4px;vertical-align:1px}
.zk-cost-pending{display:inline-block;font:12.5px/1.35 var(--font-text);color:var(--muted);white-space:normal;max-width:9em;text-align:right}
.zk-cost details{font-size:12.5px;color:var(--muted);margin-top:4px}
.zk-cost details summary{color:var(--fg-2)}
.zk-facts{list-style:none;margin:0;padding:0}
.zk-facts li{padding:9px 0 9px 22px;border-bottom:1px solid var(--line);position:relative;font-size:14px;color:var(--fg-2)}
.zk-facts li::before{content:"";position:absolute;left:2px;top:17px;width:9px;height:1px;background:var(--mint)}
.zk-steps{list-style:none;padding:0;margin:0;display:grid;gap:0}
.zk-step{display:grid;grid-template-columns:36px minmax(0,1fr);gap:14px;padding:16px 0;border-top:1px solid var(--line)}
.zk-step-num{width:30px;height:30px;border-radius:50%;display:grid;place-items:center;font:600 13px var(--font-num);border:1px solid var(--line-2);color:var(--muted)}
.zk-step-active .zk-step-num{border-color:var(--fg-2);color:var(--fg)}
.zk-step-done .zk-step-num{border-color:var(--mint);color:var(--mint)}
.zk-step h3{margin:4px 0 4px}.zk-step p{color:var(--muted);font-size:14px}
.zk-substeps{list-style:none;padding:0;margin:10px 0 0;display:grid;gap:4px;font-size:14px}
.zk-auto-stages{list-style:none;padding:0;margin:12px 0;font-size:14px}
.zk-auto-stages li{padding:4px 0;color:var(--fg-2)}
.zk-auto-stages li[data-state=todo]{color:var(--dim)}
.zk-auto-stages li[data-state=done]{color:var(--mint)}
.zk-auto-stages li[data-state=failed]{color:var(--bad)}
.zk-result{border-left:2px solid var(--line-2)}
.zk-result-verified{border-left-color:var(--mint)}.zk-result-valid-historical-revision{border-left-color:var(--info)}.zk-result-invalid{border-left-color:var(--bad)}.zk-result-unavailable{border-left-color:var(--warn)}.zk-result-unrelated{border-left-color:var(--dim)}
.zk-devtools{margin-top:40px;border:1px dashed var(--warn);padding:4px 16px 12px;border-radius:var(--radius)}
.zk-devtools>.zk-label{color:var(--warn);margin:12px 0 4px}

.zk-positions-section{margin-top:28px}
.zk-positions-section>h2{margin-bottom:4px}
.zk-claim-all{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px 20px;padding:16px 0;border-top:1px solid var(--line-2);border-bottom:1px solid var(--line)}
.zk-claim-all strong{font:600 20px var(--font-num)}
.zk-stat-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,200px),1fr));border-top:1px solid var(--line-2)}
.zk-stat{padding:18px 18px 18px 0;border-bottom:1px solid var(--line)}
.zk-stat b{display:block;font:600 28px/1.1 var(--font-num);color:var(--fg)}
.zk-stat span{display:block;font-size:13px;color:var(--muted);margin-top:6px}
.zk-bar-row{display:grid;grid-template-columns:140px minmax(0,1fr) 70px;gap:12px;align-items:center;padding:6px 0;font-size:13px}
.zk-bar-row .zk-bar{height:8px;background:var(--track);border-radius:1px;overflow:hidden}
.zk-bar-row .zk-bar>span{display:block;height:100%;background:var(--fg-2)}
.zk-bar-row b{font:500 13px var(--font-num);text-align:right}
.zk-docs{display:grid;grid-template-columns:220px minmax(0,1fr);gap:36px;align-items:start}
.zk-docs-nav{align-self:start}
.zk-docs-where-title{text-align:center}.zk-docs-infra-title{margin-top:28px}
.zk-docs-group+.zk-docs-group{margin-top:14px}
.zk-docs-group-title{margin:0 0 4px 14px;font:600 11px var(--font-num);letter-spacing:.12em;text-transform:uppercase;color:var(--dim)}
.zk-docs-jump{display:none}
.zk-docs-jump select{width:100%;min-height:40px}
.zk-faq-list dt{font-weight:600;color:var(--fg);margin-top:14px}
.zk-faq-list dd{margin:4px 0 0;color:var(--fg-2)}
.zk-docs-nav ul{list-style:none;margin:0;padding:0;border-left:1px solid var(--line)}
.zk-docs-nav a{display:block;padding:6px 14px;color:var(--muted);text-decoration:none;font-size:14px;margin-left:-1px;border-left:2px solid transparent}
.zk-docs-nav a:hover{color:var(--fg)}
.zk-docs-nav a[aria-current=page]{color:var(--fg);border-left-color:var(--mint)}
.zk-docs-body{max-width:72ch}
.zk-docs-body h2{font-size:24px}
.zk-docs-body li{margin-bottom:6px;color:var(--fg-2)}
.zk-docs-body table td,.zk-docs-body table th{font-size:13.5px}
.zk-docs-body table th[scope=row]{min-width:8.5em}.zk-docs-body table td{min-width:9em}
@media (max-width:820px){.zk-docs{grid-template-columns:minmax(0,1fr);gap:18px}.zk-docs-nav{position:static;max-height:none;overflow:visible}.zk-docs-group{display:none}.zk-docs-jump{display:block}}
.zk-status-list{list-style:none;margin:0;padding:0}
.zk-status-list li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 18px;padding:14px 0;border-bottom:1px solid var(--line)}
.zk-status-list strong{font-weight:600}
.zk-status-list p{grid-column:1/-1;margin:0;color:var(--muted);font-size:13.5px}

.zk-footer{margin-top:80px;padding-top:26px;border-top:3px double var(--line-2);color:var(--dim);font-size:13px;position:relative}
.zk-footer::before{content:"";position:absolute;left:0;right:0;top:-14px;height:8px;background:var(--wave) repeat-x left center/48px 8px;opacity:.4;pointer-events:none}
.zk-footer-cols{display:grid;grid-template-columns:minmax(0,1.4fr) repeat(3,minmax(0,1fr));gap:20px 28px}
.zk-footer h2{font:600 11px var(--font-text);letter-spacing:.16em;text-transform:uppercase;color:var(--muted);margin:0 0 12px}
.zk-footer ul{list-style:none;padding:0;margin:0;display:grid;gap:7px}
.zk-footer a,.zk-footer .zk-btn-link{color:var(--fg-2);text-decoration:none;font-size:13.5px}.zk-footer a:hover,.zk-footer .zk-btn-link:hover:not(:disabled){color:var(--fg)}
.zk-footer-note{margin:24px 0 0;padding-top:14px;border-top:1px solid var(--line);max-width:90ch}
@media (max-width:760px){.zk-footer-cols{grid-template-columns:1fr 1fr}}

@media (max-width:560px){.zk-kv{grid-template-columns:minmax(0,1fr)}.zk-kv dd{margin-bottom:8px}.zk-stats{grid-template-columns:repeat(2,minmax(0,1fr))}.zk-card{padding:14px}.zk-hero{padding-top:44px}.zk-explain{grid-template-columns:minmax(0,1fr)}}
${CSS_HOME}${CSS_DOCS}${CSS_INFO}${CSS_TERMINAL}${CSS_TOKEN}${CSS_TRANSFER}${CSS_LAUNCH}${CSS_CREATOR}${CSS_CLAIM}
`;

const styledDocuments = new WeakSet<Document>();

export function installAppStyles(doc: Document = document): void {
  if (styledDocuments.has(doc)) return;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(APP_CSS);
  doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
  styledDocuments.add(doc);
}
