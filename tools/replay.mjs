import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { BarsState } from '../vendor/makefun-bars.ts';

export const unit = 1_000_000n;
export const minimum = 100n * unit;
const denominator = 10_000_000n;
export const value = (qty, price) => qty * BigInt(price) / denominator;

function perBarSharpe(marks) {
  const scale = 1_000_000_000n;
  const returns = marks.slice(1).map((mark, index) => (BigInt(mark) - BigInt(marks[index])) * scale / BigInt(marks[index]));
  const count = BigInt(returns.length);
  const total = returns.reduce((sum, item) => sum + item, 0n);
  const squares = returns.reduce((sum, item) => sum + item * item, 0n);
  const variance = (count * squares - total * total) * scale * scale / (count * (count - 1n));
  if (variance === 0n) return null;
  let root = variance;
  let next = (root + 1n) / 2n;
  while (next < root) { root = next; next = (root + variance / root) / 2n; }
  return Number(total * scale * scale / (count * root)) / 1e9;
}

export function buyFill(amount, open, depth, feeBps = 4n, slipBps = 2n) {
  const spend = amount * (10_000n - feeBps) / 10_000n;
  const price = BigInt(open) * (10_000n + slipBps) * (BigInt(depth) + spend) / (10_000n * BigInt(depth));
  const qty = spend * denominator / price;
  return { qty, price, fee: amount - spend, notional: amount };
}

export function sellFill(qty, open, depth, feeBps = 4n, slipBps = 2n) {
  const worth = value(qty, open);
  const price = BigInt(open) * (10_000n - slipBps) * BigInt(depth) / (10_000n * (BigInt(depth) + worth));
  const gross = value(qty, price);
  const proceeds = gross * (10_000n - feeBps) / 10_000n;
  return { proceeds, price, fee: gross - proceeds, notional: gross };
}

export function readBars(kit) {
  return gunzipSync(readFileSync(`${kit}/dataset/bars/CBBTC.ndjson.gz`)).toString().trim().split('\n').map(JSON.parse);
}

export function helloFor(bars) {
  return {
    type: 'hello', protocol: 'agent-fun/bars-replay/v1', seed: '917031',
    symbols: [{ symbol: 'CBBTC', mint: 'cbbtcf3aa214zXHbiAZQwf4122FBYbraNdFqgw4iMij', price_scale: 5, qty_scale: 8 }],
    capital: { quote: 'USDC', quote_scale: 6, quote_units: '1000000000' },
    bar_interval: '1m', first_close_ms: bars[0].t,
    caps: { max_open_positions: 1, max_orders_per_bar: 16, max_weight_bps: 10000, shorts: false, leverage: false },
    fees: { fee_bps: 4, slippage_bps: 2, min_notional_quote_units: '100000000' }, latency_bars: 1,
  };
}

export function replay(bars, bot, hello = helloFor(bars)) {
  const state = new BarsState(hello);
  bot.onHello?.(state);
  let cash = 1_000_000_000n;
  let qty = 0n;
  let cost = 0n;
  let fees = 0n;
  let trades = 0;
  let pending = [];
  let peak = Number(cash);
  let maxDrawdown = 0;
  const trace = [];
  const fills = [];
  const marks = [Number(cash)];
  const account = (price) => ({ cash_quote_units: String(cash), equity_quote_units: String(cash + value(qty, price)),
    positions: qty === 0n ? [] : [{ symbol: 'CBBTC', qty: String(qty), cost_quote_units: String(cost) }] });
  for (let index = 0; index < bars.length; index++) {
    const bar = bars[index];
    const received = [];
    if (pending.length > 1) throw new Error('The exact local simulator supports one order per bar.');
    for (const order of pending) {
      const buying = order.side === 'buy';
      const amount = BigInt(buying ? order.notional_quote_units : order.qty);
      const fill = buying ? buyFill(amount, bar.o, bar.o_depth[0]) : sellFill(amount, bar.o, bar.o_depth[0]);
      const reference = BigInt(bars[index - 1].c);
      const slip = BigInt(order.max_slippage_bps);
      if (buying ? fill.price * 10_000n > reference * (10_000n + slip) : fill.price * 10_000n < reference * (10_000n - slip)) {
        throw new Error(`max_slippage at ${index}`);
      }
      if (buying) {
        if (amount < minimum || amount > cash) throw new Error(`Invalid buy at ${index}`);
        cash -= amount; qty += fill.qty; cost += amount;
      } else {
        if (amount > qty || amount <= 0n || (amount < qty && value(amount, reference) < minimum)) throw new Error(`Invalid sell at ${index}`);
        cost -= cost * amount / qty; qty -= amount; cash += fill.proceeds;
      }
      fees += fill.fee; trades++;
      const report = { client_id: order.client_id, symbol: 'CBBTC', side: order.side, status: 'filled', reason: null,
        decided_bar: index - 1, fill_bar: index, price: String(fill.price), qty: String(buying ? fill.qty : amount),
        notional_quote_units: String(fill.notional), fee_quote_units: String(fill.fee) };
      received.push(report); fills.push(report);
    }
    const wire = { symbol: 'CBBTC', ...Object.fromEntries(['t', 'o', 'h', 'l', 'c', 'v', 'o_depth', 'c_depth'].map(key => [key, bar[key]])) };
    const batch = { type: 'batch', seq: index, t: bar.t, bars: [wire], fills: received, account: account(bar.c) };
    state.applyBatch(batch);
    const orders = state.toOrders(bot.onBatch(state, batch));
    if (orders.length && index === bars.length - 1) throw new Error('after_end');
    state.recordOrders(orders);
    trace.push(JSON.stringify({ type: 'reply', seq: index, orders }));
    pending = orders;
    const equity = Number(state.equity);
    marks.push(equity); peak = Math.max(peak, equity); maxDrawdown = Math.max(maxDrawdown, 1 - equity / peak);
  }
  if (qty > 0n) { const fill = sellFill(qty, bars.at(-1).c, bars.at(-1).c_depth[0]); cash += fill.proceeds; fees += fill.fee; }
  maxDrawdown = Math.max(maxDrawdown, 1 - Number(cash) / peak);
  marks.push(Number(cash));
  return { pnl: Number(cash - 1_000_000_000n) / 1e6, pnl_units: String(cash - 1_000_000_000n), trades, maxDrawdown,
    fees: Number(fees) / 1e6, sharpe: perBarSharpe(marks),
    action_sha256: createHash('sha256').update(trace.join('\n') + '\n').digest('hex'), trace, fills, marks };
}

export const summary = ({ trace, fills, marks, ...metrics }) => metrics;
