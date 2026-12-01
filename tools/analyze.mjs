import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readBars } from './replay.mjs';

const kit = process.argv[2];
if (!kit) throw new Error('Usage: node tools/analyze.mjs KIT');
const bars = readBars(kit);
const cut = JSON.parse(readFileSync(`${kit}/dataset/cut.json`, 'utf8'));
const manifest = JSON.parse(readFileSync(`${kit}/dataset/manifest.json`, 'utf8'));
assert.equal(cut.window.start_ms, 1796032800000);
assert.equal(cut.window.bars, 1440);
assert.deepEqual(cut.window, manifest.window);
assert.equal(bars.length, 1440);
assert.equal(bars[0].t, cut.window.start_ms + 60000);
assert.equal(bars.at(-1).t, cut.window.end_ms);
assert.ok(bars.every(bar => bar.o_depth.length === 1 && bar.c_depth.length === 1));
const prices = bars.map(bar => Number(bar.c));
const returns = prices.slice(1).map((price, index) => (price / prices[index] - 1) * 10000);
const quantiles = values => {
  const ordered = [...values].sort((left, right) => left - right);
  return Object.fromEntries([0, 0.1, 0.25, 0.5, 0.75, 0.9, 0.95, 0.99, 1]
    .map(quantile => [quantile, ordered[Math.floor(quantile * (ordered.length - 1))]]));
};
let peak = prices[0];
let drawdown = 0;
for (const price of prices) { peak = Math.max(peak, price); drawdown = Math.max(drawdown, 1 - price / peak); }
let ema = prices[0];
const deviations = prices.map(price => { ema += 0.2 * (price - ema); return (price / ema - 1) * 10000; });
const hourly = Array.from({ length: 24 }, (_, hour) => {
  const block = returns.slice(hour * 60, hour * 60 + 59);
  return { hour, return_pct: (prices[hour * 60 + 59] / prices[hour * 60] - 1) * 100,
    rms_return_bps: Math.sqrt(block.reduce((sum, item) => sum + item * item, 0) / block.length) };
});
const windows = [];
for (let start = 0; start <= bars.length - 240; start++) {
  const block = returns.slice(start, start + 239);
  const selected = prices.slice(start, start + 240);
  windows.push({ start_bar: start, start_ms: bars[start].t - 60000, end_ms: bars[start + 239].t,
    rms_return_bps: Math.sqrt(block.reduce((sum, item) => sum + item * item, 0) / block.length),
    return_pct: (selected.at(-1) / selected[0] - 1) * 100,
    range_pct: (Math.max(...selected) / Math.min(...selected) - 1) * 100 });
}
const dips = [2, 5, 8, 12, 20].map(threshold => {
  const forward = [];
  for (let index = 1; index < bars.length - 7; index++) {
    if (returns[index - 1] < -threshold) forward.push((Number(bars[index + 7].o) / Number(bars[index + 1].o) - 1) * 10000);
  }
  return { dip_threshold_bps: threshold, observations: forward.length,
    delayed_six_bar_mean_return_bps: forward.reduce((sum, item) => sum + item, 0) / forward.length };
});
const result = { window: cut.window, first_close_ms: bars[0].t, bars: bars.length, gaps: manifest.symbols[0].gaps,
  first_close_usdc: prices[0] / 100000, last_close_usdc: prices.at(-1) / 100000,
  close_to_close_return_pct: (prices.at(-1) / prices[0] - 1) * 100, price_max_drawdown: drawdown,
  return_bps_quantiles: quantiles(returns), absolute_return_bps_quantiles: quantiles(returns.map(Math.abs)),
  depth_usdc_quantiles: quantiles(bars.map(bar => Number(bar.c_depth[0]) / 1e6)),
  ema9_deviation_bps_quantiles: quantiles(deviations), hourly, dips,
  flattest_all_start_bars: windows.sort((left, right) => left.rms_return_bps - right.rms_return_bps).slice(0, 5),
  flattest_hour_aligned: windows.filter(window => window.start_bar % 60 === 0)
    .sort((left, right) => left.rms_return_bps - right.rms_return_bps)[0],
  interpretation: 'Single dips have little six-bar forward edge before costs. Race mode therefore combines retained long inventory with selective dip/mean trims and a small minimum-notional pace layer; it is not a guaranteed profitable pure round-trip scalper.' };
mkdirSync('reports', { recursive: true });
writeFileSync('reports/data-analysis.json', JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result, null, 2));
