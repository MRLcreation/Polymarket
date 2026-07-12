# Why the paper numbers look impossible — and what an honest engine looks like

## The verdict, up front

Your instinct is correct: the paper profit and rewards are not real. I found **five separate mechanisms** manufacturing them. Four are bugs I can fix.

The fifth is not a bug. It is the strategy itself. **"Never lose money" is not achievable on Polymarket, and no amount of code will make it achievable.** The paper engine only appears to achieve it because it never simulates the event that would prove it wrong. If we ship this to live expecting never-lose, we lose money — not because of a defect, but because the premise is wrong.

Below: why, then exactly what to change.

---

## Part 1 — The structural problem (this is the important part)

The strategy is: rest a BUY on YES and a BUY on NO, both at the bid, such that `pYes + pNo < $1.00`. Both fill → you hold a complete set → it redeems for exactly $1.00 at resolution → profit `1 − (pYes + pNo)`, regardless of who wins.

The math is correct. **The assumption that both legs fill is not.**

On any binary market, `pYes + pNo ≈ 1` at all times. The two tokens are anti-correlated by construction. Now think about what has to happen for each of your resting bids to fill:

- Your **YES bid fills when YES sells off** — the price has to come *down* to you.
- Your **NO bid fills when NO sells off** — but NO selling off *is* YES rallying. The price has to go *up*.

**Those are opposite market moves.** They cannot both happen in a trending market. In practice:

> News drops. YES runs 0.55 → 0.80. Your YES bid at 0.55 is left behind and never fills. Your NO bid at 0.44 fills instantly, because everyone is dumping NO into it. You now hold NO at 0.44 that is worth 0.20. You are down, and you are naked directional.

This is **adverse selection**, and it is the central risk of all market making. You are systematically filled *only* on the leg the market is running away from. The winning leg never fills, because the market moved away from your bid before it could.

What does the engine do then? It "re-hedges" — buys the missing leg at the **new** price. But the new price is worse, so `pYes + pNo` is now **greater than $1.00**. The re-hedge locks in a *guaranteed loss* — the exact thing the `< $1.00` entry ceiling existed to prevent. Or it "flattens at bid" and eats the spread. `paper-tick-simple.server.ts` counts these as `rehedges` and `emergencyFlattens`. **Those counters are your losses.**

### "But the complete-set arb is real"

It is real, and it is gone in milliseconds. The reason `askYes + askNo > $1.00` essentially always holds on a live book is that arbitrage bots keep it there — the instant it drops below, someone buys the set and merges it. You cannot *take* that arb. You can only *rest bids* and hope to be filled on both, which brings you right back to the anti-correlation problem above.

### So what is the real edge?

**Liquidity rewards, minus adverse selection, minus fees.**

That is the actual business Polymarket market makers are in. It has positive expectancy when done well. It is *thin*, it requires volume, and **individual sets absolutely do lose money**. A realistic engine should show you a modest, noisy, positive-drift equity curve — not a monotonic staircase.

If a realistic simulation shows the strategy is not profitable, that is enormously valuable information, and far cheaper to learn in paper than in live.

---

## Part 2 — The four bugs manufacturing fake profit

### Bug 1 — Maker fills are booked at the taker's price (free money on every fill)

[`paper-tick-simple.server.ts:663-666`](../src/lib/paper-tick-simple.server.ts#L663-L666) fills the resting order at `sim.vwap`. That vwap comes from walking the **ask** levels ([`paper-matcher.server.ts:23`](../src/lib/paper-matcher.server.ts#L23)).

So: your resting BUY has a limit of **$0.55**. The ask drops to **$0.52**. The engine books your fill at **$0.52**.

**A maker never gets that price.** You are the passive side. A seller crosses the spread and hits *your bid at $0.55*. You pay **$0.55** — your own limit, always.

The simulator hands you `(limit − ask)` of unearned price improvement on **every single fill**. And because that improvement lowers the recorded set cost, it directly inflates the `$1 − (pYes + pNo)` "guaranteed profit" margin. This is a pure fabrication of edge.

**Fix:** fill at the order's own limit price, `Number(o.price)`. Use the book only to decide *whether* you filled and *how much*, never to price the fill.

### Bug 2 — Rewards have no denominator (this is the biggest fake number)

[`reward-accrual.server.ts:86`](../src/lib/reward-accrual.server.ts#L86):
```ts
let usd = rate > 0 ? rate * dayFrac * quality : 0;
```

This pays you a slice of the market's **entire daily reward pool**, scaled only by your own quality score (0..1). **It never divides by the competing liquidity.**

Polymarket splits a fixed daily pool **pro-rata across every qualifying maker**:

```
your_payout = daily_pool × (your_score / Σ all makers' scores)
```

Post $50 into a market with $500,000 of competing maker depth and your real share is roughly **0.01%** of the pool. The current code pays you as if you were the *only* liquidity provider in the market.

Then arbitrary caps are bolted on top to hide the absurdity — [`MAX_USD_PER_TICK = 0.05`](../src/lib/reward-accrual.server.ts#L48), [`MAX_USD_PER_WALLET_PER_DAY = 15`](../src/lib/reward-accrual.server.ts#L44) — and the comment says the quiet part out loud: *"Caps keep paper demos trustworthy."* A cap is not a model. It is a cosmetic over a missing denominator.

And the cap is still absurd: **$15/day on a $500 wallet is 3% per day — over 1,000% APY.** That alone is the "impossible reward" you're seeing.

**Fix:** compute the real denominator from the book we already fetch. Sum the resting size within `max_spread` of the midpoint — that is the competing qualifying liquidity. Then:
```
yourShare = yourQualifyingSize / (yourQualifyingSize + competingSizeInBand)
usd = ratePerDay × dayFrac × qualityScore × yourShare
```
Delete the caps. If the honest number is $0.004/day, **show $0.004/day.**

### Bug 3 — Resolution is never simulated

Grep the paper engine for settlement: there isn't any. [Line 1014](../src/lib/paper-tick-simple.server.ts#L1014) asserts *"Hold is OK: resolution still pays $1 ≥ cost — this is the real never-lose"* — **but no code ever resolves a market and redeems the set.**

So the entire never-lose claim is booked as *unrealized* P&L that is **never once tested against an actual outcome**. The engine holds the position, marks it favourably, and the moment of truth never arrives. This is why the equity curve only goes up.

**Fix:** simulate resolution. When a market resolves, redeem complete sets at $1.00, take orphaned legs to $1.00 **or $0.00**, and book the realized P&L. This single change will do more to reveal the truth than anything else on this list — orphaned legs going to zero is exactly the loss the model is currently hiding.

### Bug 4 — No queue position

`strictCross` gestures at queue realism ([`paper-matcher.server.ts:5-9`](../src/lib/paper-matcher.server.ts#L5-L9)) but then fills your **full size** against displayed depth. In reality you join the **back of the queue** at your price level: everyone already resting there fills before you do. On a thin book you may sit for hours and never fill, while the simulator fills you instantly.

**Fix:** track queue-ahead depth at your price when the order is placed, and only fill you after that depth is consumed.

*(Fees are partially handled — taker legs do pay a fee at [line 326-327](../src/lib/paper-tick-simple.server.ts#L326-L327), and zero maker fee is correct for Polymarket. Missing: gas cost for the on-chain merge/redeem.)*

---

## Part 3 — Exact changes, in order

**Phase 1 — Make paper honest.** Nothing goes live until paper tells the truth.

1. **Fill makers at their own limit price.** `paper-tick-simple.server.ts` reconcile → pass `Number(o.price)`, not `sim.vwap`, into `fillRestingSlice`. Keep `simulateFill` for the *whether/how-much* decision only.
2. **Simulate resolution + redemption.** New phase in the tick: resolved markets → complete sets redeem at $1.00, orphan legs settle at $1.00 or **$0.00**. Book realized P&L. This is the highest-value change on the list.
3. **Rewards: add the denominator.** Compute competing in-band depth from the real book, take your pro-rata share, delete `MAX_USD_PER_TICK` / `MAX_USD_PER_WALLET_PER_DAY`.
4. **Queue position.** Record depth-ahead at placement; consume it before filling.
5. **Gas on merge/redeem.**

**Phase 2 — Tell the truth in the UI.**

6. **Make adverse selection a first-class metric.** Surface, next to rewards: one-legged fill count, re-hedge cost *above* $1.00, realized loss from orphans. **This is the number that tells you whether the strategy works.** Right now it is buried in `rehedges` / `emergencyFlattens` counters that nobody reads.
7. **Retire the "never-lose" language** in code and UI. Replace with "hedged set" and an honest expected-value figure. Keeping that phrase in the product guarantees someone trades real money on a false premise.

**Phase 3 — Only then, live.**

8. Unify live onto `buildDnQuotes` with atomic pair placement (the previously-approved plan). Live and paper must run one engine, so that what paper shows is what live does.

---

## Part 4 — How we will know it is honest

The test of success is **not** that paper still shows a profit. It is that paper now shows:

- Individual sets that **lose money** (they will — orphans that resolve to $0.00).
- Realized P&L that is **noisy**, not a monotonic staircase.
- Rewards in **cents per day**, not dollars, for a small wallet.
- One-legged fills as the **common** case, paired fills as the **rare** case.

If, after all that, the equity curve still drifts up — you have a real strategy, and you can size into it with real confidence. If it drifts down, the current engine was going to lose your money in live and the simulator was the only thing hiding it.

That is the honest version of what you asked for: not a guarantee of never losing, but a simulator you can *trust*, which is the only thing that makes live trading safe.
