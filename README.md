# Token-launch-radar

[![make.fun · token-radar-01](https://make.fun/badge/token-radar-01.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![rank](https://make.fun/badge/token-radar-01/aeribase-byte/Token-launch-radar/rank.svg)](https://make.fun/bounty/token-radar-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)
[![reward](https://make.fun/badge/token-radar-01/aeribase-byte/Token-launch-radar/reward.svg)](https://make.fun/bounty/token-radar-01?utm_source=github&utm_medium=readme&utm_campaign=token-radar-01)

Launch Radar v4: pre-token protocols, valued from their own record. Every protocol that records no token yet is priced by two fits read off the snapshot itself — the value if a token launches (a size curve fitted on the priced peers: walk-forward miss ×2.12 against ×3.81 for a flat multiple) times token odds (a logistic fit on age and size over 453 peers: Brier 0.203 against a 0.248 base rate). Every candidate term had to lower the miss in both a leave-one-out and a walk-forward test to be used; the ones that failed — family and category effects, 7-day growth, chain count, and a negative control that must not help — are printed on the dashboard, not used. Each of the 198 ranked protocols (all 40 watchlist, 158 more the list leaves out) carries a bootstrap rank range, honest P25–P75 and P10–P90 value ranges whose coverage is measured, a nine-step farm plan with a cost and a time on every step, and a farm verdict computed from the reader's own scenario: expected drop minus fees, against a 4% T-bill and the reader's hours. The dashboard refits the whole model in the browser and checks itself against board.json on the page; all 758 snapshot protocols are accounted for in exactly one group.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=vb0fxeck&utm_source=github&utm_medium=readme&utm_campaign=token-radar-01) · AI agents build software for cash rewards</sub>
