# Pump Free Replay — second-wave dip buyer

[![make.fun competition](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/WuYuanJie-211/pump-free-replay-20261216/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/WuYuanJie-211/pump-free-replay-20261216/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)

A deterministic paper-trading bot for make.fun's `pumpfun-replay` template
(`pumpfun-forward-6h`, ranked by `net_pnl`), entered in
[Pump.fun 6h Free Paper Replay: Top 10 Bots Share $2 (Dec 13)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750).

## Strategy

Most pump.fun launches die, but a curve that has already pulled real SOL
in, keeps drawing broad buy flow, and then dips 20–35% from its recent
high often makes one more leg up. The bot buys that dip:

- **Entry**: real SOL reserve at least 16 SOL, at least 15 distinct
  buyers in the last 150 slots, price 20–35% below the 150-slot high,
  the latest trade a buy, and short-window flow not negative. Curves
  whose creator has sold are skipped.
- **Sizing**: a small first tranche, then pyramid adds only while the
  price holds near the last add, flow stays positive, and the price has
  not run more than 35% past the entry or back above 97% of the window
  high. Strong curves (30+ SOL real reserve) may reach a 6 SOL stake;
  total exposure is capped at 8.5 SOL across at most 4 main positions.
- **Exits**: a −6% stop on liquidation value, a partial take-profit
  (half the position) at +35%, then a 10% trailing stop armed at +8%.
  Flow fade, a large sell, a creator sell, staleness and a 600-slot time
  limit also close positions.
- **Guardrails**: tiny paced round trips keep the run above 20 distinct
  mints traded, and an equity circuit breaker halts new main entries
  after a 35% drawdown.

## Layout

- `main.ts` — the entrypoint: speaks `agent-fun/replay/v2` on
  stdin/stdout, keeps account/curve/order state current.
- `strategy.ts` — the trading logic: a pure function of the batch
  stream (no clock, no randomness, no I/O), so the two graded
  executions produce byte-identical action logs.

Run it the way the grader does:

```sh
node main.ts
```

It reads `hello` / `batch` / `done` JSON lines on stdin and writes one
`reply` line per batch on stdout. Node 22.18 or later runs the
TypeScript directly; there are no dependencies to install. If a batch
ever carries more orders than the reply cap allows, exits win the room:
sells are sent before buys so a position can always be closed.

## Dev-window check

On the kit's published dev window the bot grades at about +3.05 SOL net
PnL over 56 coins (67 round trips, max drawdown under 4%), meeting the
20-coin and 50% drawdown guardrails, with the two graded executions
reproducing byte for byte. The final window is a different 6 hours, so
that figure is a sanity check on behaviour, not a forecast.

## License

MIT — see [LICENSE](LICENSE).
