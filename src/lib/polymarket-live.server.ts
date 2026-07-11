import { Wallet } from "ethers";
import {
  Chain,
  ClobClient,
  SignatureTypeV2,
  createL1Headers,
} from "@polymarket/clob-client-v2";
import { decryptSecret } from "./key-vault.server";

const CLOB_HOST = "https://clob.polymarket.com";
const CREATE_API_KEY_PATH = "/auth/api-key";
const DERIVE_API_KEY_PATH = "/auth/derive-api-key";

type LocalOrder = {
  id: string;
  wallet_id: string;
  market_id: string;
  external_id: string | null;
  side: "BUY" | "SELL";
  price: number | string;
  size: number | string;
  filled: number | string;
  status: string;
  token_id: string | null;
  outcome?: string | null;
};

type ClobTrade = {
  id?: string;
  taker_order_id?: string;
  market?: string;
  asset_id?: string;
  side?: "BUY" | "SELL";
  size?: string;
  fee_rate_bps?: string;
  price?: string;
  status?: string;
  maker_orders?: Array<{
    order_id?: string;
    matched_amount?: string;
    price?: string;
    fee_rate_bps?: string;
    asset_id?: string;
    side?: "BUY" | "SELL";
  }>;
};

type ApiCreds = { key: string; secret: string; passphrase: string };

/** In-memory L2 creds cache (per EOA). Avoids hammering /auth on every tick. */
const credsCache = new Map<string, { creds: ApiCreds; exp: number }>();
const CREDS_TTL_MS = 30 * 60_000;

function normalizeApiCreds(raw: any): ApiCreds | null {
  if (!raw || typeof raw !== "object") return null;
  // V2 client maps apiKey → key; tolerate raw CLOB shapes + nested data.
  const src = raw.data && typeof raw.data === "object" ? raw.data : raw;
  const key = src.key ?? src.apiKey ?? src.api_key;
  const secret = src.secret ?? src.apiSecret ?? src.api_secret;
  const passphrase = src.passphrase ?? src.apiPassphrase ?? src.pass_phrase;
  if (
    typeof key === "string" &&
    key.length > 0 &&
    typeof secret === "string" &&
    secret.length > 0 &&
    typeof passphrase === "string" &&
    passphrase.length > 0
  ) {
    return { key, secret, passphrase };
  }
  return null;
}

function clobPayloadError(raw: any): string | null {
  if (!raw || typeof raw !== "object") return null;
  if (typeof raw.error === "string" && raw.error) return raw.error;
  if (typeof raw.errorMsg === "string" && raw.errorMsg) return raw.errorMsg;
  if (typeof raw.message === "string" && raw.message) return raw.message;
  if (raw.error != null && typeof raw.error !== "string") {
    try {
      return JSON.stringify(raw.error);
    } catch {
      /* ignore */
    }
  }
  return null;
}

/**
 * Call CLOB auth endpoints directly so error bodies are not stripped
 * (SDK createApiKey maps only apiKey/secret/passphrase and drops `error`).
 * Prefer axios (via dynamic import) — undici fetch often ECONNRESETs on /auth/*.
 */
async function clobAuthJson(
  method: "GET" | "POST",
  path: string,
  headers: Record<string, string>,
): Promise<any> {
  const url = `${CLOB_HOST}${path}`;
  const hdrs = {
    ...headers,
    Accept: "application/json",
    "Content-Type": "application/json",
    "User-Agent": "polyboot-clob/1.0",
  };

  try {
    const axios = (await import("axios")).default;
    const res = await axios({
      method,
      url,
      headers: hdrs,
      timeout: 12_000,
      validateStatus: () => true,
    });
    if (res.data == null || res.data === "") {
      return { error: `CLOB ${path} HTTP ${res.status} (empty body)`, status: res.status };
    }
    if (typeof res.data === "string") {
      try {
        return JSON.parse(res.data);
      } catch {
        return { error: res.data, status: res.status };
      }
    }
    return { ...res.data, status: res.status };
  } catch (axiosErr) {
    // Fallback: fetch with short retries
    let last: any = { error: (axiosErr as Error).message };
    for (let i = 0; i < 2; i++) {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 10_000);
        const r = await fetch(url, { method, headers: hdrs, signal: ctrl.signal });
        clearTimeout(t);
        const text = await r.text();
        try {
          const j = text ? JSON.parse(text) : {};
          return { ...j, status: r.status };
        } catch {
          return { error: text || `HTTP ${r.status}`, status: r.status };
        }
      } catch (e) {
        last = { error: (e as Error).message };
        await new Promise((r) => setTimeout(r, 300 * (i + 1)));
      }
    }
    return last;
  }
}

async function resolveApiCreds(signer: Wallet, address: string): Promise<ApiCreds> {
  const cacheKey = address.toLowerCase();
  const hit = credsCache.get(cacheKey);
  if (hit && hit.exp > Date.now()) return hit.creds;

  // Preferred path: official SDK (stable HMAC secret shape)
  try {
    const boot = new ClobClient({
      host: CLOB_HOST,
      chain: Chain.POLYGON,
      signer: signer as any,
      retryOnError: true,
    });
    if (typeof (boot as any).createOrDeriveApiKey === "function") {
      const raw = await (boot as any).createOrDeriveApiKey();
      const viaSdk = normalizeApiCreds(raw);
      if (viaSdk) {
        credsCache.set(cacheKey, { creds: viaSdk, exp: Date.now() + CREDS_TTL_MS });
        return viaSdk;
      }
    }
  } catch (e) {
    // fall through to manual L1 create/derive
    console.warn("[clob] createOrDeriveApiKey failed, trying L1 auth:", (e as Error).message);
  }

  const attempts = 3;
  let lastErr = "unknown";

  for (let i = 0; i < attempts; i++) {
    try {
      const l1Headers = await createL1Headers(signer as any, Chain.POLYGON, undefined, undefined);
      const headerMap: Record<string, string> = {
        POLY_ADDRESS: String(l1Headers.POLY_ADDRESS ?? ""),
        POLY_SIGNATURE: String(l1Headers.POLY_SIGNATURE ?? ""),
        POLY_TIMESTAMP: String(l1Headers.POLY_TIMESTAMP ?? ""),
        POLY_NONCE: String(l1Headers.POLY_NONCE ?? "0"),
      };

      // 1) CREATE
      const created = await clobAuthJson("POST", CREATE_API_KEY_PATH, headerMap);
      let creds = normalizeApiCreds(created);
      if (creds) {
        credsCache.set(cacheKey, { creds, exp: Date.now() + CREDS_TTL_MS });
        return creds;
      }

      // 2) DERIVE (key already exists, or create returned non-cred payload)
      // Fresh headers — timestamp must be current for L1 auth
      const l1Headers2 = await createL1Headers(signer as any, Chain.POLYGON, undefined, undefined);
      const headerMap2: Record<string, string> = {
        POLY_ADDRESS: String(l1Headers2.POLY_ADDRESS ?? ""),
        POLY_SIGNATURE: String(l1Headers2.POLY_SIGNATURE ?? ""),
        POLY_TIMESTAMP: String(l1Headers2.POLY_TIMESTAMP ?? ""),
        POLY_NONCE: String(l1Headers2.POLY_NONCE ?? "0"),
      };
      const derived = await clobAuthJson("GET", DERIVE_API_KEY_PATH, headerMap2);
      creds = normalizeApiCreds(derived);
      if (creds) {
        credsCache.set(cacheKey, { creds, exp: Date.now() + CREDS_TTL_MS });
        return creds;
      }

      lastErr =
        clobPayloadError(derived) ||
        clobPayloadError(created) ||
        `empty API key response (create status=${created?.status ?? "?"}, derive status=${derived?.status ?? "?"})`;
    } catch (e) {
      lastErr = (e as Error).message || String(e);
    }

    await new Promise((r) => setTimeout(r, 500 * (i + 1)));
  }

  const human = humanizePolymarketError(String(lastErr));
  throw new Error(`Polymarket API key failed for ${address.slice(0, 10)}…: ${human}`);
}

export type LiveClobClientOpts = {
  /** Deposit wallet / Safe / proxy that holds pUSD (order maker). Defaults to EOA. */
  funderAddress?: string | null;
  /**
   * 0=EOA, 1=POLY_PROXY, 2=GNOSIS_SAFE, 3=POLY_1271 (deposit wallet).
   * New Polymarket API users must use 3 + a deployed deposit wallet.
   */
  signatureType?: number | null;
};

function resolveSignatureType(raw: number | null | undefined): SignatureTypeV2 {
  if (raw === 1) return SignatureTypeV2.POLY_PROXY;
  if (raw === 2) return SignatureTypeV2.POLY_GNOSIS_SAFE;
  if (raw === 3) return SignatureTypeV2.POLY_1271;
  // Env override for deposit-wallet accounts
  const envSig = Number(process.env.POLYMARKET_SIGNATURE_TYPE ?? "");
  if (envSig === 1) return SignatureTypeV2.POLY_PROXY;
  if (envSig === 2) return SignatureTypeV2.POLY_GNOSIS_SAFE;
  if (envSig === 3) return SignatureTypeV2.POLY_1271;
  return SignatureTypeV2.EOA;
}

export type LiveClobClient = {
  signer: Wallet;
  client: ClobClient;
  address: string;
  funderAddress: string;
  signatureType: SignatureTypeV2;
  /** Last successful CLOB collateral read (pUSD). May be null if not probed. */
  clobUsd?: number;
};

/**
 * Build an authenticated Polymarket CLOB v2 client for a wallet private key.
 * Uses @polymarket/clob-client-v2 (required after April 2026 CLOB V2 cutover).
 *
 * IMPORTANT (CLOB V2): bare EOAs are often rejected with
 * "maker address not allowed, please use the deposit wallet flow".
 * New API trading needs a deposit wallet (POLY_1271) as funder + pUSD there.
 *
 * When signatureType is not forced, we probe EOA then POLY_1271 balances and
 * pick the mode with the higher venue collateral (avoids false "CLOB $0").
 */
export async function createLiveClobClient(
  encryptedPrivateKey: string,
  opts: LiveClobClientOpts = {},
): Promise<LiveClobClient> {
  if (!encryptedPrivateKey) {
    throw new Error("Wallet is watch-only (no signing key)");
  }
  let pk: string;
  try {
    pk = decryptSecret(encryptedPrivateKey);
  } catch (e) {
    throw new Error(
      `Wallet key decrypt failed — check WALLET_ENCRYPTION_KEY matches the key used at import (${(e as Error).message})`,
    );
  }
  if (!pk || pk.length < 64) {
    throw new Error("Decrypted private key is empty or invalid");
  }
  const pkHex = (pk.startsWith("0x") ? pk : `0x${pk}`).trim();
  const signer = new Wallet(pkHex);

  const creds = await resolveApiCreds(signer, signer.address);
  if (!creds.secret || !creds.key) {
    throw new Error("CLOB API credentials missing secret/key — re-import wallet and retry");
  }

  const funder =
    (opts.funderAddress && opts.funderAddress.trim()) ||
    process.env.POLYMARKET_FUNDER_ADDRESS?.trim() ||
    signer.address;

  const forced =
    opts.signatureType != null ||
    (process.env.POLYMARKET_SIGNATURE_TYPE != null &&
      process.env.POLYMARKET_SIGNATURE_TYPE !== "");

  const build = (signatureType: SignatureTypeV2) =>
    new ClobClient({
      host: CLOB_HOST,
      chain: Chain.POLYGON,
      signer: signer as any,
      creds,
      signatureType,
      funderAddress: funder,
      retryOnError: true,
    });

  if (forced) {
    const signatureType = resolveSignatureType(opts.signatureType);
    const client = build(signatureType);
    return {
      signer,
      client,
      address: signer.address,
      funderAddress: funder,
      signatureType,
    };
  }

  // Auto signature selection (E2E 2026-07):
  // · Probe EOA and POLY_1271 collateral; trade with the mode that has more pUSD.
  // · POLY_1271 + external funder = deposit-wallet flow (preferred when funded).
  // · POLY_1271 + funder===signer can still report/spend higher cash than EOA on
  //   some accounts (learner E2E: EOA $0.98 vs POLY $1.80) and createOrder signs OK.
  // · Forced opts/env always win (above).
  const eoaType = SignatureTypeV2.EOA;
  const polyType = SignatureTypeV2.POLY_1271;
  const funderIsSelf = funder.toLowerCase() === signer.address.toLowerCase();

  const eoaClient = build(eoaType);
  const eoaBal = await getClobCollateralDetailed(eoaClient);
  const eoaUsd = eoaBal.error ? 0 : eoaBal.usd;

  const polyClient = build(polyType);
  const polyBal = await getClobCollateralDetailed(polyClient);
  const polyUsd = polyBal.error ? 0 : polyBal.usd;

  if (eoaBal.error) {
    console.warn("[clob] balance probe failed EOA:", eoaBal.error);
  }
  if (polyBal.error) {
    console.warn("[clob] balance probe failed POLY_1271:", polyBal.error);
  }

  // Prefer higher spendable collateral; ties → external funder uses POLY, else EOA.
  const usePoly =
    polyUsd > eoaUsd || (polyUsd === eoaUsd && polyUsd > 0 && !funderIsSelf);
  const signatureType = usePoly ? polyType : eoaType;
  const client = usePoly ? polyClient : eoaClient;
  // Trade-mode balance only (never invent cash from the non-trading mode).
  const clobUsd = usePoly ? polyUsd : eoaUsd;

  console.log(
    `[clob] ${signer.address.slice(0, 10)}… funder=${funder.slice(0, 10)}… ` +
      `EOA=$${eoaUsd.toFixed(4)} POLY_1271=$${polyUsd.toFixed(4)} selfFunder=${funderIsSelf} ` +
      `→ tradeAs=${usePoly ? "POLY_1271" : "EOA"} cash=$${clobUsd.toFixed(4)}`,
  );

  return {
    signer,
    client,
    address: signer.address,
    funderAddress: funder,
    signatureType,
    clobUsd,
  };
}

/** Read CLOB collateral balance (pUSD) for a live client. Returns 0 on failure. */
export async function getClobCollateralUsd(client: any): Promise<number> {
  const r = await getClobCollateralDetailed(client);
  return r.usd;
}

/** Detailed CLOB collateral read — surfaces auth/network errors for readiness. */
export async function getClobCollateralDetailed(
  client: any,
): Promise<{ usd: number; raw: string | null; allowances: Record<string, string> | null; error: string | null }> {
  try {
    const { AssetType, COLLATERAL_TOKEN_DECIMALS } = await import("@polymarket/clob-client-v2");
    const bal = await client.getBalanceAllowance({ asset_type: AssetType.COLLATERAL });
    // CLOB returns atomic units (usually 6 decimals) as a string for pUSD
    const rawStr = bal?.balance != null ? String(bal.balance) : null;
    const raw = Number(bal?.balance ?? 0);
    if (!Number.isFinite(raw) || raw < 0) {
      return {
        usd: 0,
        raw: rawStr,
        allowances: (bal?.allowances as Record<string, string>) ?? null,
        error: rawStr == null ? "empty balance response" : null,
      };
    }
    if (raw === 0) {
      return {
        usd: 0,
        raw: rawStr,
        allowances: (bal?.allowances as Record<string, string>) ?? null,
        error: null,
      };
    }
    const decimals =
      typeof COLLATERAL_TOKEN_DECIMALS === "number" && COLLATERAL_TOKEN_DECIMALS > 0
        ? COLLATERAL_TOKEN_DECIMALS
        : 6;
    const usd = +(raw / 10 ** decimals).toFixed(6);
    return {
      usd,
      raw: rawStr,
      allowances: (bal?.allowances as Record<string, string>) ?? null,
      error: null,
    };
  } catch (e) {
    const msg = humanizePolymarketError(String((e as Error).message ?? e));
    console.warn("[clob] getBalanceAllowance failed:", msg);
    return {
      usd: 0,
      raw: null,
      allowances: null,
      error: msg,
    };
  }
}

/** Map known CLOB error text to a clearer, user-facing reason. */
function humanizePolymarketError(raw: string): string {
  const m = raw.toLowerCase();
  if (m.includes("econnreset") || m.includes("fetch failed") || m.includes("network") || m.includes("timeout") || m.includes("socket")) {
    return "Polymarket CLOB unreachable (network) — retry in a few seconds";
  }
  if (m.includes("not enough balance") || m.includes("insufficient")) return "Insufficient balance (need pUSD on Polygon)";
  if (m.includes("allowance") || m.includes("approval")) return "Wallet approval required (pUSD/CTF allowance)";
  if (m.includes("maker address not allowed") || m.includes("deposit wallet")) {
    return (
      "CLOB V2 requires a Polymarket deposit wallet (POLY_1271) + pUSD — " +
      "generated demo EOAs cannot post. Deploy deposit wallet, fund pUSD, set " +
      "POLYMARKET_FUNDER_ADDRESS + POLYMARKET_SIGNATURE_TYPE=3 (or import a Polymarket-enabled key)"
    );
  }
  if (m.includes("signer address has to be the address of the api")) {
    return (
      "CLOB V2 deposit wallet required: POLY_1271 with funder=EOA is invalid. " +
      "Set funder_address to a separate Polymarket deposit wallet (≠ EOA) + signature_type=3, " +
      "fund pUSD on that deposit wallet, then restart Live bot"
    );
  }
  if (m.includes("invalid order version") || m.includes("order_version") || m.includes("order version")) {
    return "CLOB V2 required — update @polymarket/clob-client-v2";
  }
  if (m.includes("invalid price") || m.includes("price out of range") || m.includes("tick")) return "Invalid price";
  if (m.includes("not accepting") || m.includes("market closed") || m.includes("inactive")) return "Market closed";
  if (m.includes("signature") || m.includes("unauthorized") || m.includes("401")) {
    return "Invalid signature / auth — check private key and WALLET_ENCRYPTION_KEY";
  }
  if (m.includes("min size") || m.includes("minimum order") || m.includes("too small") || m.includes("min_order")) {
    return "Order size too small";
  }
  if (m.includes("fee") && m.includes("rate")) return "Fee rate mismatch with market";
  if (m.includes("nonce")) return "Nonce error — retry the order";
  if (m.includes("empty api key") || (m.includes("missing") && m.includes("key"))) {
    return "Could not create/derive CLOB API key (empty response) — network or auth issue; retry";
  }
  if (m.includes("cannot read properties of undefined") && m.includes("replace")) {
    return "CLOB auth failed (missing API secret) — re-import wallet key and retry";
  }
  return raw;
}

export function providerErrorMessage(error: unknown, fallback = "Polymarket request failed") {
  const e = error as any;
  // Log the full provider payload so failed orders can be debugged in worker logs.
  try {
    console.error("[polymarket] provider error:", JSON.stringify({
      message: e?.message,
      errorMsg: e?.errorMsg,
      error: e?.error,
      status: e?.response?.status,
      data: e?.response?.data,
    }));
  } catch {
    console.error("[polymarket] provider error (non-serializable):", e);
  }
  const data = e?.response?.data;
  let raw: string | null = null;
  if (typeof data === "string" && data) raw = data;
  else if (data?.errorMsg) raw = String(data.errorMsg);
  else if (data?.error) raw = String(data.error);
  else if (data?.message) raw = String(data.message);
  else if (e?.errorMsg) raw = String(e.errorMsg);
  else if (e?.error) raw = typeof e.error === "string" ? e.error : JSON.stringify(e.error);
  else if (e?.message) raw = String(e.message);
  if (!raw) return fallback;
  return humanizePolymarketError(raw);
}

export async function cancelLiveClobOrder(client: any, orderId: string) {
  // V2: cancelOrder({ orderID })
  const res = await client.cancelOrder({ orderID: orderId });
  if (res?.error) throw new Error(providerErrorMessage(res, "Polymarket rejected the cancellation"));
  return res;
}

async function getClobOrder(client: any, orderId: string) {
  const order = await client.getOrder(orderId);
  if (order?.error) return null;
  return order;
}

async function getTradeById(client: any, tradeId: string): Promise<ClobTrade[]> {
  const rows = await client.getTrades({ id: tradeId }, true).catch(() => []);
  return Array.isArray(rows) ? rows : [];
}

function isRelevantTrade(trade: ClobTrade, orderId: string) {
  return (
    trade.taker_order_id === orderId ||
    (trade.maker_orders ?? []).some((maker) => maker.order_id === orderId)
  );
}

async function getRelevantTrades(client: any, orderId: string, clobOrder: any, tokenId: string | null) {
  const byId = new Map<string, ClobTrade>();
  const associated = Array.isArray(clobOrder?.associate_trades) ? clobOrder.associate_trades : [];

  for (const tradeId of associated) {
    for (const trade of await getTradeById(client, String(tradeId))) {
      if (trade.id && isRelevantTrade(trade, orderId)) byId.set(trade.id, trade);
    }
  }

  if (byId.size === 0) {
    const direct = await client.getTrades({ id: orderId }, true).catch(() => []);
    for (const trade of Array.isArray(direct) ? direct : []) {
      if (trade.id && isRelevantTrade(trade, orderId)) byId.set(trade.id, trade);
    }
  }

  if (byId.size === 0 && tokenId) {
    const recent = await client.getTrades({ asset_id: tokenId }, true).catch(() => []);
    for (const trade of Array.isArray(recent) ? recent : []) {
      if (trade.id && isRelevantTrade(trade, orderId)) byId.set(trade.id, trade);
    }
  }

  return [...byId.values()].filter((trade) => String(trade.status ?? "").toUpperCase() !== "FAILED");
}

function fillForOrder(order: LocalOrder, trade: ClobTrade) {
  const maker = (trade.maker_orders ?? []).find((m) => m.order_id === order.external_id);
  const size = Number(maker?.matched_amount ?? trade.size ?? 0);
  const price = Number(maker?.price ?? trade.price ?? order.price);
  const feeBps = Number(maker?.fee_rate_bps ?? trade.fee_rate_bps ?? 0);
  const tokenId = maker?.asset_id ?? trade.asset_id ?? order.token_id ?? "";
  if (!trade.id || !Number.isFinite(size) || size <= 0 || !Number.isFinite(price) || price <= 0) return null;
  return {
    externalTradeId: trade.id,
    side: order.side,
    size,
    price,
    fee: +(size * price * (feeBps / 10000)).toFixed(6),
    tokenId,
  };
}

function statusFromClob(clobStatus: string | undefined, filled: number, total: number) {
  const s = String(clobStatus ?? "").toLowerCase();
  if (filled >= total - 1e-6 || s === "matched") return "Filled";
  if (s === "canceled" || s === "cancelled" || s === "expired") return "Cancelled";
  if (filled > 0) return "PartiallyFilled";
  if (s === "live" || s === "open") return "Open";
  return "Open";
}

export async function reconcileLiveOrder(params: {
  supabaseAdmin: any;
  client: any;
  order: LocalOrder;
}) {
  const { supabaseAdmin, client, order } = params;
  if (!order.external_id) {
    return { settled: 0, filled: Number(order.filled ?? 0), status: order.status, clobStatus: null, errors: [] as string[] };
  }

  const clobOrder = await getClobOrder(client, order.external_id);
  const trades = await getRelevantTrades(client, order.external_id, clobOrder, order.token_id);
  const total = Number(order.size);
  let filled = Number(order.filled ?? 0);
  let settled = 0;
  const errors: string[] = [];

  for (const trade of trades) {
    const fill = fillForOrder(order, trade);
    if (!fill) continue;
    const newFilled = Math.min(+(filled + fill.size).toFixed(4), total);
    const nextStatus = statusFromClob(clobOrder?.status, newFilled, total);
    const { data, error } = await supabaseAdmin.rpc("fill_trade_and_settle", {
      _order_id: order.id,
      _external_trade_id: fill.externalTradeId,
      _side: fill.side,
      _price: fill.price,
      _size: fill.size,
      _fee_usdc: fill.fee,
      _token_id: fill.tokenId,
      _new_filled: newFilled,
      _new_status: nextStatus,
    });
    if (error) {
      errors.push(`${fill.externalTradeId}: ${error.message}`);
    } else if (data) {
      filled = newFilled;
      settled += 1;
    }
  }

  const status = statusFromClob(clobOrder?.status, filled, total);
  await supabaseAdmin
    .from("orders")
    .update({ filled, status, updated_at: new Date().toISOString() })
    .eq("id", order.id);

  return { settled, filled, status, clobStatus: clobOrder?.status ?? null, errors };
}
