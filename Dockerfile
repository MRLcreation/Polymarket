# Polymarket Liquidity Suite — production image (Node target for Railway/Docker)
FROM oven/bun:1 AS deps
WORKDIR /app
COPY package.json bun.lock* ./
RUN bun install --frozen-lockfile

FROM oven/bun:1 AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Build against Node (not Cloudflare Workers) so the output runs on Railway.
ENV NITRO_PRESET=node-server
RUN bun run build

FROM oven/bun:1-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
# Railway injects PORT — Nitro's node-server reads it automatically.
COPY --from=build /app/.output ./.output
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/.env ./.env
EXPOSE 3000
CMD ["bun", "run", ".output/server/index.mjs"]
