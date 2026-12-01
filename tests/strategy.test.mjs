import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createStrategy } from '../strategy.ts';
import { replay, helloFor, buyFill, sellFill, value } from '../tools/replay.mjs';

function syntheticBars(change = 0) {
  return Array.from({ length: 240 }, (_, index) => {
    const price = String(Math.floor(6_000_000_000 * (1 + change) ** index));
    return { t: 1_800_000_060_000 + index * 60_000, o: price, h: price, l: price, c: price,
      v: null, o_depth: ['800000000000'], c_depth: ['800000000000'] };
  });
}

test('integer impact and rounding: round trip charges fee, slippage and depth', () => {
  const purchase = buyFill(100_000_000n, 6_000_000_000n, 800_000_000_000n);
  const sale = sellFill(purchase.qty, 6_000_000_000n, 800_000_000_000n);
  assert.ok(purchase.price > 6_000_000_000n);
  assert.ok(sale.price < 6_000_000_000n);
  assert.ok(sale.proceeds < 100_000_000n);
  assert.ok(value(purchase.qty, purchase.price) <= 99_960_000n);
});

test('flat unseen window meets guardrail without relying on a final flatten', () => {
  const bars = syntheticBars();
  const result = replay(bars, createStrategy());
  assert.ok(result.trades >= 20);
  assert.ok(result.pnl < 0);
  assert.ok(result.maxDrawdown < 0.02);
  assert.equal(result.fills.at(-1).side, 'sell');
  assert.equal(JSON.parse(result.trace.at(-1)).orders.length, 0);
  assert.equal(result.action_sha256, replay(bars, createStrategy()).action_sha256);
});

test('causal orders do not change when only future bars change', () => {
  const original = syntheticBars();
  const altered = original.map((bar, index) => index < 100 ? bar : { ...bar,
    o: '6010000000', h: '6010000000', l: '6010000000', c: '6010000000' });
  const first = replay(original, createStrategy());
  const second = replay(altered, createStrategy());
  assert.deepEqual(first.trace.slice(0, 100), second.trace.slice(0, 100));
});

test('drawdown breaker reduces persistent downtrend risk and maintains pace', () => {
  const result = replay(syntheticBars(-0.001), createStrategy());
  assert.ok(result.trades >= 20);
  assert.ok(result.maxDrawdown < 0.15);
});

test('NDJSON entrypoint handles hello, every batch, then done with output directory unset', () => {
  const bars = syntheticBars();
  const messages = [helloFor(bars)];
  const delegate = createStrategy();
  let lastAccount;
  replay(bars, { onHello: state => delegate.onHello?.(state), onBatch(state, batch) {
    messages.push(batch); lastAccount = batch.account;
    return delegate.onBatch(state, batch);
  } });
  messages.push({ type: 'done', seq: bars.length, reason: 'end_of_data', account: lastAccount });
  const environment = { PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C' };
  const result = spawnSync(process.execPath, ['--permission', `--allow-fs-read=${process.cwd()}`, 'main.ts'], {
    cwd: process.cwd(), env: environment, input: messages.map(JSON.stringify).join('\n') + '\n', encoding: 'utf8', timeout: 10000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  const replies = result.stdout.trim().split('\n').map(JSON.parse);
  assert.equal(replies.length, 240);
  for (const [index, reply] of replies.entries()) {
    assert.equal(reply.type, 'reply'); assert.equal(reply.seq, index); assert.ok(reply.orders.length <= 1);
  }
});
