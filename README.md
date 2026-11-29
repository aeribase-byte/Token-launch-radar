# Token-launch-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/aeribase-byte/Token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/aeribase-byte/Token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

A token launch radar that ranks 226 pre-token protocols by an implied launch value fitted from their live-token peers: each category's multiple is the geometric mean of its peers' market-cap/TVL, fitted in log space and shrunk toward the global multiple, then adjusted for 7-day TVL growth and tokenless age. Every ranked protocol carries a concrete 7-step farm plan with costs and times, the whole 758-protocol snapshot is accounted for (ranked, already trading, or set aside with a reason), and the model prints its own leave-one-out validation on the dashboard. The static dashboard is sortable and filterable, with a detail view per protocol showing the full pricing breakdown.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=vb0fxeck&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
