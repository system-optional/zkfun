import { CandlestickSeries, ColorType, HistogramSeries, createChart, type IChartApi, type ISeriesApi, type Logical, type UTCTimestamp } from 'lightweight-charts';
import { useEffect, useMemo, useRef, useState } from 'react';

import { WRAPPED_ZEC_DECIMALS } from '../chain/constants';
import {
  CANDLE_INTERVALS,
  PRICE_DECIMALS,
  aggregateCandles,
  currentCandleSummary,
  fdvZecFromSqrt,
  formatCompactPrice,
  formatPrice,
  intervalSeconds,
  priceToNumber,
  withEmptySlots,
  zecPerTokenFromSqrt,
} from '../market/candles';
import type { GraduationStatus } from '../graduation/verify';
import { MAX_FEED_TRADES, STALE_AFTER_MS, isMarketStale, type MarketFeed, type MarketFeedState } from '../market/feed';
import type { LifecycleMarketState } from '../market/lifecycle';
import { formatTokenAmount } from '../trade/amount';
import type { OfficialTradeGate } from '../trade/gate';
import { usePref } from './prefs';
import { formatAgo, useNowSeconds } from './refresh';
import type { LivePoolState } from '../market/feed';
import { formatZecAtoms } from '../policy/selector';
import { THEMES } from './theme';
import { useThemeColors } from './theme-mode';
import { formatUsdAmount, usdFromZec, usdUnavailableText, type ZecUsdReference } from './zec-usd';
import { Collapsible, KeyValues, NumText, Metric, compactDecimal, formatAge, formatBps } from './ui';
import { compactFraction } from './terminal-model';

const PLOT_SCALE = 1e9;
const MAX_CHART_SLOTS = 5_000;

export type ChartDisplay = 'price' | 'fdv';
export type MarketUnit = 'zec' | 'usd';

export function formatCompactNumber(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  if (value >= 1) return Number(value.toPrecision(4)).toString();
  return compactFraction(value);
}

export function formatPlotPrice(plotted: number): string {
  return plotted < 0 ? '' : formatCompactNumber(plotted / PLOT_SCALE);
}

export function formatPlotFdv(plotted: number): string {
  return plotted < 0 ? '' : formatCompactNumber(plotted);
}

export function chartTime(seconds: number, withSeconds: boolean, timeZone?: string): string {
  return new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', ...(withSeconds ? { second: '2-digit' as const } : {}), timeZoneName: 'short', timeZone }).format(seconds * 1000);
}

export function candleTime(seconds: number, intervalSeconds: number, timeZone?: string): string {
  if (intervalSeconds >= 86_400) return `${new Date(seconds * 1000).toISOString().slice(0, 10)} UTC`;
  return chartTime(seconds, intervalSeconds < 60, timeZone);
}

export function axisTime(seconds: number, type: number, intervalSeconds: number, timeZone?: string): string {
  const daily = intervalSeconds >= 86_400;
  const zone = daily ? 'UTC' : timeZone;
  const part = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(undefined, { ...options, timeZone: zone }).format(seconds * 1000);
  if (type === 0) return daily ? part({ year: 'numeric' }) : part({ month: 'short', day: 'numeric' });
  if (type === 1) return daily ? part({ month: 'short' }) : part({ month: 'short', day: 'numeric' });
  const time = part({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(type === 4 ? { second: '2-digit' as const } : {}) });
  return type === 2 || /^00:00(:00)?$/.test(time) ? part({ month: 'short', day: 'numeric' }) : time;
}

export function readableError(message: string): string {
  const text = message.replace(/;?\s*Decode this error by running[^;]*/g, '').replace(/\s+/g, ' ').trim();
  return text.length > 160 ? `${text.slice(0, 157)}…` : text;
}

export function showMarketError(state: MarketFeedState, nowMs: number): boolean {
  return state.error !== null && (isMarketStale(state, nowMs) || state.error.startsWith('Market data inconsistency'));
}

export function feedStatusLabel(state: MarketFeedState, nowMs: number): Readonly<{ text: string; tone: 'live' | 'warn' | 'muted' }> {
  if (state.mode === 'loading') return { text: 'Loading market history…', tone: 'muted' };
  if (state.mode === 'paused') return { text: 'Paused while this tab is hidden', tone: 'muted' };
  if (isMarketStale(state, nowMs)) return { text: `Stale: no confirmed update for over ${STALE_AFTER_MS / 1000} s`, tone: 'warn' };
  if (state.mode === 'live') return { text: 'Live', tone: 'live' };
  if (state.mode === 'connecting') return { text: state.stats.streamConnections > 1 ? 'Reconnecting…' : 'Connecting…', tone: 'muted' };
  if (state.mode === 'polling') return { text: 'Updating every 10 s', tone: 'muted' };
  return { text: 'Stopped', tone: 'muted' };
}

export function graduationMarkerTime(slots: readonly CandleSlotLike[], atSeconds: bigint, seconds: number, firstDammStart: bigint | null): bigint | null {
  const bucket = atSeconds - (atSeconds % BigInt(seconds));
  if (slots.some((s) => s.start === bucket)) return bucket;
  return firstDammStart;
}
type CandleSlotLike = Readonly<{ start: bigint }>;

export function graduationBarOffset(atSeconds: bigint, markerTime: bigint, seconds: number): number {
  const bucket = atSeconds - (atSeconds % BigInt(seconds));
  if (bucket !== markerTime) return -0.5;
  return Number(atSeconds - bucket) / seconds - 0.5;
}

function fitAll(chart: IChartApi, slotCount: number, roomForMarker: boolean) {
  if (!roomForMarker || slotCount === 0) chart.timeScale().fitContent();
  else chart.timeScale().setVisibleLogicalRange({ from: -4, to: slotCount - 1 });
}

type GraduationLine = Readonly<{ x: number; paneWidth: number; paneHeight: number; where: 'left' | 'in' | 'right' }>;

export function MarketTerminal({
  gate,
  feed,
  state,
  usd,
  lifecycle = null,
  usdTestNote = null,
}: {
  gate: OfficialTradeGate;
  feed: Pick<MarketFeed, 'loadOlder'>;
  state: MarketFeedState & Partial<Pick<LifecycleMarketState, 'graduation' | 'venues' | 'lastDbcSqrtPrice'>>;
  usd: ZecUsdReference;
  lifecycle?: GraduationStatus | null;
  usdTestNote?: string | null;
}) {
  const [interval, setInterval] = usePref('chartInterval');
  const [display, setDisplay] = usePref('chartDisplay');
  const [showVolume, setShowVolume] = usePref('chartVolume');
  const [unit, setUnit] = usePref('displayUnit');
  const usdAvailable = usd.ok;
  const showUsd = unit === 'usd' && usd.ok;
  const usdPerZecNumber = usd.ok ? Number(usd.usdPerZec.num) / Number(usd.usdPerZec.den) : 0;
  const usdNote = usdUnavailableText(usd, usdTestNote);
  const seconds = intervalSeconds(interval);
  const container = useRef<HTMLDivElement>(null);
  const chartRef = useRef<{ chart: IChartApi; candles: ISeriesApi<'Candlestick'>; volume: ISeriesApi<'Histogram'> } | null>(null);
  const [gradLine, setGradLine] = useState<GraduationLine | null>(null);
  const onChartView = useRef<(() => void) | null>(null);
  const fittedFor = useRef<string | null>(null);
  const now = useNowSeconds();
  const colors = useThemeColors();

  const opening = state.complete ? state.openingSqrtPrice : null;
  const graduation = state.graduation ?? null;
  const dammOpening = graduation?.dammInitialSqrtPrice ?? null;
  const candles = useMemo(() => aggregateCandles(state.trades, seconds, state.historyStartsAfter, opening, { damm: dammOpening }), [state.trades, seconds, state.historyStartsAfter, opening, dammOpening]);
  const slots = useMemo(() => withEmptySlots(candles, seconds, MAX_CHART_SLOTS), [candles, seconds]);
  const firstDamm = useMemo(() => state.trades.find((t) => t.venue === 'damm') ?? null, [state.trades]);
  const markerTime = graduation === null ? null : graduationMarkerTime(slots, graduation.atSeconds, seconds, firstDamm === null ? null : firstDamm.timestamp - (firstDamm.timestamp % BigInt(seconds)));
  const dbcTradeCount = state.venues?.damm ? state.trades.filter((t) => t.venue !== 'damm').length : state.trades.length;
  const dammTradeCount = state.trades.length - dbcTradeCount;
  const dammComplete = state.venues?.damm?.complete ?? null;

  useEffect(() => {
    const el = container.current;
    if (!el) return;
    const size = () => ({ width: Math.max(1, Math.floor(el.clientWidth)), height: Math.max(1, Math.floor(el.clientHeight)) });
    let applied = size();
    const chart = createChart(el, {
      ...applied,
      layout: { background: { type: ColorType.Solid, color: colors.chart }, textColor: colors.muted, attributionLogo: true },
      timeScale: { timeVisible: true, secondsVisible: false, tickMarkFormatter: (t: unknown, type: number) => axisTime(Number(t), type, 60) },
      localization: { priceFormatter: formatPlotPrice, timeFormatter: (t: unknown) => candleTime(Number(t), 60) },
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: { time: true, price: true }, axisDoubleClickReset: { time: true, price: true } },
    });
    const candleSeries = chart.addSeries(CandlestickSeries, {
      borderVisible: false,
      priceFormat: { type: 'custom', formatter: formatPlotPrice, minMove: 1e-9 },
    });
    const volumeSeries = chart.addSeries(HistogramSeries, { priceScaleId: 'volume', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false });
    chart.priceScale('volume').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
    el.querySelectorAll('a[href*="tradingview"]').forEach((a) => a.setAttribute('aria-label', 'Chart by TradingView Lightweight Charts'));
    candleSeries.attachPrimitive({ updateAllViews: () => onChartView.current?.() });
    chartRef.current = { chart, candles: candleSeries, volume: volumeSeries };
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const next = size();
        if (next.width === applied.width && next.height === applied.height) return;
        applied = next;
        chart.resize(next.width, next.height);
      });
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      chartRef.current = null;
      chart.remove();
    };
  }, []);

  useEffect(() => {
    const c = chartRef.current;
    if (!c) return;
    const line = colors === THEMES.dark ? 'rgba(198,208,201,' : 'rgba(12,30,21,';
    c.chart.applyOptions({
      layout: { background: { type: ColorType.Solid, color: colors.chart }, textColor: colors.muted },
      grid: { vertLines: { color: `${line}0.06)` }, horzLines: { color: `${line}0.06)` } },
      rightPriceScale: { borderColor: `${line}0.2)` },
      timeScale: { borderColor: `${line}0.2)` },
    });
    c.candles.applyOptions({ upColor: colors.up, downColor: colors.down, wickUpColor: colors.up, wickDownColor: colors.down });
  }, [colors]);

  useEffect(() => {
    const c = chartRef.current;
    if (!c) return;
    const inZec = display === 'price' ? formatPlotPrice : formatPlotFdv;
    const formatter = showUsd ? (plotted: number) => (plotted < 0 ? '' : `$${formatCompactNumber((display === 'price' ? plotted / PLOT_SCALE : plotted) * usdPerZecNumber)}`) : inZec;
    c.chart.applyOptions({ localization: { priceFormatter: formatter } });
    c.candles.applyOptions({ priceFormat: { type: 'custom', formatter, minMove: 1e-9 } });
  }, [display, showUsd, usdPerZecNumber]);

  useEffect(() => {
    const c = chartRef.current;
    if (!c) return;
    c.volume.applyOptions({ visible: showVolume });
    c.chart.priceScale('right').applyOptions({ scaleMargins: showVolume ? { top: 0.1, bottom: 0.25 } : { top: 0.1, bottom: 0.08 } });
  }, [showVolume]);

  useEffect(() => {
    const c = chartRef.current;
    if (!c) return;
    c.chart.applyOptions({ timeScale: { secondsVisible: seconds < 60, tickMarkFormatter: (t: unknown, type: number) => axisTime(Number(t), type, seconds) }, localization: { timeFormatter: (t: unknown) => candleTime(Number(t), seconds) } });
    c.candles.setData(
      slots.map((s) =>
        'empty' in s
          ? { time: Number(s.start) as UTCTimestamp }
          : {
              time: Number(s.start) as UTCTimestamp,
              open: priceToNumber(zecPerTokenFromSqrt(s.openSqrtPrice)) * PLOT_SCALE,
              high: priceToNumber(zecPerTokenFromSqrt(s.highSqrtPrice)) * PLOT_SCALE,
              low: priceToNumber(zecPerTokenFromSqrt(s.lowSqrtPrice)) * PLOT_SCALE,
              close: priceToNumber(zecPerTokenFromSqrt(s.closeSqrtPrice)) * PLOT_SCALE,
            },
      ),
    );
    c.volume.setData(
      slots.map((s) =>
        'empty' in s
          ? { time: Number(s.start) as UTCTimestamp }
          : { time: Number(s.start) as UTCTimestamp, value: Number(s.volumeZecAtoms) / 10 ** WRAPPED_ZEC_DECIMALS, color: `${s.closeSqrtPrice >= s.openSqrtPrice ? colors.up : colors.down}66` },
      ),
    );
    const fitKey = `${interval}:${slots.length > 0}:${markerTime !== null}`;
    if (fittedFor.current !== fitKey) {
      fitAll(c.chart, slots.length, markerTime !== null);
      fittedFor.current = fitKey;
    }
  }, [slots, seconds, interval, colors, markerTime]);

  const gradAt = graduation?.atSeconds ?? null;
  useEffect(() => {
    const c = chartRef.current;
    if (!c || markerTime === null || gradAt === null) {
      onChartView.current = null;
      setGradLine(null);
      return;
    }
    const ts = c.chart.timeScale();
    const compute = () => {
      const index = ts.timeToIndex(Number(markerTime) as UTCTimestamp, false);
      const center = index === null ? null : ts.logicalToCoordinate(index as unknown as Logical);
      const x = center === null ? null : center + graduationBarOffset(gradAt, markerTime, seconds) * ts.options().barSpacing;
      if (x === null || !Number.isFinite(x)) return setGradLine(null);
      const paneWidth = ts.width();
      const paneHeight = c.chart.paneSize(0).height;
      const next: GraduationLine = { x, paneWidth, paneHeight, where: x < 0 ? 'left' : x > paneWidth ? 'right' : 'in' };
      setGradLine((prev) => (prev !== null && Math.abs(prev.x - next.x) < 0.5 && prev.paneWidth === next.paneWidth && prev.paneHeight === next.paneHeight && prev.where === next.where ? prev : next));
    };
    onChartView.current = compute;
    compute();
    return () => {
      onChartView.current = null;
    };
  }, [markerTime, gradAt, seconds, slots]);

  const showGraduation = () => {
    const c = chartRef.current;
    if (!c || markerTime === null) return;
    const ts = c.chart.timeScale();
    const index = ts.timeToIndex(Number(markerTime) as UTCTimestamp, false);
    const range = ts.getVisibleLogicalRange();
    if (index === null || range === null) return;
    const span = range.to - range.from;
    ts.setVisibleLogicalRange({ from: index - span * 0.6, to: index + span * 0.4 });
  };

  const resetView = () => {
    const c = chartRef.current;
    if (!c) return;
    fitAll(c.chart, slots.length, markerTime !== null);
    c.chart.priceScale('right').applyOptions({ autoScale: true });
  };

  const status = feedStatusLabel(state, now * 1000);
  const pool = state.pool;
  const price = pool ? zecPerTokenFromSqrt(pool.sqrtPrice) : null;
  const fdv = pool ? fdvZecFromSqrt(pool.sqrtPrice) : null;
  const curve = pool?.trading ?? gate.trading;
  const loadedVolume = state.trades.reduce((sum, t) => sum + t.volumeZecAtoms, 0n);
  const launchedAt = BigInt(gate.creation.blockTime);
  const last = candles.at(-1);
  const current = useMemo(() => currentCandleSummary(state.trades, seconds, BigInt(now), state.historyStartsAfter), [state.trades, seconds, now, state.historyStartsAfter]);

  return (
    <section
      className="zk-chart-section"
      aria-labelledby="chart-heading"
      data-testid="market-terminal"
      data-mode={state.mode}
      data-trades={state.trades.length}
      data-complete={state.complete ? 'true' : 'false'}
      data-pool-slot={pool?.slot.toString() ?? ''}
      data-pool-sqrt={pool?.sqrtPrice.toString() ?? ''}
      data-pending={state.pendingSignatures.size}
      data-graduation-marker={markerTime?.toString() ?? ''}
      data-graduation-at={graduation?.atSeconds.toString() ?? ''}
      data-dbc-trades={dbcTradeCount}
      data-damm-trades={dammTradeCount}
    >
      <h2 id="chart-heading" className="zk-sr-only">
        Price chart
      </h2>
      <div className="zk-metrics zk-market-stats">
        <Metric
          label={showUsd ? 'Price (USD)' : 'Price (ZEC)'}
          testId="market-live-price"
          value={
            price === null ? (
              '—'
            ) : showUsd && usd.ok ? (
              <span title={`${formatPrice(price, PRICE_DECIMALS)} wrapped ZEC per token (exact)`}><NumText text={`$${formatCompactPrice(usdFromZec(price, usd.usdPerZec), 4)}`} /></span>
            ) : (
              <span title={`${formatPrice(price, PRICE_DECIMALS)} wrapped ZEC per token (exact)`}><NumText text={formatCompactPrice(price)} /></span>
            )
          }
          hint={price === null ? 'Reading pool…' : usd.ok ? <NumText text={showUsd ? `${formatCompactPrice(price)} ZEC` : `$${formatCompactPrice(usdFromZec(price, usd.usdPerZec), 4)}`} /> : <span title={usdNote} data-testid="market-usd-unavailable">USD unavailable</span>}
        />
        <Metric
          label={showUsd ? 'FDV (USD)' : 'FDV (ZEC)'}
          testId="market-fdv"
          value={
            fdv === null ? (
              '—'
            ) : showUsd && usd.ok ? (
              <span title={`${formatPrice(fdv, PRICE_DECIMALS)} wrapped ZEC (exact) · price × 1,000,000,000 supply`}>${formatUsdAmount(usdFromZec(fdv, usd.usdPerZec))}</span>
            ) : (
              <span title={`${formatPrice(fdv, PRICE_DECIMALS)} wrapped ZEC (exact) · price × 1,000,000,000 supply`}><NumText text={formatCompactPrice(fdv)} /></span>
            )
          }
          hint={fdv !== null && usd.ok ? (showUsd ? <NumText text={`${formatCompactPrice(fdv)} ZEC`} /> : `$${formatUsdAmount(usdFromZec(fdv, usd.usdPerZec))}`) : 'Price × 1B supply'}
        />
        <Metric
          label="Volume"
          value={`${compactDecimal(formatTokenAmount(loadedVolume, WRAPPED_ZEC_DECIMALS), 2)} ZEC`}
          hint={`${state.complete ? 'Since launch' : 'Loaded trades'} · ${state.trades.length} ${state.trades.length === 1 ? 'trade' : 'trades'}`}
          testId="market-loaded-volume"
        />
        <Metric label="Age" value={formatAge(BigInt(now) - launchedAt)} hint="Since the verified launch" testId="market-age" />
        <Metric
          label={curve === 'active' ? 'Bonding' : 'Status'}
          testId="market-progress"
          value={pool === null ? '—' : curve === 'active' ? formatBps(pool.progressBps) : curve === 'curve-complete' ? 'Migrating' : 'Graduated'}
          hint={pool === null ? '' : curve === 'active' ? `${compactDecimal(formatZecAtoms(pool.quoteReserve), 2)} / ${formatZecAtoms(gate.thresholdAtoms)} ZEC` : curve === 'curve-complete' ? 'Curve complete' : graduation ? 'DAMM v2 · liquidity locked' : 'Liquidity locked'}
        />
      </div>
      <div className="zk-chart-toolbar">
        <div className="zk-intervals" role="group" aria-label="Candle interval" data-testid="chart-intervals">
          {CANDLE_INTERVALS.map((i) => (
            <button key={i.id} className="zk-btn-sm" data-testid={`chart-interval-${i.id}`} aria-pressed={interval === i.id} onClick={() => setInterval(i.id)}>
              {i.id}
            </button>
          ))}
        </div>
        <div className="zk-intervals" role="group" aria-label="Chart value" data-testid="chart-display">
          <button className="zk-btn-sm" data-testid="chart-display-price" aria-pressed={display === 'price'} onClick={() => setDisplay('price')}>
            Price
          </button>
          <button className="zk-btn-sm" data-testid="chart-display-fdv" aria-pressed={display === 'fdv'} onClick={() => setDisplay('fdv')}>
            FDV
          </button>
        </div>
        <div className="zk-intervals" role="group" aria-label="Market unit" data-testid="chart-unit">
          <button className="zk-btn-sm" data-testid="chart-unit-usd" aria-pressed={showUsd} disabled={!usdAvailable} title={usdAvailable ? 'Show USD using the ZEC price from the Orca ZEC/USDC pool' : usdNote} onClick={() => setUnit('usd')}>
            USD
          </button>
          <button className="zk-btn-sm" data-testid="chart-unit-zec" aria-pressed={!showUsd} onClick={() => setUnit('zec')}>
            ZEC
          </button>
        </div>
        <div className="zk-intervals">
          <button className="zk-btn-sm" data-testid="chart-volume-toggle" aria-pressed={showVolume} onClick={() => setShowVolume(!showVolume)}>
            Volume
          </button>
          <button className="zk-btn-sm" data-testid="chart-reset" onClick={resetView}>
            Reset view
          </button>
        </div>
      </div>
      <div className="zk-chart-statusrow" data-testid="chart-statusrow">
        {lifecycle !== null && (lifecycle.phase === 'graduated' || lifecycle.phase === 'migration-pending') && (
          <span className="zk-chart-phase" data-testid="chart-phase">
            {lifecycle.phase === 'migration-pending'
              ? 'Bonding curve complete · migrating'
              : graduation
                ? `Bonding curve → graduated ${chartTime(Number(graduation.atSeconds), false)} → Meteora DAMM v2`
                : 'Bonding-curve history · DAMM v2 market loads once the graduation verifies'}
          </span>
        )}
        <div className="zk-fresh" data-testid="market-status" data-tone={status.tone} data-stale={isMarketStale(state, now * 1000) ? 'true' : 'false'}>
          <span className={`zk-dot${status.tone === 'warn' ? ' zk-dot-bad' : status.tone === 'muted' ? ' zk-dot-busy' : ''}`} aria-hidden="true" />
          <span data-testid="market-status-text">{status.text}</span>
          <span className="zk-muted" data-testid="market-updated">{state.lastSuccessAt === null ? '' : `· updated ${formatAgo(state.lastSuccessAt, now)}`}</span>
        </div>
        {state.error && showMarketError(state, now * 1000) && (
          <p className="zk-small zk-fresh-error" role="status" data-testid="market-error" title={state.error}>
            Market data could not be updated: {readableError(state.error)}
            {state.historyLoaded ? ' (showing the last good data)' : ''}
          </p>
        )}
      </div>
      <div className="zk-chart-frame">
      <div
        ref={container}
        className="zk-chart-box"
        role="img"
        aria-label={`Candlestick chart of ${display === 'price' ? 'price in wrapped ZEC per token' : 'FDV in wrapped ZEC'}, ${interval} candles, ${candles.length} candles from real swaps${graduation ? `, graduated to Meteora DAMM v2 at ${chartTime(Number(graduation.atSeconds), true)}` : ''}`}
        data-testid="price-chart"
        data-interval={interval}
        data-display={display}
        data-unit={showUsd ? 'usd' : 'zec'}
        data-volume={showVolume ? 'shown' : 'hidden'}
        data-candles={candles.length}
        data-slots={slots.length}
        data-last-open={last?.openSqrtPrice.toString() ?? ''}
        data-last-high={last?.highSqrtPrice.toString() ?? ''}
        data-last-low={last?.lowSqrtPrice.toString() ?? ''}
        data-last-close={last?.closeSqrtPrice.toString() ?? ''}
        data-last-volume={last?.volumeZecAtoms.toString() ?? ''}
      />
      {gradLine !== null && graduation && gradLine.where === 'in' && (
        <div
          className="zk-grad-line"
          aria-hidden="true"
          data-testid="chart-graduation-line"
          data-x={Math.round(gradLine.x)}
          style={{ left: gradLine.x + 1, height: gradLine.paneHeight }}
          title={`Graduated to Meteora DAMM v2 at ${chartTime(Number(graduation.atSeconds), true)}`}
        >
          <span className="zk-grad-label" data-flip={gradLine.x > gradLine.paneWidth - 170 ? 'true' : 'false'}>
            Graduated → DAMM v2
          </span>
        </div>
      )}
      {gradLine !== null && graduation && gradLine.where !== 'in' && (
        <button
          type="button"
          className="zk-grad-jump zk-btn-sm"
          data-testid="chart-graduation-jump"
          data-where={gradLine.where}
          style={gradLine.where === 'left' ? { left: 9 } : { left: gradLine.paneWidth - 7, transform: 'translateX(-100%)' }}
          title={`Scroll the chart to the graduation at ${chartTime(Number(graduation.atSeconds), true)}`}
          onClick={showGraduation}
        >
          {gradLine.where === 'left' ? '← Show graduation' : 'Show graduation →'}
        </button>
      )}
      </div>
      <p className="zk-small zk-muted" data-testid="chart-history" data-dammcomplete={dammComplete === null ? '' : String(dammComplete)}>
        {chartHistorySummary({ loaded: state.historyLoaded, complete: state.complete, graduated: graduation !== null, dammComplete, trades: state.trades.length, dbcTrades: dbcTradeCount, dammTrades: dammTradeCount })}
      </p>
      {state.historyLoaded && state.trades.length === 0 && (
        <p className="zk-muted zk-small" data-testid="chart-empty">
          {state.complete ? 'No trades yet. The chart starts with the first swap.' : 'No trades are available in the loaded history.'}
        </p>
      )}
      {state.canLoadOlder && (
        <button className="zk-btn-sm" data-testid="chart-load-older" disabled={state.loadingOlder} onClick={() => void feed.loadOlder()}>
          {state.loadingOlder ? 'Loading earlier trades…' : 'Load earlier trades'}
        </button>
      )}
      <details className="zk-small zk-muted zk-chart-about" data-testid="chart-about">
        <summary>About this chart</summary>
        <dl>
          <dt>History</dt>
          <dd>
            {lifecycle !== null && (lifecycle.phase === 'migration-pending' || lifecycle.phase === 'graduated') && (
              <p data-testid="chart-lifecycle" data-phase={lifecycle.phase} data-continued={graduation ? 'true' : 'false'}>
                {lifecycle.phase === 'migration-pending'
                  ? `Bonding-curve trading ended${lifecycle.dbc.finishCurveTimestamp !== null ? ` at ${chartTime(Number(lifecycle.dbc.finishCurveTimestamp), true)}` : ''}. The chart continues with the Meteora DAMM v2 market once the migration lands and verifies.`
                  : graduation
                    ? `One timeline: the bonding curve (Meteora DBC) until the graduation marker at ${chartTime(Number(graduation.atSeconds), true)}, then the token’s Meteora DAMM v2 pool. ${transitionText(state.lastDbcSqrtPrice ?? null, graduation.dammInitialSqrtPrice)}`
                    : 'The token migrated to Meteora DAMM v2. The post-graduation market appears here once the graduation verifies; until then this is the bonding-curve history.'}
              </p>
            )}
            <p data-testid="chart-coverage">
              {state.complete
                ? graduation
                  ? `The loaded history reaches back to launch: ${dbcTradeCount} bonding-curve trades (checked against the curve’s reserve on chain) and ${dammTradeCount} DAMM v2 trades since the verified migration.`
                  : `The loaded history reaches back to launch (${state.trades.length} trades), checked against the pool’s reserve on chain.`
                : (state.historyNote ?? (state.historyLoaded ? `Candles start after ${state.historyStartsAfter !== null ? chartTime(Number(state.historyStartsAfter), true) : 'the oldest loaded trade'}; older trades are not loaded.` : 'Loading the trade history…'))}
            </p>
            <p data-testid="chart-history-limit">
              Recent trades load first. “Load earlier trades” reads older history on request and extends the chart back. One page visit keeps at most {MAX_FEED_TRADES.toLocaleString('en-US')} trades per market{graduation ? ' (bonding curve and DAMM v2 each)' : ''} (a memory limit); older trades beyond that are not loaded on this visit. Every trade stays on Solana.
            </p>
          </dd>
          <dt>Candles</dt>
          <dd>
            <p>
              Built from swap events in confirmed Solana transactions: Meteora DBC bonding-curve swaps{graduation ? ', then Meteora DAMM v2 swaps after graduation' : ''}. Each candle opens at the pool price before its
              first swap and is green when it closes higher, red when lower; intervals without trades have no candle.
            </p>
            <p data-testid="market-last-candle">
              Current {interval} candle: {current.partial ? '≥ ' : ''}
              {current.trades} {current.trades === 1 ? 'trade' : 'trades'}, {compactDecimal(formatTokenAmount(current.volumeZecAtoms, WRAPPED_ZEC_DECIMALS), 4)} ZEC since{' '}
              {candleTime(Number(current.start), seconds)}
              {current.partial ? ' (earlier trades not loaded)' : ''}.
            </p>
          </dd>
          <dt>Prices</dt>
          <dd>
            <p data-testid="market-usd-note">
              {usd.ok
                ? `USD uses the ZEC price from the Orca ZEC/USDC pool, last trade read from Solana (${usd.status === 'stale-grace' ? `older price, still used, ${usd.ageSeconds.toString()} s old` : usd.status}) at finalized slot ${usd.contextSlot.toString()}. The market itself is quoted in wrapped ZEC.`
                : `USD unavailable: ${usdNote}`}
            </p>
            <p data-testid="chart-fdv-note">FDV = price × 1,000,000,000 tokens (fixed total supply); it is not a market cap.</p>
          </dd>
          <dt>Navigate</dt>
          <dd>
            <p data-testid="chart-interaction-hint">
              Scroll or pinch to zoom time, drag to move, drag the price scale to stretch prices, double-click a scale to reset. Reset view shows the whole loaded history again.
            </p>
          </dd>
        </dl>
      </details>
    </section>
  );
}

const plural = (n: number, word: string) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;

export function chartHistorySummary(h: Readonly<{ loaded: boolean; complete: boolean; graduated: boolean; dammComplete: boolean | null; trades: number; dbcTrades: number; dammTrades: number }>): string {
  if (!h.loaded) return 'Loading trade history…';
  if (h.graduated) {
    const parts = [plural(h.dammTrades, 'post-grad trade')];
    if (h.dammComplete === false) parts.push('older trades not loaded');
    else {
      parts.push(plural(h.dbcTrades, 'bonding trade'));
      if (!h.complete) parts.push('older trades not loaded');
    }
    return `Loaded history: ${[...parts, 'Graduation verified'].join(' · ')}`;
  }
  return h.complete ? `Loaded history: ${plural(h.trades, 'trade')} since launch` : `Loaded history: ${plural(h.trades, 'most recent trade')} · older trades not loaded`;
}

export function transitionText(lastDbcSqrt: bigint | null, dammStartSqrt: bigint | null): string {
  if (lastDbcSqrt === null || dammStartSqrt === null) return 'The DAMM v2 candles open at the pool’s own starting price.';
  if (lastDbcSqrt === dammStartSqrt) return `The DAMM v2 pool started exactly at the final curve price (${formatCompactPrice(zecPerTokenFromSqrt(dammStartSqrt))} ZEC).`;
  const before = zecPerTokenFromSqrt(lastDbcSqrt);
  const after = zecPerTokenFromSqrt(dammStartSqrt);
  const diffBps = before === 0n ? 0n : ((after - before) * 10_000n) / before;
  return `The DAMM v2 pool started at ${formatCompactPrice(after)} ZEC; the final curve price was ${formatCompactPrice(before)} ZEC (${diffBps < 0n ? '-' : '+'}${formatBps(diffBps < 0n ? -diffBps : diffBps)}). The jump is real and shown as is.`;
}

export function ExactMarketValues({ pool }: { pool: LivePoolState }) {
  const price = zecPerTokenFromSqrt(pool.sqrtPrice);
  const fdv = fdvZecFromSqrt(pool.sqrtPrice);
  return (
    <Collapsible title="Exact market values" testId="market-exact">
      <KeyValues
        items={[
          ['Price (wrapped ZEC per token)', <code data-testid="market-exact-price">{formatPrice(price, PRICE_DECIMALS)}</code>],
          ['FDV (wrapped ZEC)', <code>{formatPrice(fdv, PRICE_DECIMALS)}</code>],
          ['Curve sqrt price (Q64.64)', <code>{pool.sqrtPrice.toString()}</code>],
          ['Curve reserve (raw wrapped ZEC units)', <code>{pool.quoteReserve.toString()}</code>],
          ['Observed at', `confirmed slot ${pool.slot.toString()}`],
        ]}
      />
    </Collapsible>
  );
}
