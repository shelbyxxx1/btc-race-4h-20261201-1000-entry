import { writeFileSync, mkdirSync } from 'node:fs';
import { createStrategy } from '../strategy.ts';
import { readBars, replay, summary } from './replay.mjs';

const kit = process.argv[2];
if (!kit) throw new Error('Usage: node tools/tune-race.mjs KIT');
const bars = readBars(kit);
const candidates = [];
for (const emaPeriod of [9, 17, 25]) {
  for (const dipBps of [9.7, 16.3, 24.7]) {
    for (const snapBps of [9.3, 17.1]) {
      for (const allocation of [0.78, 0.88]) {
        for (const clipUsdc of [105.7, 121.3]) {
          const parameters = { emaPeriod, dipBps, snapBps, allocation, clipUsdc,
            maxAllocation: 0.985, cooldown: 3, paceTarget: 23, timeStop: 47 };
          const result = replay(bars, createStrategy({ forceRace: true, horizon: bars.length, parameters }));
          candidates.push({ parameters, ...summary(result) });
        }
      }
    }
  }
}
candidates.sort((left, right) => right.pnl - left.pnl);
mkdirSync('.local', { recursive: true });
writeFileSync('.local/tuning.json', JSON.stringify(candidates, null, 2) + '\n');
console.log(JSON.stringify(candidates.slice(0, 12), null, 2));
for (const candidate of candidates.slice(0, 12)) {
  let worst = Infinity;
  let minimumTrades = Infinity;
  const sensitivities = [];
  for (const key of ['emaPeriod', 'dipBps', 'snapBps', 'allocation', 'clipUsdc', 'hardStopBps', 'trailBps', 'timeStop', 'cooldown', 'paceTarget', 'ddBrake']) {
    for (const factor of [0.8, 1.2]) {
      const config = { ...candidate.parameters };
      const original = config[key];
      if (original === undefined) continue;
      config[key] = key === 'allocation' ? Math.min(0.95, original * factor) : original * factor;
      const result = replay(bars, createStrategy({ forceRace: true, horizon: bars.length, parameters: config }));
      worst = Math.min(worst, result.pnl);
      sensitivities.push([key, factor, result.pnl, result.trades]);
    }
  }
  const windows = [];
  for (let start = 0; start + 240 <= bars.length; start += 60) {
    const result = replay(bars.slice(start, start + 240), createStrategy({ forceRace: true, horizon: 240, parameters: candidate.parameters }));
    minimumTrades = Math.min(minimumTrades, result.trades);
    windows.push([start, result.pnl, result.trades, result.maxDrawdown]);
  }
  console.log('ROBUSTNESS', JSON.stringify({ parameters: candidate.parameters, pnl: candidate.pnl, worst, minimumTrades, sensitivities, windows }));
}
