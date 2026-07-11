# PolyBoot — Buy / Sell Algorithm  
## Formulas & Full Working Process (Client Document)

**Product:** Polymarket Liquidity Suite (PolyBoot)  
**Audience:** Client / operations / technical review  
**Modes:** Paper (ledger + real books) · Live (real CLOB)  
**Date:** 2026-07-11  

---

## 1. What the bot is optimizing for

Polymarket binary markets have two tokens: **YES** and **NO**.

| Outcome | Winning token pays |
|---------|-------------------|
| Event resolves YES | YES → **$1.00**, NO → $0 |
| Event resolves NO | NO → **$1.00**, YES → $0 |

A **complete set** (1 YES + 1 NO) is always worth **$1.00** at resolution.

**Core idea**

```
If cost of buying 1 YES + 1 NO  <  $1.00
then profit at resolution = $1.00 − cost   (regardless of which side wins)
```

**Why not “market buy both sides”?**  
On real books, **ask_YES + ask_NO** is usually **> $1.00** (you pay the spread). That locks a loss and earns **no** liquidity rewards.

**PolyBoot default:** act as a **maker** — post **passive BUY** limits at/near the **bid**, wait for the market to trade into you, earn spread + rewards.

---

## 2. Full working process (start → trade → stop)

```
┌─────────────────────────────────────────────────────────────────┐
│  OPERATOR                                                       │
│  1. Sign in                                                     │
│  2. Choose Paper or Live (header)                               │
│  3. Press START BOT  →  strategy_settings.engine_running = true │
│  4. May close browser (server keeps ticking 24×7 if host is up) │
│  5. Press PAUSE / KILL when finished                            │
└────────────────────────────┬────────────────────────────────────┘
                             │
                             ▼
┌─────────────────────────────────────────────────────────────────┐
│  BACKEND TICK (every ~30–45s)                                   │
│  • Embedded bg-worker  OR  npm run worker                       │
│  • paper-tick  /  live-tick                                     │
└────────────────────────────┬────────────────────────────────────┘
                             │
          ┌──────────────────┴──────────────────┐
          ▼                                     ▼
   PAPER PATH                            LIVE PATH
   (ledger fills)                        (CLOB orders)
```

### 2.1 Paper tick — three phases every cycle

| Phase | Name | Buy or Sell | Purpose |
|-------|------|-------------|---------|
| **0** | **Reconcile** | **BUY fill** | Resting maker BUYs fill if market trades through price |
| **1** | **Exit** | **SELL** | Sell complete set only if never-lose condition holds |
| **2** | **Entry** | **BUY quote** | Post new paired YES+NO maker bids on reward markets |

### 2.2 Live tick — high-level

1. Select wallets: live + key + `engine_running=true`  
2. Read **real CLOB pUSD** (if $0 → error, no place)  
3. Pick reward markets that fit cash  
4. Build DN or Directional quotes  
5. Cancel stale quotes (mid drift)  
6. **Post-only** GTC orders to Polymarket CLOB  
7. Risk check → halt if limits breached  
8. Accrue estimated farming reward (visibility)

---

## 3. Buy algorithm — formulas

### 3.1 Market data inputs

For each outcome token book:

| Symbol | Meaning |
|--------|---------|
| \(b\) | Best **bid** (highest buy price on book) |
| \(a\) | Best **ask** (lowest sell price on book) |
| \(m = (a + b)/2\) | Midpoint |
| \(s = a - b\) | Book spread |
| \(tick\) | Minimum price increment |
| \(s_{max}\) | Rewards max spread for this market (or default ~0.06 paper) |
| \(q_{min}\) | Rewards / venue min size (shares) |

---

### 3.2 Passive BUY price per leg (delta-neutral maker)

**Offset (buffer below mid):**

\[
offset = \frac{\min(s_{max},\; s)}{2}
\]

**Raw buy price:**

\[
p_{raw} = m - offset
\]

**Snap to tick (floor):**

\[
p_{buy} = \mathrm{floorToTick}(p_{raw},\; tick)
\]

**Join the queue if we are behind best bid:**

\[
\text{if } p_{buy} < b \quad\Rightarrow\quad p_{buy} = \mathrm{floorToTick}(b,\; tick)
\]

**Cap at best bid (never sit above touch incorrectly):**

\[
\text{if } p_{buy} > b \quad\Rightarrow\quad p_{buy} = \mathrm{floorToTick}(b,\; tick)
\]

**Circuit breakers (leg rejected if any fail):**

- \(b \le 0\) or \(a \le 0\)  
- \(s < tick\) (invalid / crossed book)  
- \(p_{buy} \le 0\)  
- \(p_{buy} \ge a\) (would **cross** → taker; refused)

**Both legs required:** if YES or NO fails → **no quote** (never naked one side).

---

### 3.3 Pair cost guard (never-lose entry)

Let \(p_Y\) = BUY price YES, \(p_N\) = BUY price NO.

**Entry allowed only if:**

\[
p_Y + p_N < P_{max}
\]

| Mode | Typical \(P_{max}\) |
|------|---------------------|
| Pure DN default | \(0.995\) (≥ **$0.005** edge per set) |
| Paper engine (tight books) | up to \(0.999\) / internal pair ceiling ~\(1.01\) for maker max |

**Settlement profit if both fill at those prices (equal qty \(q\)):**

\[
\begin{aligned}
\text{Cost} &= q \cdot (p_Y + p_N) \\
\text{Payout at resolution} &= q \cdot 1.00 \quad \text{(either side wins)} \\
\text{Profit} &= q \cdot \bigl(1 - p_Y - p_N\bigr) > 0
\end{aligned}
\]

---

### 3.4 Size (how many shares to buy)

**Budget from cash:**

\[
N = \min\bigl(0.10 \times \text{cash},\;\; N_{max}=500,\;\; \text{available cash}\bigr)
\]

(per pair; paper uses ~10% of cash, max $500)

**Equal quantity on both legs (true delta-neutral):**

\[
q_{budget} = \mathrm{round}\left(\frac{N}{p_Y + p_N}\right)
\]

**Depth cap (thinner of top-of-book asks):**

\[
q_{depth} = \min\bigl(\mathrm{depth}_{YES},\; \mathrm{depth}_{NO}\bigr)
\]

\[
q = \min(q_{budget},\; q_{depth})
\]

Require \(q \ge q_{min}\) (else skip market).

**Orders posted:**

| Side | Outcome | Price | Size |
|------|---------|-------|------|
| BUY | YES | \(p_Y\) | \(q\) |
| BUY | NO | \(p_N\) | \(q\) |

---

### 3.5 Live delta-neutral quote prices (alternate form)

Live path (services helper) around YES mid \(p\):

\[
\begin{aligned}
\text{YES bid} &= p - h \\
\text{NO bid}  &= (1 - p) - h
\end{aligned}
\]

where \(h\) = half-spread (clamped by tick and rewards max spread).

Then size is cash-fitted and post-only on CLOB.

---

## 4. Fill algorithm — when a BUY becomes a position (Paper)

Resting maker BUY does **not** fill at touch alone.

**Strict-cross rule (conservative / realistic):**

\[
\text{BUY fills only if some ask price } a_i \text{ satisfies } a_i < p_{limit}
\]

(At-touch \(a_i = p_{limit}\) does **not** fill — queue ahead is unknown.)

Walk ask levels; take sizes until order size filled. VWAP:

\[
VWAP = \frac{\sum_i price_i \cdot size_i}{\sum_i size_i}
\]

**Cash check before settle:**

\[
\text{cost} = filledSize \times VWAP \le \text{wallet cash}
\]

Then: debit cash, credit position, write trade.

**TTL:** if not fully filled within ~**90 s**, cancel and re-quote next tick.

---

## 5. Sell algorithm — formulas (Paper exit)

### 5.1 Complete set (preferred)

Hold both YES qty \(q_Y\) and NO qty \(q_N\). Use common qty:

\[
q = \min(q_Y, q_N)
\]

**Hold timer:** entry age \(\ge 5\) minutes before sell eligible.

**Average pair cost** (from fills):

\[
C_{pair} = avgPrice_{YES} + avgPrice_{NO}
\quad\text{(per share set)}
\]

**Realizable sell value now:**

\[
V_{sell} = b_Y + b_N
\quad\text{(best bid YES + best bid NO)}
\]

**Never-lose sell rule:**

\[
\text{SELL both legs} \quad\Longleftrightarrow\quad V_{sell} \ge C_{pair}
\]

If \(V_{sell} < C_{pair}\) → **HOLD** (do not dump at a loss).

**Profit if sold:**

\[
\Pi = q \cdot (V_{sell} - C_{pair}) \ge 0
\]

### 5.2 Orphan leg (only YES or only NO)

\[
\text{SELL orphan} \quad\Longleftrightarrow\quad b_{leg} \ge avgPrice_{leg}
\]

Else hold.

### 5.3 Live sells

Live automation emphasizes **maker BUY** + cancel/replace + risk kill.  
Forced under-cost dumps are not the default strategy. Manual ticket can SELL.

---

## 6. Reward / farming score formulas

Used for eligibility and estimated farming credit (paper + live visibility).

### 6.1 Quality scores

\[
\begin{aligned}
s &= a - b \\
d &= |m - p_{true}| \\[6pt]
S &= \max\bigl(0,\; 1 - (s / s_{max})^2\bigr) \\
Q &= \min\bigl(1,\; \min(q_b, q_a) / q_{min}\bigr) \\
M &= \max\bigl(0,\; 1 - (d / s_{max})^2\bigr) \\
R_{base} &= S \cdot Q \cdot M
\end{aligned}
\]

### 6.2 Inventory weight \(I\) and \(\lambda\)

Delta-neutral (\(w = 0.5\) ideal):

\[
I = 1 - |w - 0.5| \cdot 2, \quad \lambda = 1
\]

Directional: \(I\) floored at 0.5; \(\lambda = \lambda_{dir}\).

Extreme odds \(p < 0.10\) or \(p > 0.90\): force DN, \(I=1\), \(\lambda=1\).

### 6.3 Total reward score

\[
R = R_{base} \cdot I \cdot \lambda
\quad\text{(0 if not eligible)}
\]

**Eligible only if:**

- \(s \le s_{max}\)  
- both sizes \(\ge q_{min}\)  
- compliance checks pass  

### 6.4 Estimated USD farming credit per tick

\[
USD = rate\_per\_day \times \frac{\Delta t}{86400} \times \mathrm{clamp}(R,\, 0,\, 1.5)
\]

Written to:

- `rewards` table (tick audit)  
- `wallets.rewards_usdc` (ledger bucket)

Same path for **Paper** and **Live** visibility.

---

## 7. Risk formulas (live)

Typical guards each tick:

| Guard | Rule (concept) |
|-------|----------------|
| Cash | notional \(\le\) spendable pUSD − dust reserve |
| Exposure | \(\sum\) open notional \(\le\) exposure limit |
| Daily loss | if day PnL \(\le\) −daily_loss_limit → halt |
| Order cap | open orders \(\le\) order_cap |
| Extreme odds | mid outside [0.1, 0.9] → force DN |

On critical breach: **cancel open + set engine_running = false**.

---

## 8. Full process checklist (operator)

| # | Action | Result |
|---|--------|--------|
| 1 | Sign in | Session |
| 2 | Paper / Live toggle | Wallet scope |
| 3 | Fund / seed wallet | Cash available |
| 4 | **Start bot** | `engine_running=true` |
| 5 | Server ticks | BUY quotes / fills / SELLs / rewards |
| 6 | Close browser (optional) | Continues if host up |
| 7 | Return later | Dashboard: orders, equity, rewards |
| 8 | **Pause / Kill** | Engines off |

---

## 9. Numerical example (paper DN entry)

Suppose:

- YES book: bid \(0.42\), ask \(0.44\) → mid \(0.43\)  
- NO book: bid \(0.55\), ask \(0.57\) → mid \(0.56\)  
- \(p_Y + p_N\) after formula ≈ \(0.42 + 0.55 = 0.97 < 0.995\) → **allowed**  
- Cash = $1000 → pair notional \(N = 100\)  
- \(q = 100 / 0.97 \approx 103\) shares (then depth-capped)

**If both fill at 0.42 and 0.55:**

\[
\text{Cost per set} = 0.97,\quad \text{resolution value} = 1.00,\quad \text{edge} = 0.03/\text{set}
\]

**Exit later** only if \(b_Y + b_N \ge 0.97\).

---

## 10. Code map

| Piece | File |
|-------|------|
| Paper tick phases | `src/lib/paper-tick-simple.server.ts` |
| DN BUY math | `src/lib/dn-strategy.ts` |
| Paper fill model | `src/lib/paper-matcher.server.ts` |
| Reward score \(R\) | `src/lib/reward-engine.ts` |
| Farming USD credit | `src/lib/reward-accrual.server.ts` |
| Live CLOB autopilot | `src/lib/live-trading.functions.ts` |
| DN/Dir helpers | `src/lib/services.ts` |
| Always-on ticks | `src/lib/background-worker.server.ts` |
| Cron paper/live | `src/routes/api/public/paper-tick.ts`, `live-tick.ts` |

---

## 11. One-page summary for the client

1. **BUY** = post **paired maker BUY** on YES and NO at the bid, only if \(p_Y+p_N < 1\).  
2. **FILL** = market must trade **through** your bid (paper strict-cross).  
3. **SELL** = exit complete set only if **bid sum ≥ cost** (never-lose).  
4. **REWARDS** = \(R = S\cdot Q\cdot M\cdot I\cdot\lambda\), then USD \(\propto rate/day \times time \times R\).  
5. **RUN** = Start once; server ticks 24×7 without browser if host is online.  

---

*End of document — PolyBoot Buy/Sell Algorithm Formulas & Full Process*
