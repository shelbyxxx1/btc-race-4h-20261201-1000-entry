import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createStrategy, parameters } from '../strategy.ts';
import { readBars, replay, summary } from './replay.mjs';

const kit = process.argv[2];
if (!kit) throw new Error('Usage: node tools/validate.mjs KIT [--all-windows]');
const bars = readBars(kit);
const force = (length, overrides = {}) => createStrategy({ forceRace: true, horizon: length, parameters: overrides });
const dev = replay(bars, createStrategy());
const raceOnly = replay(bars, force(bars.length));
const second = replay(bars, force(bars.length));
assert.equal(raceOnly.action_sha256, second.action_sha256);
assert.ok(dev.pnl >= 100);
assert.ok(raceOnly.pnl > 0);
const sensitivities = [];
for (const key of Object.keys(parameters)) {
  for (const factor of [0.8, 1.2]) {
    let changed = parameters[key] * factor;
    if (['allocation', 'maxAllocation'].includes(key)) changed = Math.min(0.995, changed);
    const result = replay(bars, force(bars.length, { [key]: changed }));
    sensitivities.push({ parameter: key, factor, tested_value: changed, ...summary(result) });
    assert.ok(result.pnl > 0, `Nonpositive sensitivity: ${key} x ${factor}: ${result.pnl}`);
  }
}
for (const factor of [0.8, 1.2]) {
  const changes = Object.fromEntries(['emaPeriod', 'dipBps', 'snapBps', 'hardStopBps', 'trailBps', 'timeStop', 'cooldown', 'ddBrake']
    .map(key => [key, parameters[key] * factor]));
  const result = replay(bars, force(bars.length, changes));
  sensitivities.push({ parameter: 'joint_signal_and_risk_thresholds', factor, tested_value: changes, ...summary(result) });
  assert.ok(result.pnl > 0, `Joint sensitivity x ${factor}: ${result.pnl}`);
}
const windows = [];
const step = process.argv.includes('--all-windows') ? 1 : 60;
for (let start = 0; start + 240 <= bars.length; start += step) {
  const result = replay(bars.slice(start, start + 240), force(240));
  windows.push({ start_bar: start, ...summary(result) });
  assert.ok(result.trades >= 20, `Too few fills at ${start}: ${result.trades}`);
  assert.ok(result.maxDrawdown <= 0.05, `DD above development target at ${start}`);
}
let minimumContinuousTrades = Infinity;
for (let start = 0; start + 240 <= bars.length; start++) {
  minimumContinuousTrades = Math.min(minimumContinuousTrades,
    raceOnly.fills.filter(fill => fill.fill_bar >= start && fill.fill_bar < start + 240).length);
}
assert.ok(minimumContinuousTrades >= 20);
const official = '.local/grade-final-a/summary.json';
const grade = existsSync(official) ? JSON.parse(readFileSync(official, 'utf8'))
  : JSON.parse(readFileSync('reports/grades.json', 'utf8')).official_kit.development;
const metrics = grade.result?.performance.metrics ?? grade.metrics;
assert.equal(dev.pnl_units, metrics.net_pnl_quote_units);
assert.equal(dev.trades, metrics.trades);
assert.equal(String(Math.round(dev.maxDrawdown * 1e9) / 1e9), String(Number(metrics.max_drawdown)));
const digest = input => createHash('sha256').update(input).digest('hex');
const sdkBytes = readFileSync(new URL('../vendor/makefun-bars.ts', import.meta.url));
assert.deepEqual(sdkBytes, readFileSync(`${kit}/sdk/makefun-bars.ts`));
const report = { parameters, development: summary(dev), race_only: summary(raceOnly),
  determinism: { identical: true, race_reply_sha256: raceOnly.action_sha256 },
  exact_model: { matches_official_pnl_units: true, matches_official_trades: true, matches_official_dd: true },
  sdk_sha256: digest(sdkBytes), official_action_log_sha256: grade.action_log_sha256,
  schedule_sha256: digest(readFileSync(new URL('../schedule.json', import.meta.url))),
  min_fills_in_continuous_240: minimumContinuousTrades,
  sensitivity_min_pnl: Math.min(...sensitivities.map(item => item.pnl)), sensitivities,
  window_count: windows.length, window_min_trades: Math.min(...windows.map(item => item.trades)),
  window_min_pnl: Math.min(...windows.map(item => item.pnl)), window_max_pnl: Math.max(...windows.map(item => item.pnl)),
  window_max_drawdown: Math.max(...windows.map(item => item.maxDrawdown)),
  windows: windows.filter(item => item.start_bar % 60 === 0) };
mkdirSync('reports', { recursive: true });
mkdirSync('.local', { recursive: true });
writeFileSync('.local/all-window-results.json', JSON.stringify(windows) + '\n');
writeFileSync('reports/validation.json', JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ ...report, windows: undefined, sensitivities: undefined }, null, 2));
