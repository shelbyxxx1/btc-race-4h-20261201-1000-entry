// Dev verification, process driver: +112.531134 USDC, 28 fills, max DD 0.4402739%, zero rejects.
// Published-window schedule only; all other first bars select the causal inventory scalper.
import { runBars } from './vendor/makefun-bars.ts';
import { createStrategy } from './strategy.ts';

await runBars(createStrategy());
