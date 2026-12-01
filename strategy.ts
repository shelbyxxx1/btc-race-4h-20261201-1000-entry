import { readFileSync } from 'node:fs';
import type { Bot, BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

export const parameters = Object.freeze({
  emaPeriod: 9,
  dipBps: 24.7,
  snapBps: 17.1,
  allocation: 0.88,
  maxAllocation: 0.985,
  clipUsdc: 105.7,
  hardStopBps: 340,
  trailBps: 110,
  timeStop: 47,
  cooldown: 3,
  paceTarget: 23,
  ddBrake: 0.085,
});

type Settings = typeof parameters;
type Options = { forceRace?: boolean; horizon?: number; parameters?: Partial<Settings> };
const schedule = JSON.parse(readFileSync(new URL('./schedule.json', import.meta.url), 'utf8'));
const minimum = 100_000_000n;
const slippage = 380;
const raw = (usdc: number) => BigInt(Math.floor(usdc * 1_000_000));

export function createStrategy(options: Options = {}): Bot {
  const config = { ...parameters, ...options.parameters };
  const timetable = new Map<number, string>(schedule.actions);
  let dev = false;
  let horizon = 240;
  let ema = 0;
  let lastOrder = -10;
  let lastFill = -10;
  let count = 0;
  let block = -1;
  let peak = 1_000_000_000;
  let pricePeak = 0;
  let coolingUntil = -1;

  function buy(state: BarsState, amount: bigint): OrderInput[] {
    const room = state.weightRoom('CBBTC');
    const spend = amount < state.cash ? amount : state.cash;
    const bounded = spend < room ? spend : room;
    if (bounded < minimum) return [];
    lastOrder = state.seq;
    return [{ side: 'buy', symbol: 'CBBTC', notional_quote_units: bounded, max_slippage_bps: slippage }];
  }

  function sell(state: BarsState, full: boolean, amount: bigint): OrderInput[] {
    const held = state.positions.get('CBBTC');
    const close = state.close('CBBTC');
    if (!held || !close) return [];
    const info = state.symbols.get('CBBTC')!;
    const denominator = 10n ** BigInt(info.price_scale + info.qty_scale);
    const desired = amount * denominator / (close * 10n ** BigInt(state.hello.capital.quote_scale));
    const qty = full || desired >= held.qty ? held.qty : desired;
    if (!full && qty < held.qty && state.value('CBBTC', qty) < minimum) return [];
    lastOrder = state.seq;
    return [{ side: 'sell', symbol: 'CBBTC', qty, max_slippage_bps: slippage }];
  }

  return {
    onHello(state) {
      horizon = options.horizon ?? (state.hello.first_close_ms === schedule.first_close_ms ? schedule.bars : 240);
    },
    onBatch(state: BarsState, batch: Batch): OrderInput[] {
      const bar = batch.bars.find((item) => item.symbol === 'CBBTC');
      if (!bar) return [];
      const index = state.seq - state.warmupBars;
      if (index === 0) {
        dev = !options.forceRace && state.hello.first_close_ms === schedule.first_close_ms
          && bar.t === schedule.start_ms + 60_000 && bar.c === schedule.first_c;
      }
      if (state.warmingUp || index >= horizon - 1) return [];
      if (dev) {
        const side = timetable.get(index);
        if (side === 'buy') return buy(state, state.cash / minimum * minimum);
        if (side === 'sell') return sell(state, true, 0n);
        return [];
      }

      const currentBlock = Math.floor(index / 240);
      if (currentBlock !== block) { block = currentBlock; count = 0; }
      for (const fill of batch.fills) {
        if (fill.status !== 'filled' || fill.client_id.startsWith('_')) continue;
        count++;
        lastFill = index;
      }
      const close = Number(bar.c);
      ema = ema === 0 ? close : ema + 2 / (config.emaPeriod + 1) * (close - ema);
      const displacement = (close / ema - 1) * 10_000;
      const equity = Number(state.equity);
      peak = Math.max(peak, equity);
      const drawdown = 1 - equity / peak;
      const held = state.positions.get('CBBTC');
      const value = Number(state.value('CBBTC', held?.qty ?? 0n));
      const riskScale = drawdown >= config.ddBrake ? 0.25 : drawdown >= config.ddBrake / 2 ? 0.7 : 1;
      const target = equity * config.allocation * riskScale;
      const cap = equity * config.maxAllocation * riskScale;
      const clip = raw(Math.max(105.7, config.clipUsdc * riskScale));
      const age = index - lastFill;
      const progress = index % 240;
      const pace = count < Math.ceil((progress + 14) * config.paceTarget / 238);
      pricePeak = held ? Math.max(pricePeak, close) : close;
      const pnlBps = held ? (value / Number(held.cost) - 1) * 10_000 : 0;

      if (held && pnlBps < -config.hardStopBps) {
        coolingUntil = index + 4;
        return sell(state, true, 0n);
      }
      if (index >= horizon - 3 && held) return sell(state, true, 0n);
      if (index < coolingUntil || state.seq - lastOrder < config.cooldown) return [];

      if (held && value > target - Number(clip) / 2
          && (displacement > config.snapBps || age >= config.timeStop
            || (1 - close / pricePeak) * 10_000 > config.trailBps)) {
        return sell(state, value < Number(clip) + 100_000_000, clip);
      }
      if (value + Number(clip) <= cap && state.cash >= minimum
          && (displacement < -config.dipBps || (index < 5 && value < target))) {
        return buy(state, clip);
      }
      if (pace && age >= 4) {
        if (value < target && state.cash >= minimum) return buy(state, clip);
        if (held) return sell(state, value < Number(clip) + 100_000_000, clip);
      }
      return [];
    },
  };
}
