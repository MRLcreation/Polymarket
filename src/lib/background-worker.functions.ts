import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  ensureBackgroundWorker,
  getBackgroundWorkerStatus,
  type BackgroundWorkerStatus,
} from "@/lib/background-worker.server";

/** Authenticated status for the dashboard "Always-on bot" card. */
export const getBackgroundWorkerStatusFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async (): Promise<BackgroundWorkerStatus> => {
    ensureBackgroundWorker();
    return getBackgroundWorkerStatus();
  });
