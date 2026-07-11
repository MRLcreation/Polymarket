import { test, expect } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { createHmac, randomUUID } from "crypto";

/**
 * End-to-end test: simulates Stripe webhook deliveries and verifies the
 * destination wallet is credited EXACTLY ONCE even when Stripe redelivers
 * the same event (idempotency enforced by credit_onchain_deposit's unique
 * (chain, tx_hash, log_index) constraint).
 *
 * Required env:
 *   STRIPE_WEBHOOK_SECRET           — same secret the route validates against
 *   SUPABASE_URL                    — for the service-role admin client
 *   SUPABASE_SERVICE_ROLE_KEY       — to seed a test wallet & read balance
 */

const SECRET = process.env.STRIPE_WEBHOOK_SECRET;
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

const hasEnv = !!(SECRET && SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY);

function signStripe(body: string, secret: string) {
  const t = Math.floor(Date.now() / 1000).toString();
  const v1 = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
  return `t=${t},v1=${v1}`;
}

function buildEvent(walletId: string, amountCents: number, eventId = `evt_${randomUUID()}`) {
  return {
    id: eventId,
    type: "checkout.session.completed",
    data: {
      object: {
        id: `cs_${randomUUID()}`,
        amount_total: amountCents,
        currency: "usd",
        metadata: { wallet_id: walletId },
      },
    },
  };
}

test.describe("Stripe webhook → wallet credit", () => {
  test.skip(!hasEnv, "STRIPE_WEBHOOK_SECRET / SUPABASE_* env vars not set");

  let admin: ReturnType<typeof createClient>;
  let walletId: string;
  let userId: string;

  test.beforeAll(async () => {
    admin = createClient(SUPABASE_URL!, SUPABASE_SERVICE_ROLE_KEY!, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    // Seed a test user + wallet so the test is hermetic and re-runnable.
    const email = `stripe-webhook-${randomUUID()}@test.lovable.dev`;
    const { data: u, error: uErr } = await admin.auth.admin.createUser({
      email,
      email_confirm: true,
      password: randomUUID(),
    });
    if (uErr) throw uErr;
    userId = u.user!.id;

    const { data: w, error: wErr } = await admin
      .from("wallets")
      .insert({
        user_id: userId,
        label: "Stripe test wallet",
        address: `0x${randomUUID().replace(/-/g, "").padEnd(40, "0").slice(0, 40)}`,
        role: "Maker",
        paper_mode: false,
        network: "polygon",
        status: "active",
        balance_usdc: 0,
      })
      .select("id")
      .single();
    if (wErr) throw wErr;
    walletId = (w as { id: string }).id;
  });

  test.afterAll(async () => {
    if (walletId) await admin.from("wallets").delete().eq("id", walletId);
    if (userId) await admin.auth.admin.deleteUser(userId);
  });

  test("rejects invalid signature", async ({ request }) => {
    const body = JSON.stringify(buildEvent(walletId, 1000));
    const res = await request.post("/api/public/webhooks/stripe", {
      headers: {
        "stripe-signature": "t=1,v1=deadbeef",
        "content-type": "application/json",
      },
      data: body,
    });
    expect(res.status()).toBe(401);
  });

  test("credits wallet exactly once on duplicate delivery", async ({ request }) => {
    const before = await readBalance(admin, walletId);

    const event = buildEvent(walletId, 5000); // $50.00
    const body = JSON.stringify(event);
    const headers = {
      "stripe-signature": signStripe(body, SECRET!),
      "content-type": "application/json",
    };

    // First delivery — credits.
    const res1 = await request.post("/api/public/webhooks/stripe", { headers, data: body });
    expect(res1.status()).toBe(200);
    expect(await res1.json()).toMatchObject({ ok: true, credited: true });

    // Redelivery — same event id, must NOT double-credit.
    const headers2 = { ...headers, "stripe-signature": signStripe(body, SECRET!) };
    const res2 = await request.post("/api/public/webhooks/stripe", {
      headers: headers2,
      data: body,
    });
    expect(res2.status()).toBe(200);
    expect(await res2.json()).toMatchObject({ ok: true, credited: false });

    const after = await readBalance(admin, walletId);
    expect(after - before).toBeCloseTo(50, 6);

    // And only one wallet_transactions row exists for this Stripe event.
    const { count } = await admin
      .from("wallet_transactions")
      .select("id", { count: "exact", head: true })
      .eq("chain", "stripe")
      .eq("tx_hash", event.id);
    expect(count).toBe(1);
  });

  test("ignores unrelated event types", async ({ request }) => {
    const event = {
      ...buildEvent(walletId, 1000),
      type: "customer.created",
    };
    const body = JSON.stringify(event);
    const res = await request.post("/api/public/webhooks/stripe", {
      headers: {
        "stripe-signature": signStripe(body, SECRET!),
        "content-type": "application/json",
      },
      data: body,
    });
    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({ ignored: "customer.created" });
  });
});

async function readBalance(
  admin: ReturnType<typeof createClient>,
  walletId: string,
): Promise<number> {
  const { data, error } = await admin
    .from("wallets")
    .select("balance_usdc")
    .eq("id", walletId)
    .single();
  if (error) throw error;
  return Number((data as { balance_usdc: number | null }).balance_usdc ?? 0);
}
