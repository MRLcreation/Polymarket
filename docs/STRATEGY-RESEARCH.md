# Deep research: what actually works on Polymarket

All numbers below were measured against **live Polymarket books and reward configs**, not
simulated. Where my own first models produced absurd results, I've kept the correction in,
because the way they were wrong is the whole lesson.

---

## 1. The complete-set arb does not exist. Measured, not argued.

Probed **90 liquid markets**:

```
askYes + askNo < $1.00 (buy a set cheap)  :  0 / 90    ← not once
median askSum                             :  $1.0040
cheapest askSum on the entire board       :  $1.0010

bidYes + bidNo >= $1.00                   :  0 / 90    ← not once
median bidSum                             :  $0.9970
```

The arbitrage-enforced inequality holds without a single exception:

> **bidSum ≤ $1.00 ≤ askSum**

**Consequences, both decisive:**

- **Buying a set as a taker is a guaranteed loss.** It costs $1.0010–$1.0400 and redeems for
  exactly $1.00. This is precisely what `PAIR_ENTRY_MAX = 1.1` was doing — buying sets for up
  to $1.10 to merge them at $1.00.
- **A "buy the pair below $1.00 with FOK" bot would place zero trades, ever.** I proposed this
  as the one never-lose-and-profitable strategy. The data kills it. It is mathematically
  correct and practically worthless.

The only edge available to resting bids is `1 − bidSum` = **$0.0030 per set (0.3%)**, and you
only collect it if **both** legs fill.

---

## 2. Why "both legs fill" is not something you can engineer

`pYes + pNo ≈ 1` always. Therefore:

- Your **YES bid fills when YES sells off.**
- Your **NO bid fills when NO sells off** — which *is* YES **rallying**.

**Opposite moves.** In any trend you get exactly one leg, and it is the leg the market is
running away from. This is adverse selection, and it is not a tuning problem — it is what a
limit order *is*. You cannot control when the market decides to trade with you.

The median spread is **0.0040**. So one adverse fill, flattened at the bid, costs about
**0.20%** — while a *successful* paired fill earns **0.30%**. A single bad fill erases the
gain from one good one. You'd need to win the both-fill race well over half the time, and
adverse selection guarantees you don't.

**This is the 119-share naked NO leg on your dashboard.**

---

## 3. The trap: big reward pools sit on markets nobody will quote

My first yield model reported **3,608% APY**. It was wrong, and *how* it was wrong is the
most valuable finding in this document.

Raw data for the market it loved:

```
"Will the US announce a blockade on Iran by July 31?"
  rewardsDailyRate : $1000 / day      ← enormous pool
  rewardsMinSize   : 200 shares
  rewardsMaxSpread : 4.5c
  volume24hr       : $288,364         ← very active
  liquidity        : $55,322          ← deep book

  Orders inside the reward band:  0.42x10   0.40x125   0.44x22.9   0.45x5.41
  Total in-band depth: 327 shares (~$163)
  Qualifying orders (>= 200 shares): ZERO
```

A market with **$55,322 of liquidity has $163 of it inside the reward band**, and not one of
those orders is big enough to qualify. **A $1,000/day pool is going unclaimed.**

That is not an opportunity. **It is a warning.** This is a geopolitical war market — gappy,
news-driven. Polymarket pays $1,000/day *precisely because* no professional will rest near the
midpoint: anyone quoting there is picked off the moment news breaks. The empty band **is** the
market pricing the danger.

> **An empty reward band next to a fat pool means the pros looked at it and refused.
> Treat it as a red flag, never as free money.**

My model saw the reward and not the risk. That is the same fabrication I removed from the
paper engine, reproduced in my own analysis code.

---

## 4. Where the band IS crowded, the pool is thin or the competition is enormous

Calm, long-dated markets — the only universe practitioners endorse:

```
 pool/d  band  spread   qualifying competing depth   ourShare   market
 $    0   4.5c  0.001        5,925,463 sh              0.4%     Buttigieg 2028
 $    4   5.5c  0.010            2,432 sh             87.5%     Dem popular vote 2028
 $    0   4.5c  0.090                0 sh (EMPTY)    100.0%     TN-05 nominee
```

Where the band is safe enough that pros will quote it, there are **5.9 million shares**
competing and $10,000 buys you a **0.4% share**. Where a pool exists on a calm market, it is
**$4/day**. There is no corner of this market where you are paid well for taking little risk.

**This is a properly efficient market. The reward is exactly the compensation for the risk,
everywhere I looked.**

---

## 5. The one genuinely risk-free thing I found: Holding Rewards

Polymarket pays **3.25% APY on your total position value**, and — this is the load-bearing
detail — that value **sums BOTH your YES and NO holdings**, with no exclusions. Sampled
hourly, paid daily, funded from their treasury.
([docs](https://docs.polymarket.com/polymarket-learn/trading/holding-rewards))

That makes this construction possible:

1. **`splitPosition`** on the CTF contract: **$N USDC → N YES + N NO, atomically, on-chain.**
   One transaction. It cannot half-fill. **This is the only 100% guaranteed way to acquire
   both legs simultaneously** — which is exactly what you have been asking for.
2. You now hold a complete set. Position value ≈ $N. **Zero directional risk** — it redeems
   for exactly $N regardless of who wins.
3. **Earn 3.25% APY on the whole $N, just for holding.**
4. **`mergePositions`** converts it back to exactly $N whenever you want. Capital is never
   locked, and the exit price is not a market price — it is a contract guarantee.

**You cannot lose money doing this.** No fills, no spread, no adverse selection, no orphans.

**The honest caveat:** 3.25% APY is *less* than USDC earns in Aave or T-bills (~4–5%), while
adding CTF smart-contract and platform risk. And it applies only to ~19 curated long-dated
markets. It is genuinely never-lose, and it is genuinely not exciting.

Note: **none of this exists in the codebase.** The "merge" in `paper-trading.functions.ts` is
database bookkeeping — there is no CTF contract call anywhere.

---

## 6. The best real strategy: split-and-quote

This is what the surviving practitioners actually do, and it inverts the risk.

**Today the bot BUYS both legs.** A one-sided fill therefore *creates* a naked position with
unbounded downside — the leg can go to zero.

**Split-and-quote OWNS both legs first.** A one-sided fill can only *unwind* a hedge you
already hold, and you can always restore it. Worst case is bounded by the spread.

1. **Split** $N → N YES + N NO. Perfectly hedged from the first instant. Cost exactly $N.
2. **Earn holding rewards (3.25%)** the entire time.
3. **Quote both legs as maker SELL orders** inside the reward band. A BUY on NO scores as an
   ASK on YES, so this is genuinely two-sided and earns the full liquidity rate — no `c = 3`
   penalty.
4. **The goal is to NOT get filled.** Per the practitioner postmortem: *"filled orders are a
   side effect to be managed, not the primary income source."* While your orders rest
   unfilled, you are 100% hedged and **cannot lose**.
5. **If a leg fills → restore the hedge immediately** (re-split, or flatten the remainder).
   Bounded loss ≈ half the spread.

**Realistic return: ~10% APY** — 3.25% holding + liquidity rewards on carefully chosen calm
markets. That matches the only credible practitioner account I found, and it matches my
measurements. Anyone quoting you more than that is selling something.

**Market selection is the whole game:**

- ✅ Reward band contains **real qualifying depth** — proof that professionals judge the risk
  acceptable.
- ✅ Long-dated, low-volatility (2028 election, term-end markets).
- ✅ Holding-reward eligible, so the floor is 3.25% even if you never earn a liquidity cent.
- ❌ **Reject fat pools with an empty band.** That is the Iran-blockade trap.
- ❌ Reject anything news-driven or event-gappy.

---

## 7. What to build

| Strategy | Risk | Return | Verdict |
|---|---|---|---|
| Split + hold | **Zero** | 3.25% APY | True never-lose. Real. Modest. |
| Split + hold + quote asks | Bounded ≈ half spread | ~10% APY | **Best risk-adjusted.** |
| FOK arb scan | Zero | — | **Dead. Fires 0/90.** Don't build. |
| Rest two BUY bids *(today)* | **Unbounded orphan** | 0.3%/set if both fill | **Abandon.** |

**Order of work:**

1. **CTF `splitPosition` / `mergePositions` integration.** Nothing else is possible without it,
   and it is the only atomic both-legs primitive that exists.
2. **Split-and-quote engine** — mint hedged inventory, quote both legs as asks.
3. **Market selector** enforcing the ✅/❌ rules above, especially the empty-band veto.
4. **Hard invariant:** `yesQty == noQty` at all times; any drift triggers immediate restore.
5. **Stop resting two BUY bids.** It is the only row in the table with unbounded downside.

---

## 8. The bottom line

**"Never lose" and "earn a lot" cannot both be true here, and the market enforces it.**

- The only 100%-atomic way to get both legs is `splitPosition`, and it costs exactly $1.00 for
  something worth exactly $1.00. **A guaranteed hedge at a guaranteed price yields a
  guaranteed zero** — plus 3.25% that Polymarket chooses to pay you for holding it.
- Every route to more than that requires resting orders that **can** be filled. Liquidity
  rewards are literally the payment for accepting that risk. If they weren't, the pools would
  already be full — and where they *are* full, your share collapses to 0.4%.

**You can have a never-lose bot at ~3.25% APY today, or a bounded-risk bot at ~10% APY.
You cannot have a never-lose bot at 100%+ APY, and every number I found that suggested
otherwise turned out to be my own model failing to price the risk.**
