import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";

export const getRouter = () => {
  // Fast SPA: keep page data warm so back/forward and re-clicks paint instantly.
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 45_000, // 45s — skip refetch on remount if still fresh
        gcTime: 10 * 60_000, // keep unused cache 10 min
        refetchOnWindowFocus: false, // less jank when alt-tabbing
        refetchOnReconnect: true,
        retry: 1,
        // Show previous data while revalidating (no blank flash)
        placeholderData: (previousData: unknown) => previousData,
      },
      mutations: {
        retry: 0,
      },
    },
  });

  const router = createRouter({
    routeTree,
    context: { queryClient },
    scrollRestoration: true,
    // Hover / touch intent preloads the next route chunk + loader
    defaultPreload: "intent",
    defaultPreloadDelay: 40,
    // Keep preloaded route data warm (was 0 → always re-fetched)
    defaultPreloadStaleTime: 30_000,
    // Swap routes immediately; don't wait for pending UI
    defaultPendingMs: 0,
    defaultPendingMinMs: 0,
  });

  return router;
};
