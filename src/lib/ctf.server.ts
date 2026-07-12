// Polymarket Conditional Tokens Framework (CTF) — split / merge / redeem.
//
// ── Why this module exists ───────────────────────────────────────────────────
// This is the ONLY way to acquire both legs of a binary market simultaneously.
//
// Two resting limit orders can never guarantee it: a limit order fills when the
// market decides, not when you do — and the two fills are anti-correlated (your
// YES bid fills when YES sells off; your NO bid fills when NO sells off, i.e.
// when YES rallies). Those are opposite moves, so in any trend you get exactly
// one leg, and it is the one the market is running away from. That is what
// produces orphaned, unhedged positions.
//
//   splitPosition:  $N USDC.e  →  N YES + N NO      ATOMIC. Cannot half-fill.
//   mergePositions: N YES + N NO  →  $N USDC.e      ATOMIC. Cannot half-fill.
//
// A complete set is worth EXACTLY $1.00 at resolution, whoever wins. So a split
// gives a perfectly hedged position at exactly $1.00/set, with zero market risk
// and zero leg risk — and merge converts it back at exactly $1.00 whenever you
// want. The exit is a contract guarantee, not a market price.
//
// Be clear-eyed about what that buys you: a guaranteed hedge at a guaranteed
// price yields a guaranteed ZERO. The return comes from Polymarket's holding
// rewards (paid on YES + NO position value alike) and from liquidity rewards on
// orders quoted against inventory you already own. See docs/STRATEGY-RESEARCH.md.
//
// ── Safety ───────────────────────────────────────────────────────────────────
// Every function here moves REAL money on Polygon mainnet and is irreversible.
// So each one SIMULATES first and will NOT broadcast unless you explicitly pass
// `broadcast: true`. The default is a dry run that reports exactly what would
// happen. Do not change that default.
//
// Addresses verified against Polymarket's own reference implementation
// (github.com/Polymarket/conditional-token-examples) and PolygonScan.
import { CHAINS, USDCE_POLYGON, type ChainKey } from "./chains";

/** Gnosis Conditional Tokens (ERC-1155) — holds every outcome token. Polygon. */
export const CTF_ADDRESS = "0x4D97DCd97eC945f40cF65F87097ACe5EA0476045" as const;

/** Polymarket NegRiskAdapter — split/merge for neg-risk (multi-outcome) markets. */
export const NEG_RISK_ADAPTER = "0xd91E80cF2E7be2e162c6513ceD06f1dD0dA35296" as const;

/**
 * CTF collateral is USDC.e — NOT pUSD.
 *
 * `chains.ts` correctly notes that the CLOB V2 *order book* settles in pUSD, but
 * the conditional-tokens contract is collateralised in USDC.e. Confirmed twice:
 * Polymarket's reference `mint.ts` passes this exact address, and the live
 * `clobRewards[].assetAddress` returned by the Gamma API is the same token.
 * Getting this wrong makes every split revert.
 */
export const CTF_COLLATERAL = USDCE_POLYGON;

/**
 * NEG-RISK markets use a DIFFERENT collateral inside the CTF.
 *
 * The NegRiskAdapter takes your USDC.e (`col()`) and wraps it into WrappedCollateral
 * (`wcol()`), and it is the WRAPPED token that collateralises the conditional
 * tokens. So position ids for a neg-risk market must be derived against THIS
 * address, not USDC.e.
 *
 * This is not cosmetic. Verified against Polygon mainnet by deriving position ids
 * and comparing to the token ids Polymarket publishes:
 *
 *     non-negRisk + USDC.e            -> 4/4 match
 *     negRisk     + WrappedCollateral -> 4/4 match
 *     negRisk     + USDC.e            -> 0/6 match   (silently wrong ids)
 *
 * Roughly half of all live markets are neg-risk. Using USDC.e for them would make
 * every balance read return zero and every hedge check quietly meaningless.
 */
export const NEG_RISK_WRAPPED_COLLATERAL =
  "0x3A3BD7bb9528E159577F7C2e685CC81A765002E2" as const;

/** The collateral that actually backs the CTF positions for this market type. */
export function collateralFor(negRisk: boolean): `0x${string}` {
  return negRisk ? NEG_RISK_WRAPPED_COLLATERAL : CTF_COLLATERAL;
}

/** USDC.e has 6 decimals. 1 share == 1e6 units == $1.00 of collateral. */
export const COLLATERAL_DECIMALS = 6;

/** Binary market: indexSet 1 = outcome[0] (YES), indexSet 2 = outcome[1] (NO). */
export const BINARY_PARTITION = [1n, 2n] as const;
export const YES_INDEX_SET = 1n;
export const NO_INDEX_SET = 2n;

/** bytes32(0) — we always split from the top level, never a nested collection. */
export const ROOT_COLLECTION_ID =
  "0x0000000000000000000000000000000000000000000000000000000000000000" as const;

const CHAIN: ChainKey = "polygon";

// ── ABIs (only what we call) ────────────────────────────────────────────────

const CTF_ABI = [
  {
    type: "function",
    name: "splitPosition",
    stateMutability: "nonpayable",
    inputs: [
      { name: "collateralToken", type: "address" },
      { name: "parentCollectionId", type: "bytes32" },
      { name: "conditionId", type: "bytes32" },
      { name: "partition", type: "uint256[]" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "mergePositions",
    stateMutability: "nonpayable",
    inputs: [
      { name: "collateralToken", type: "address" },
      { name: "parentCollectionId", type: "bytes32" },
      { name: "conditionId", type: "bytes32" },
      { name: "partition", type: "uint256[]" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "redeemPositions",
    stateMutability: "nonpayable",
    inputs: [
      { name: "collateralToken", type: "address" },
      { name: "parentCollectionId", type: "bytes32" },
      { name: "conditionId", type: "bytes32" },
      { name: "indexSets", type: "uint256[]" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "getCollectionId",
    stateMutability: "view",
    inputs: [
      { name: "parentCollectionId", type: "bytes32" },
      { name: "conditionId", type: "bytes32" },
      { name: "indexSet", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bytes32" }],
  },
  {
    type: "function",
    name: "getPositionId",
    stateMutability: "pure",
    inputs: [
      { name: "collateralToken", type: "address" },
      { name: "collectionId", type: "bytes32" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [
      { name: "owner", type: "address" },
      { name: "id", type: "uint256" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "payoutDenominator",
    stateMutability: "view",
    inputs: [{ name: "", type: "bytes32" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

/**
 * NegRiskAdapter takes only (conditionId, amount) — it pulls your USDC.e, wraps it
 * into WrappedCollateral, and drives the CTF itself. Note the different redeem
 * shape: it takes per-outcome AMOUNTS, not index sets.
 */
const NEG_RISK_ABI = [
  {
    type: "function",
    name: "splitPosition",
    stateMutability: "nonpayable",
    inputs: [
      { name: "_conditionId", type: "bytes32" },
      { name: "_amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "mergePositions",
    stateMutability: "nonpayable",
    inputs: [
      { name: "_conditionId", type: "bytes32" },
      { name: "_amount", type: "uint256" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "redeemPositions",
    stateMutability: "nonpayable",
    inputs: [
      { name: "_conditionId", type: "bytes32" },
      { name: "_amounts", type: "uint256[]" },
    ],
    outputs: [],
  },
] as const;

const ERC20_ABI = [
  {
    type: "function",
    name: "allowance",
    stateMutability: "view",
    inputs: [
      { name: "owner", type: "address" },
      { name: "spender", type: "address" },
    ],
    outputs: [{ name: "", type: "uint256" }],
  },
  {
    type: "function",
    name: "approve",
    stateMutability: "nonpayable",
    inputs: [
      { name: "spender", type: "address" },
      { name: "amount", type: "uint256" },
    ],
    outputs: [{ name: "", type: "bool" }],
  },
  {
    type: "function",
    name: "balanceOf",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [{ name: "", type: "uint256" }],
  },
] as const;

// ── plumbing (mirrors onchain-signer.server.ts) ─────────────────────────────

function rpcUrls(): string[] {
  const cfg = CHAINS[CHAIN];
  const envUrl = process.env[cfg.rpcEnv];
  return Array.from(
    new Set([envUrl, ...cfg.fallbackRpcs, cfg.defaultRpc].filter((u): u is string => !!u)),
  );
}

async function transport() {
  const { fallback, http } = await import("viem");
  return fallback(
    rpcUrls().map((url) => http(url, { batch: false, retryCount: 1, timeout: 15_000 })),
    { rank: false },
  );
}

async function clients(privateKey?: `0x${string}`) {
  const { createPublicClient, createWalletClient } = await import("viem");
  const { privateKeyToAccount } = await import("viem/accounts");
  const { polygon } = await import("viem/chains");
  const t = await transport();
  const pub = createPublicClient({ chain: polygon, transport: t });
  const account = privateKey ? privateKeyToAccount(privateKey) : undefined;
  const wallet = account
    ? createWalletClient({ account, chain: polygon, transport: t })
    : undefined;
  return { pub, wallet, account, chain: polygon };
}

/** Normalise a Polymarket conditionId into a 0x-prefixed bytes32. */
export function asBytes32(conditionId: string): `0x${string}` {
  const hex = conditionId.startsWith("0x") ? conditionId.slice(2) : conditionId;
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error(`conditionId is not bytes32: ${conditionId}`);
  }
  return `0x${hex.toLowerCase()}` as `0x${string}`;
}

/** Shares → on-chain units. 1 share = $1.00 of collateral = 1e6 units. */
export function toUnits(shares: number): bigint {
  if (!(shares > 0)) throw new Error(`amount must be > 0, got ${shares}`);
  // Round to 6dp before scaling so float noise can never mint a dust remainder.
  return BigInt(Math.round(shares * 10 ** COLLATERAL_DECIMALS));
}

export function fromUnits(units: bigint): number {
  return Number(units) / 10 ** COLLATERAL_DECIMALS;
}

export type CtfAction = "split" | "merge" | "redeem";

export type CtfResult = {
  ok: boolean;
  action: CtfAction;
  /** True when we only simulated — nothing was sent to the chain. */
  dryRun: boolean;
  /** Present only when actually broadcast. */
  txHash?: `0x${string}`;
  /** Gas the simulation says this will cost. */
  gasEstimate?: string;
  conditionId: string;
  shares: number;
  negRisk: boolean;
  error?: string;
};

/**
 * Ensure the CTF (or NegRiskAdapter) can pull our collateral.
 * Approves MaxUint256 once, exactly as Polymarket's reference client does.
 */
export async function ensureCollateralAllowance(opts: {
  privateKey: `0x${string}`;
  negRisk: boolean;
  broadcast?: boolean;
}): Promise<{ ok: boolean; needed: boolean; txHash?: `0x${string}`; error?: string }> {
  const { maxUint256 } = await import("viem");
  const { pub, wallet, account, chain } = await clients(opts.privateKey);
  if (!wallet || !account) return { ok: false, needed: false, error: "no signer" };

  const spender = opts.negRisk ? NEG_RISK_ADAPTER : CTF_ADDRESS;

  const current = (await pub.readContract({
    address: CTF_COLLATERAL,
    abi: ERC20_ABI,
    functionName: "allowance",
    args: [account.address, spender],
  })) as bigint;

  // Anything above a very large threshold is effectively unlimited already.
  if (current > maxUint256 / 2n) return { ok: true, needed: false };
  if (!opts.broadcast) return { ok: true, needed: true };

  const txHash = await wallet.writeContract({
    account,
    chain,
    address: CTF_COLLATERAL,
    abi: ERC20_ABI,
    functionName: "approve",
    args: [spender, maxUint256],
  });
  await pub.waitForTransactionReceipt({ hash: txHash });
  return { ok: true, needed: true, txHash };
}

/**
 * SPLIT — $N USDC.e → N YES + N NO, atomically.
 *
 * This is the atomic both-legs acquisition. It cannot partially fill: either you
 * get the whole hedged set or the transaction reverts and you keep your money.
 *
 * DRY RUN BY DEFAULT. Pass `broadcast: true` to actually spend.
 */
export async function splitPosition(opts: {
  privateKey: `0x${string}`;
  conditionId: string;
  /** Shares to mint. Costs exactly this many dollars of USDC.e. */
  shares: number;
  negRisk?: boolean;
  broadcast?: boolean;
}): Promise<CtfResult> {
  const negRisk = !!opts.negRisk;
  const base: CtfResult = {
    ok: false,
    action: "split",
    dryRun: !opts.broadcast,
    conditionId: opts.conditionId,
    shares: opts.shares,
    negRisk,
  };

  try {
    const conditionId = asBytes32(opts.conditionId);
    const amount = toUnits(opts.shares);
    const { pub, wallet, account, chain } = await clients(opts.privateKey);
    if (!wallet || !account) return { ...base, error: "no signer" };

    // Refuse before we spend gas if the collateral simply is not there.
    const bal = (await pub.readContract({
      address: CTF_COLLATERAL,
      abi: ERC20_ABI,
      functionName: "balanceOf",
      args: [account.address],
    })) as bigint;
    if (bal < amount) {
      return {
        ...base,
        error: `insufficient USDC.e: have $${fromUnits(bal).toFixed(2)}, need $${opts.shares.toFixed(2)}`,
      };
    }

    const allowance = await ensureCollateralAllowance({
      privateKey: opts.privateKey,
      negRisk,
      broadcast: opts.broadcast,
    });
    if (!allowance.ok) return { ...base, error: allowance.error ?? "allowance failed" };
    if (allowance.needed && !opts.broadcast) {
      // A dry run cannot simulate the split without the approval in place, and we
      // will not send the approval either. Say so plainly rather than guessing.
      return {
        ...base,
        ok: true,
        error: "DRY RUN: collateral approval required first (would approve, then split)",
      };
    }

    // ALWAYS simulate. This is what turns a silent on-chain revert into a
    // readable error before any money moves.
    const sim = negRisk
      ? await pub.simulateContract({
          account,
          address: NEG_RISK_ADAPTER,
          abi: NEG_RISK_ABI,
          functionName: "splitPosition",
          args: [conditionId, amount],
        })
      : await pub.simulateContract({
          account,
          address: CTF_ADDRESS,
          abi: CTF_ABI,
          functionName: "splitPosition",
          args: [CTF_COLLATERAL, ROOT_COLLECTION_ID, conditionId, [...BINARY_PARTITION], amount],
        });

    const gas = await pub
      .estimateContractGas({
        account,
        address: negRisk ? NEG_RISK_ADAPTER : CTF_ADDRESS,
        abi: negRisk ? NEG_RISK_ABI : CTF_ABI,
        functionName: "splitPosition",
        args: negRisk
          ? [conditionId, amount]
          : [CTF_COLLATERAL, ROOT_COLLECTION_ID, conditionId, [...BINARY_PARTITION], amount],
      } as never)
      .catch(() => 0n);

    if (!opts.broadcast) {
      return { ...base, ok: true, gasEstimate: gas.toString() };
    }

    const txHash = await wallet.writeContract({ ...sim.request, account, chain } as never);
    const receipt = await pub.waitForTransactionReceipt({ hash: txHash });
    if (receipt.status !== "success") {
      return { ...base, dryRun: false, txHash, error: "transaction reverted" };
    }

    console.log(
      `[ctf] SPLIT ${opts.shares} sets ($${opts.shares.toFixed(2)}) → ` +
        `${opts.shares} YES + ${opts.shares} NO — hedged, tx=${txHash}`,
    );
    return { ...base, ok: true, dryRun: false, txHash, gasEstimate: gas.toString() };
  } catch (e) {
    return { ...base, error: (e as Error).message };
  }
}

/**
 * MERGE — N YES + N NO → $N USDC.e, atomically.
 *
 * The guaranteed exit. It pays exactly $1.00 per set, which is NOT a market
 * price and cannot slip. Requires holding both legs in equal quantity.
 *
 * DRY RUN BY DEFAULT.
 */
export async function mergePositions(opts: {
  privateKey: `0x${string}`;
  conditionId: string;
  shares: number;
  negRisk?: boolean;
  broadcast?: boolean;
}): Promise<CtfResult> {
  const negRisk = !!opts.negRisk;
  const base: CtfResult = {
    ok: false,
    action: "merge",
    dryRun: !opts.broadcast,
    conditionId: opts.conditionId,
    shares: opts.shares,
    negRisk,
  };

  try {
    const conditionId = asBytes32(opts.conditionId);
    const amount = toUnits(opts.shares);
    const { pub, wallet, account, chain } = await clients(opts.privateKey);
    if (!wallet || !account) return { ...base, error: "no signer" };

    // A merge needs BOTH legs. Check on-chain before we try, so the failure is
    // a clear message instead of an opaque revert.
    const held = await getSetBalances({
      owner: account.address,
      conditionId: opts.conditionId,
      negRisk,
    });
    if (held.yes < opts.shares - 1e-9 || held.no < opts.shares - 1e-9) {
      return {
        ...base,
        error:
          `cannot merge ${opts.shares} sets — hold ${held.yes} YES / ${held.no} NO. ` +
          `A merge consumes an EQUAL number of both legs.`,
      };
    }

    const sim = negRisk
      ? await pub.simulateContract({
          account,
          address: NEG_RISK_ADAPTER,
          abi: NEG_RISK_ABI,
          functionName: "mergePositions",
          args: [conditionId, amount],
        })
      : await pub.simulateContract({
          account,
          address: CTF_ADDRESS,
          abi: CTF_ABI,
          functionName: "mergePositions",
          args: [CTF_COLLATERAL, ROOT_COLLECTION_ID, conditionId, [...BINARY_PARTITION], amount],
        });

    if (!opts.broadcast) return { ...base, ok: true };

    const txHash = await wallet.writeContract({ ...sim.request, account, chain } as never);
    const receipt = await pub.waitForTransactionReceipt({ hash: txHash });
    if (receipt.status !== "success") {
      return { ...base, dryRun: false, txHash, error: "transaction reverted" };
    }

    console.log(`[ctf] MERGE ${opts.shares} sets → $${opts.shares.toFixed(2)} USDC.e tx=${txHash}`);
    return { ...base, ok: true, dryRun: false, txHash };
  } catch (e) {
    return { ...base, error: (e as Error).message };
  }
}

/**
 * REDEEM — after the market resolves, convert outcome tokens to collateral.
 * The winner pays $1.00/share, the loser pays $0.00. A complete set therefore
 * still redeems for exactly $1.00/set.
 *
 * DRY RUN BY DEFAULT.
 */
export async function redeemPositions(opts: {
  privateKey: `0x${string}`;
  conditionId: string;
  negRisk?: boolean;
  broadcast?: boolean;
}): Promise<CtfResult> {
  const negRisk = !!opts.negRisk;
  const base: CtfResult = {
    ok: false,
    action: "redeem",
    dryRun: !opts.broadcast,
    conditionId: opts.conditionId,
    shares: 0,
    negRisk,
  };

  try {
    const conditionId = asBytes32(opts.conditionId);
    const { pub, wallet, account, chain } = await clients(opts.privateKey);
    if (!wallet || !account) return { ...base, error: "no signer" };

    // payoutDenominator is 0 until the oracle reports. Redeeming early reverts.
    const denom = (await pub.readContract({
      address: CTF_ADDRESS,
      abi: CTF_ABI,
      functionName: "payoutDenominator",
      args: [conditionId],
    })) as bigint;
    if (denom === 0n) {
      return { ...base, error: "market has not resolved yet (payoutDenominator = 0)" };
    }

    // Neg-risk redeems through the adapter and takes per-outcome AMOUNTS; the
    // plain CTF takes INDEX SETS. Same idea, different call.
    const held = await getSetBalances({
      owner: account.address,
      conditionId: opts.conditionId,
      negRisk,
    });
    base.shares = held.hedged;

    const sim = negRisk
      ? await pub.simulateContract({
          account,
          address: NEG_RISK_ADAPTER,
          abi: NEG_RISK_ABI,
          functionName: "redeemPositions",
          args: [conditionId, [toUnits(Math.max(held.yes, 1e-6)), toUnits(Math.max(held.no, 1e-6))]],
        })
      : await pub.simulateContract({
          account,
          address: CTF_ADDRESS,
          abi: CTF_ABI,
          functionName: "redeemPositions",
          args: [CTF_COLLATERAL, ROOT_COLLECTION_ID, conditionId, [...BINARY_PARTITION]],
        });

    if (!opts.broadcast) return { ...base, ok: true };

    const txHash = await wallet.writeContract({ ...sim.request, account, chain } as never);
    const receipt = await pub.waitForTransactionReceipt({ hash: txHash });
    if (receipt.status !== "success") {
      return { ...base, dryRun: false, txHash, error: "transaction reverted" };
    }

    console.log(`[ctf] REDEEM condition=${opts.conditionId.slice(0, 10)} tx=${txHash}`);
    return { ...base, ok: true, dryRun: false, txHash };
  } catch (e) {
    return { ...base, error: (e as Error).message };
  }
}

/**
 * Derive the ERC-1155 position ids for both outcomes of a binary market.
 *
 * Read straight from the contract rather than recomputed locally, so the ids we
 * check balances against are the ids the chain actually uses. `negRisk` selects
 * the right collateral — get it wrong and you get plausible-looking ids that
 * belong to nothing (see NEG_RISK_WRAPPED_COLLATERAL).
 *
 * Verified against mainnet: these reproduce Polymarket's published clobTokenIds
 * exactly, for both market types.
 */
export async function getPositionIds(
  conditionId: string,
  negRisk = false,
): Promise<{ yes: bigint; no: bigint }> {
  const cid = asBytes32(conditionId);
  const collateral = collateralFor(negRisk);
  const { pub } = await clients();

  const [yesCollection, noCollection] = (await Promise.all([
    pub.readContract({
      address: CTF_ADDRESS,
      abi: CTF_ABI,
      functionName: "getCollectionId",
      args: [ROOT_COLLECTION_ID, cid, YES_INDEX_SET],
    }),
    pub.readContract({
      address: CTF_ADDRESS,
      abi: CTF_ABI,
      functionName: "getCollectionId",
      args: [ROOT_COLLECTION_ID, cid, NO_INDEX_SET],
    }),
  ])) as [`0x${string}`, `0x${string}`];

  const [yes, no] = (await Promise.all([
    pub.readContract({
      address: CTF_ADDRESS,
      abi: CTF_ABI,
      functionName: "getPositionId",
      args: [collateral, yesCollection],
    }),
    pub.readContract({
      address: CTF_ADDRESS,
      abi: CTF_ABI,
      functionName: "getPositionId",
      args: [collateral, noCollection],
    }),
  ])) as [bigint, bigint];

  return { yes, no };
}

/**
 * The truth check. Reads the ERC-1155 balances straight from the chain, so the
 * hedge is verified against the CONTRACT rather than against our own database —
 * which is the entire point of doing this on-chain. A database can drift; the
 * chain cannot.
 *
 * `hedged`   = complete sets actually held: min(yes, no). Worth exactly $1.00 each.
 * `unhedged` = directional exposure. In a delta-neutral engine this MUST be 0.
 *              Any non-zero value is real money at risk of going to zero.
 */
export async function getSetBalances(opts: {
  owner: `0x${string}`;
  conditionId: string;
  negRisk?: boolean;
}): Promise<{ yes: number; no: number; hedged: number; unhedged: number }> {
  const ids = await getPositionIds(opts.conditionId, !!opts.negRisk);
  const { pub } = await clients();

  const [yesRaw, noRaw] = (await Promise.all([
    pub.readContract({
      address: CTF_ADDRESS,
      abi: CTF_ABI,
      functionName: "balanceOf",
      args: [opts.owner, ids.yes],
    }),
    pub.readContract({
      address: CTF_ADDRESS,
      abi: CTF_ABI,
      functionName: "balanceOf",
      args: [opts.owner, ids.no],
    }),
  ])) as [bigint, bigint];

  const yes = fromUnits(yesRaw);
  const no = fromUnits(noRaw);
  return {
    yes,
    no,
    hedged: Math.min(yes, no),
    unhedged: Math.abs(yes - no),
  };
}

/** True once the oracle has reported and redeemPositions will succeed. */
export async function isResolved(conditionId: string): Promise<boolean> {
  const { pub } = await clients();
  const denom = (await pub.readContract({
    address: CTF_ADDRESS,
    abi: CTF_ABI,
    functionName: "payoutDenominator",
    args: [asBytes32(conditionId)],
  })) as bigint;
  return denom > 0n;
}
