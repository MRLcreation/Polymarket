// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - tanstackStart, viteReact, tailwindcss, tsConfigPaths, nitro (build-only using cloudflare as a default target),
//     componentTagger (dev-only), VITE_* env injection, @ path alias, React/TanStack dedupe,
//     error logger plugins, and sandbox detection (port/host/strictPort).
// You can pass additional config via defineConfig({ vite: { ... }, etc... }) if needed.
import { defineConfig } from "@lovable.dev/vite-tanstack-config";

// Railway/Docker deploy uses Node — set NITRO_PRESET=node-server at build
// time to override the default Cloudflare Workers preset. Lovable Cloud
// preview keeps the default cloudflare-module preset when unset.
const nitroPreset = process.env.NITRO_PRESET;

const baseConfig = defineConfig({
  tanstackStart: {
    // Redirect TanStack Start's bundled server entry to src/server.ts (our SSR error wrapper).
    // nitro/vite builds from this
    server: { entry: "server" },
  },
  ...(nitroPreset ? { nitro: { preset: nitroPreset } } : {}),
});

// The devtools inject-source plugin stamps data-tsd-source="file:line" on every
// JSX element, but SSR sees route files whole while the client sees them through
// the ?tsr-split transform, so the line numbers disagree and React rejects the
// entire SSR tree on hydration. Drop that one plugin; the rest of devtools stays.
type PluginLike = { name?: string } | false | null | undefined;
function dropInjectSource(plugins: unknown): unknown {
  if (!Array.isArray(plugins)) return plugins;
  return plugins
    .map((p) => (Array.isArray(p) ? dropInjectSource(p) : p))
    .filter((p: PluginLike) => !(p && typeof p === "object" && p.name === "@tanstack/devtools:inject-source"));
}

export default async (env: Parameters<typeof baseConfig>[0]) => {
  const config = await baseConfig(env);
  config.plugins = dropInjectSource(config.plugins) as typeof config.plugins;
  return config;
};

