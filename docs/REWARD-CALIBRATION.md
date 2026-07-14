# Reward Calibration — how much liquidity earns how much reward

**Method:** live Polymarket data (real reward pools from the Gamma API, real order
books from the CLOB), pushed through **the exact scoring code the paper engine
pays with** (`src/lib/reward-engine.ts` — the official spec formula
`S(v,s) = ((v−s)/v)²`, `Q_min`, pro-rata share, $1/day floor). Nothing simulated,
nothing assumed. 25 tradable reward markets qualified (mid-band, non-empty band).

Measured 2026-07-14. Pools and books move; re-run `_tmp-calibration.ts`-style
probe any time for fresh numbers.

## The answer: liquidity → reward (median across tradable reward markets)

| You deploy (per market) | Median honest $/day | Markets where it clears the $1/day floor |
|---|---|---|
| $100  | **$0.00** (floored) | 4 / 25 |
| $500  | $0.51 → **mostly $0 after the floor** | 10 / 25 |
| $1,000 | **~$1.50/day** | 17 / 25 |
| $5,000 | **~$7.30/day** | 18 / 25 |

**Practical rule this implies: below roughly $500–$1,000 per market, you earn
literally nothing** — the accrual exists but dies at Polymarket's $1/day minimum
(no rollover). Capital must be *concentrated*, not sprinkled. The engine enforces
this: the market gate vetoes any market that can't clear the floor at your size.

## The outliers — and why they're a warning, not a jackpot

The top of the table showed things like *WTI Crude hits $90* paying ~$112/day on
$500 (a ~28% pool share). That means **almost nobody else is quoting the band**.
Same lesson as the empty-band veto, one notch milder: thin competition on a
paying pool is the market pricing danger — these are volatile threshold/deadline
markets where a resting quote gets picked off on every move. The ranking's
*validation* component (log-scaled competing liquidity) deliberately down-ranks
them, so the engine prefers a modest pool with real company over a fat pool in an
abandoned band.

## Proof the paper wallet pays the REAL number

The sim accrues `pool × share × (5s / 86,400s)` every 5-second tick. Summed over
a day this is **identically** `pool × share` — verified numerically on the top
market: per-tick $0.00646855 × 17,280 ticks = **$111.7766** = direct model
**$111.7766**. There are no caps, no multipliers, no invented amounts anywhere in
the accrual path; the $15/day fake-cap era is gone. What the paper wallet
receives is exactly what the official formula says a maker with that share earns
— then the $1/day floor is applied at each UTC day close, exactly like the venue.

## Honest limits of the estimate (direction: conservative)

- **Per-maker attribution is impossible from public data** — the book shows
  aggregate depth per level, not who owns it. We score the whole book as one
  competitor, which *overstates* competition and *understates* our share
  (`min(ΣQ₁,ΣQ₂) ≥ Σmin(Q₁,Q₂)`). Real earnings should come in at or above these
  numbers, before adverse selection.
- These figures are **gross rewards**. Net = rewards − adverse-selection losses
  (bounded by the orphan policy: grace + 4¢ stop + flatten) − forfeited sub-$1
  days. The tick logs all three (`rewardsPaid`, `rewardsForfeited`,
  `realizedPnl`); the two-week paper run is what turns this calibration into a
  verdict.
- Pools are set per-market by Polymarket and change; the engine reads them live
  every tick rather than trusting any snapshot, including this one.
