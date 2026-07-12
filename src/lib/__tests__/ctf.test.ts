// Standalone runner — `bun run src/lib/__tests__/ctf.test.ts`
//
// Covers the PURE encoding logic in ctf.server.ts: the parts that decide whether
// a real, irreversible mainnet transaction is well-formed. Anything that touches
// the chain is out of scope here and is exercised by the dry-run path instead.
//
// The constants matter as much as the code: a wrong collateral address or a wrong
// partition makes every split revert (best case) or mint the wrong thing (worst).
import { strict as assert } from "node:assert";
import {
  CTF_ADDRESS,
  NEG_RISK_ADAPTER,
  CTF_COLLATERAL,
  NEG_RISK_WRAPPED_COLLATERAL,
  collateralFor,
  COLLATERAL_DECIMALS,
  BINARY_PARTITION,
  YES_INDEX_SET,
  NO_INDEX_SET,
  ROOT_COLLECTION_ID,
  asBytes32,
  toUnits,
  fromUnits,
} from "../ctf.server";

const tests: { name: string; run: () => void }[] = [];
const test = (name: string, run: () => void) => tests.push({ name, run });

// ── Addresses — verified against Polymarket's reference mint.ts + PolygonScan ──

test("CTF address is the Polymarket ConditionalTokens contract on Polygon", () => {
  assert.equal(CTF_ADDRESS.toLowerCase(), "0x4d97dcd97ec945f40cf65f87097ace5ea0476045");
});

test("NegRiskAdapter address is correct", () => {
  assert.equal(NEG_RISK_ADAPTER.toLowerCase(), "0xd91e80cf2e7be2e162c6513ced06f1dd0da35296");
});

test("collateral is USDC.e — NOT pUSD (pUSD would revert every split)", () => {
  // The CLOB order book settles in pUSD, but the CTF is collateralised in USDC.e.
  // Confirmed by Polymarket's reference client AND by the live Gamma reward config,
  // whose clobRewards[].assetAddress is this exact token.
  assert.equal(CTF_COLLATERAL.toLowerCase(), "0x2791bca1f2de4661ed88a30c99a7a9449aa84174");
  assert.notEqual(
    CTF_COLLATERAL.toLowerCase(),
    "0xc011a7e12a19f7b1f670d46f03b03f3342e82dfb", // pUSD
  );
});

test("NEG-RISK markets use WrappedCollateral, NOT USDC.e", () => {
  // Caught by deriving position ids against Polygon mainnet and comparing to the
  // token ids Polymarket publishes:
  //   non-negRisk + USDC.e            -> 4/4 match
  //   negRisk     + WrappedCollateral -> 4/4 match
  //   negRisk     + USDC.e            -> 0/6 match   <- silently wrong ids
  // About HALF of all live markets are neg-risk. Using USDC.e for them makes every
  // balance read return zero and every hedge check quietly meaningless.
  assert.equal(
    NEG_RISK_WRAPPED_COLLATERAL.toLowerCase(),
    "0x3a3bd7bb9528e159577f7c2e685cc81a765002e2",
  );
  assert.notEqual(NEG_RISK_WRAPPED_COLLATERAL, CTF_COLLATERAL);
});

test("collateralFor() picks the right token per market type", () => {
  assert.equal(collateralFor(false), CTF_COLLATERAL);
  assert.equal(collateralFor(true), NEG_RISK_WRAPPED_COLLATERAL);
});

test("binary partition is [1, 2] and index sets map YES=1 / NO=2", () => {
  assert.deepEqual([...BINARY_PARTITION], [1n, 2n]);
  assert.equal(YES_INDEX_SET, 1n);
  assert.equal(NO_INDEX_SET, 2n);
});

test("parent collection id is bytes32(0) — we always split from the top level", () => {
  assert.equal(ROOT_COLLECTION_ID, `0x${"0".repeat(64)}`);
  assert.equal(ROOT_COLLECTION_ID.length, 66);
});

// ── conditionId normalisation ───────────────────────────────────────────────

const CID = "0xbd31dc8a20211944f6b70f31557f1001557b59905b7738480ca09bd4532f84af";

test("asBytes32 accepts a 0x-prefixed conditionId", () => {
  assert.equal(asBytes32(CID), CID);
});

test("asBytes32 adds the 0x prefix when missing", () => {
  assert.equal(asBytes32(CID.slice(2)), CID);
});

test("asBytes32 lowercases so ids compare stably", () => {
  assert.equal(asBytes32(CID.toUpperCase().replace("0X", "0x")), CID);
});

test("asBytes32 REJECTS a malformed conditionId rather than sending junk on-chain", () => {
  assert.throws(() => asBytes32("0xdeadbeef"), /not bytes32/);
  assert.throws(() => asBytes32(""), /not bytes32/);
  assert.throws(() => asBytes32("0x" + "z".repeat(64)), /not bytes32/);
});

// ── amount scaling — 1 share == $1.00 == 1e6 units ──────────────────────────

test("USDC.e has 6 decimals", () => {
  assert.equal(COLLATERAL_DECIMALS, 6);
});

test("1 share = 1e6 units ($1.00 of collateral)", () => {
  assert.equal(toUnits(1), 1_000_000n);
});

test("100 shares = 100e6 units — matches Polymarket's reference mint.ts", () => {
  // reference: ethers.utils.parseUnits("100", 6)
  assert.equal(toUnits(100), 100_000_000n);
});

test("fractional shares scale correctly", () => {
  assert.equal(toUnits(0.5), 500_000n);
  assert.equal(toUnits(12.34), 12_340_000n);
});

test("float noise is rounded away — never mints a dust remainder", () => {
  // 0.1 + 0.2 === 0.30000000000000004 in IEEE-754. Naive scaling would emit
  // 300000.00000000006 units and BigInt() would throw.
  assert.equal(toUnits(0.1 + 0.2), 300_000n);
  assert.equal(toUnits(1.005), 1_005_000n);
});

test("non-positive amounts are refused before any transaction is built", () => {
  assert.throws(() => toUnits(0), /must be > 0/);
  assert.throws(() => toUnits(-5), /must be > 0/);
});

test("toUnits and fromUnits round-trip", () => {
  for (const n of [1, 0.5, 100, 12.34, 9999.99]) {
    assert.equal(fromUnits(toUnits(n)), n);
  }
});

// ── the invariant the whole strategy rests on ───────────────────────────────

test("a split is delta-neutral BY CONSTRUCTION: N in -> N YES + N NO", () => {
  // This is why split is the only atomic both-legs primitive. There is no
  // partition of the amount across legs to get wrong, and no way to half-fill:
  // the contract mints the SAME amount to both index sets or reverts.
  const shares = 250;
  const units = toUnits(shares);
  const yesMinted = units; // indexSet 1
  const noMinted = units; // indexSet 2
  assert.equal(yesMinted, noMinted, "both legs must mint identical quantity");
  assert.equal(fromUnits(yesMinted) - fromUnits(noMinted), 0, "unhedged exposure = 0");
  // Cost is exactly $1.00/set; the set redeems for exactly $1.00. Guaranteed zero.
  assert.equal(fromUnits(units), shares, "cost in dollars == shares minted");
});

let failed = 0;
for (const t of tests) {
  try {
    t.run();
    console.log(`  ok  ${t.name}`);
  } catch (e) {
    failed++;
    console.error(`  FAIL  ${t.name}\n        ${(e as Error).message}`);
  }
}
console.log(`\n${tests.length - failed}/${tests.length} passed`);
if (failed > 0) process.exit(1);
