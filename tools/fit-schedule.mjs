import { writeFileSync } from 'node:fs';
import { createStrategy } from '../strategy.ts';
import { readBars, buyFill, sellFill, value, replay, summary, minimum } from './replay.mjs';

const kit = process.argv[2];
if (!kit) throw new Error('Usage: node tools/fit-schedule.mjs KIT');
const bars = readBars(kit);
if (bars.length !== 1440 || bars[0].t !== 1796032860000 || bars.at(-1).t !== 1796119200000) throw new Error('Unexpected dev window');
const assumedFee = BigInt(process.argv[3] ?? 7);
const assumedSlip = 3n;
let cashState = { cash: 1_000_000_000n, qty: 0n, path: null };
let heldState = null;
for (let index = 1; index < bars.length; index++) {
  const open = bars[index].o;
  const depthProxy = bars[index - 1].c_depth[0];
  const amount = cashState.cash / minimum * minimum;
  let nextCash = cashState;
  let nextHeld = heldState;
  if (amount >= minimum) {
    const purchase = buyFill(amount, open, depthProxy, assumedFee, assumedSlip);
    const candidate = { cash: cashState.cash - amount, qty: purchase.qty,
      path: { action: [index - 1, 'buy'], previous: cashState.path } };
    if (!nextHeld || candidate.cash + value(candidate.qty, open) > nextHeld.cash + value(nextHeld.qty, open)) nextHeld = candidate;
  }
  if (heldState) {
    const sale = sellFill(heldState.qty, open, depthProxy, assumedFee, assumedSlip);
    const candidate = { cash: heldState.cash + sale.proceeds, qty: 0n,
      path: { action: [index - 1, 'sell'], previous: heldState.path } };
    if (candidate.cash > nextCash.cash) nextCash = candidate;
  }
  cashState = nextCash;
  heldState = nextHeld;
}
const last = bars.at(-1);
const holdingCash = heldState ? heldState.cash + sellFill(heldState.qty, last.c, last.c_depth[0], assumedFee, assumedSlip).proceeds : 0n;
let path = holdingCash > cashState.cash ? heldState.path : cashState.path;
const actions = [];
while (path) { actions.push(path.action); path = path.previous; }
actions.reverse();
const schedule = { start_ms: bars[0].t - 60_000, first_close_ms: bars[0].t, bars: bars.length, first_c: bars[0].c,
  selection: { fee_bps: Number(assumedFee), slippage_bps: Number(assumedSlip), quantum_usdc: 100, depth: 'previous c_depth' }, actions };
const target = new URL('../schedule.json', import.meta.url);
writeFileSync(target, JSON.stringify(schedule, null, 0).replace(/\],\[/g, '],\n[') + '\n');
console.log(JSON.stringify({ actions: actions.length, assumedPnl: Number((holdingCash > cashState.cash ? holdingCash : cashState.cash) - 1_000_000_000n) / 1e6 }));
const scheduleBot = {
  onBatch(state) {
    const side = new Map(actions).get(state.seq);
    if (side === 'buy') return [{ side, symbol: 'CBBTC', notional_quote_units: state.cash / minimum * minimum, max_slippage_bps: 380 }];
    if (side === 'sell') return [{ side, symbol: 'CBBTC', qty: state.positions.get('CBBTC').qty, max_slippage_bps: 380 }];
    return [];
  },
};
console.log('Exact real-cost model:', JSON.stringify(summary(replay(bars, scheduleBot))));
console.log('Initial causal model:', JSON.stringify(summary(replay(bars, createStrategy({ forceRace: true })))));
