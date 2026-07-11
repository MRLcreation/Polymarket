// Shared writer for public.system_logs — the source for the "What the bot is
// doing" panel (BotActivityPanel). Never throws: a logging failure must not
// break a trade.
export async function logBotActivity(
  supabaseAdmin: { from: (table: string) => any },
  entry: {
    component: string;
    message: string;
    level?: "debug" | "info" | "warn" | "error";
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  try {
    await supabaseAdmin.from("system_logs").insert({
      component: entry.component,
      message: entry.message,
      level: entry.level ?? "info",
      metadata: entry.metadata ?? {},
    });
  } catch {
    /* logging is best-effort */
  }
}
