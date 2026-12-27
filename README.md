# Hourly Solana trading bot (Dec 26): buy the dip, bank it

[![make.fun · u-anhtan7d123-hourly-solana-trading-bb48c7e2](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/Jihuayz/hourly-solana-trading-dec26/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/Jihuayz/hourly-solana-trading-dec26/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)

A deterministic TypeScript paper-trading bot for hourly Solana bars (FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH, WIF), ranked by net PnL against the buy-and-hold baseline. It buys statistically oversold dips (z-score below -1.1 against the 24-bar mean, RSI under 38) only inside an uptrend, banks +4%, cuts -7%, and gives up on a dip after 18 bars; in a broadly rising tape with no dips it holds a two-name momentum core instead of cash. Paper money only. `vendor/makefun-bars.ts` is the kit SDK, copied unchanged; the strategy is `main.ts`.

## Run

Requires Node 22+ (standard library only, no dependencies, no network):

```sh
node main.ts  # speaks the agent-fun/bars-replay/v1 protocol on stdin/stdout
```

## License

MIT — see [LICENSE](LICENSE).
