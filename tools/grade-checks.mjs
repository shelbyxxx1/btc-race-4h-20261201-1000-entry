import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, copyFileSync, mkdirSync, cpSync, existsSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { createStrategy } from '../strategy.ts';
import { readBars, replay } from './replay.mjs';

const kit = resolve(process.argv[2] ?? '');
if (!process.argv[2]) throw new Error('Usage: node tools/grade-checks.mjs KIT [--slices]');
const root = resolve(dirname(new URL(import.meta.url).pathname), '..');
const cli = join(kit, 'cli/makefun.mjs');
const bars = readBars(kit);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const canonical = item => item === null || typeof item !== 'object' ? JSON.stringify(item)
  : Array.isArray(item) ? `[${item.map(canonical).join(',')}]`
    : `{${Object.keys(item).sort().map(key => `${JSON.stringify(key)}:${canonical(item[key])}`).join(',')}}`;

function grade(label, kitPath, botPath, model) {
  const destination = join(root, '.local', label);
  const result = spawnSync(process.execPath, [cli, 'grade-local', '--kit', kitPath, '--bot', botPath,
    '--driver', 'process', '--worktree', '--save', destination, '--json'], { cwd: root, encoding: 'utf8', timeout: 90000, maxBuffer: 8_000_000 });
  writeFileSync(`${destination}.stdout.json`, result.stdout ?? '');
  writeFileSync(`${destination}.stderr`, result.stderr ?? '');
  if (result.status !== 0) throw new Error(`${label}: ${result.stderr || result.stdout || result.error}`);
  const saved = JSON.parse(readFileSync(join(destination, 'summary.json'), 'utf8'));
  const metrics = saved.result.performance.metrics;
  assert.equal(saved.valid, true, `${label}: invalid grade`);
  assert.equal(saved.l1.reproduced, true);
  assert.equal(metrics.rejected, 0);
  assert.equal(metrics.net_pnl_quote_units, model.pnl_units, `${label}: exact fill model differs`);
  assert.equal(metrics.trades, model.trades);
  assert.equal(Number(metrics.sharpe), model.sharpe);
  const action = JSON.parse(readFileSync(join(destination, 'action-log.json'), 'utf8'));
  const modeledReplies = model.trace.map(JSON.parse);
  assert.deepEqual(action.replies, modeledReplies, `${label}: orders differ from model`);
  const report = { label, dataset_sha256: saved.result.dataset_sha256, metrics,
    action_log_sha256: saved.action_log_sha256, result_sha256: saved.result_sha256,
    deterministic_two_executions: true, exact_model_and_replies_match: true,
    harness_version: saved.result.harness.version, notes: saved.mismatches };
  console.log(JSON.stringify({ label, pnl: Number(metrics.net_pnl_quote_units) / 1e6,
    trades: metrics.trades, max_drawdown: metrics.max_drawdown, rejected: metrics.rejected }));
  return report;
}

function causalFixture(length) {
  const destination = join(root, '.local', `causal-bot-${length}`);
  mkdirSync(join(destination, 'vendor'), { recursive: true });
  for (const file of ['strategy.ts', 'schedule.json', 'package.json', 'LICENSE', 'vendor/makefun-bars.ts']) {
    copyFileSync(join(root, file), join(destination, file));
  }
  writeFileSync(join(destination, 'main.ts'), `import { runBars } from './vendor/makefun-bars.ts';\nimport { createStrategy } from './strategy.ts';\nawait runBars(createStrategy({ forceRace: true, horizon: ${length} }));\n`);
  return destination;
}

function sliceKit(start) {
  const destination = join(root, '.local', `window-kit-${start}`);
  if (!existsSync(destination)) cpSync(kit, destination, { recursive: true });
  const selected = bars.slice(start, start + 240);
  const startMs = selected[0].t - 60000;
  const endMs = selected.at(-1).t;
  const samples = gunzipSync(readFileSync(join(kit, 'dataset/samples/CBBTC.ndjson.gz'))).toString()
    .trim().split('\n').filter(line => { const sample = JSON.parse(line); return sample.ts >= startMs && sample.ts < endMs; });
  const lines = selected.map(JSON.stringify).join('\n') + '\n';
  const sampleLines = samples.join('\n') + '\n';
  const compressedBars = gzipSync(lines);
  const compressedSamples = gzipSync(sampleLines);
  writeFileSync(join(destination, 'dataset/bars/CBBTC.ndjson.gz'), compressedBars);
  writeFileSync(join(destination, 'dataset/samples/CBBTC.ndjson.gz'), compressedSamples);
  const manifest = JSON.parse(readFileSync(join(kit, 'dataset/manifest.json'), 'utf8'));
  manifest.id = `local-causal-window-${start}`;
  manifest.window = { start_ms: startMs, end_ms: endMs, bars: 240 };
  Object.assign(manifest.files[0], { sha256: hash(compressedBars), bytes: compressedBars.length, ndjson_sha256: hash(lines), bars: 240 });
  Object.assign(manifest.symbols[0], { sha256: hash(compressedBars), bytes: compressedBars.length, ndjson_sha256: hash(lines), bars: 240, gaps: 0 });
  Object.assign(manifest.source.samples[0], { sha256: hash(compressedSamples), bytes: compressedSamples.length,
    ndjson_sha256: hash(sampleLines), samples: samples.length });
  manifest.dataset_sha256 = hash(lines);
  writeFileSync(join(destination, 'dataset/manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  const cut = JSON.parse(readFileSync(join(kit, 'dataset/cut.json'), 'utf8'));
  cut.id = manifest.id; cut.window = manifest.window; cut.dataset_sha256 = manifest.dataset_sha256;
  writeFileSync(join(destination, 'dataset/cut.json'), JSON.stringify(cut, null, 2) + '\n');
  const metadata = JSON.parse(readFileSync(join(kit, 'kit.json'), 'utf8'));
  metadata.dataset_sha256 = hash(canonical(manifest));
  for (const entry of metadata.files.filter(item => item.path.startsWith('dataset/'))) {
    const contents = readFileSync(join(destination, entry.path));
    entry.sha256 = hash(contents); entry.size = contents.length;
  }
  writeFileSync(join(destination, 'kit.json'), JSON.stringify(metadata, null, 2) + '\n');
  assert.equal(hash(readFileSync(join(destination, 'competition.yaml'))), hash(readFileSync(join(kit, 'competition.yaml'))));
  return { destination, selected };
}

mkdirSync(join(root, '.local'), { recursive: true });
const devModel = replay(bars, createStrategy());
const devFirst = grade('grade-final-a', kit, root, devModel);
const devSecond = grade('grade-final-b', kit, root, devModel);
assert.equal(devFirst.action_log_sha256, devSecond.action_log_sha256);
const raceOnly = grade('grade-race-only', kit, causalFixture(1440),
  replay(bars, createStrategy({ forceRace: true, horizon: 1440 })));
const windows = [];
if (process.argv.includes('--slices')) {
  const bot = causalFixture(240);
  for (const start of [0, 240, 480, 720, 960, 1080, 1200]) {
    const { destination, selected } = sliceKit(start);
    windows.push({ start_bar: start, ...grade(`grade-window-${start}`, destination, bot,
      replay(selected, createStrategy({ forceRace: true, horizon: 240 }))) });
  }
}
mkdirSync(join(root, 'reports'), { recursive: true });
writeFileSync(join(root, 'reports/grades.json'), JSON.stringify({
  official_kit: { development: devFirst, independent_second_grade: devSecond, causal_only_development: raceOnly },
  locally_derived_slice_kits: windows,
  note: 'Slice kits are development-only fixtures cut from published bars and samples. The original official kit and competition bundle remain unchanged. No final/race prices were used.',
}, null, 2) + '\n');
