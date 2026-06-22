# syntax=docker/dockerfile:1
#
# Senu monorepo — multi-target build.
#
#   PWA (participant app)     →  target `pwa`      → app.senulabs.ai
#   Console (operator + S2S)  →  target `console`  → console.senulabs.ai + api.senulabs.ai
#   Migrate (one-shot)        →  target `migrate`  → applies pending Drizzle migrations
#
# Each app emits a Next.js standalone bundle (next.config.mjs `output: "standalone"`),
# so the runtime images carry only the traced server + its workspace deps — no pnpm,
# no source, no devDependencies.
#
# Build a specific image:
#   docker build --target pwa     -t senu-pwa .
#   docker build --target console -t senu-console .
#   docker build --target migrate -t senu-migrate .

# ---- base: pnpm on Node 22 (22 is required for db:seed's --experimental-strip-types) ----
FROM node:22-alpine AS base
RUN corepack enable && corepack prepare pnpm@9.15.0 --activate
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

# ---- deps: install with the lockfile, cached on the manifests alone ----
FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY apps/pwa/package.json        apps/pwa/package.json
COPY apps/console/package.json    apps/console/package.json
COPY packages/core/package.json   packages/core/package.json
COPY packages/db/package.json     packages/db/package.json
COPY packages/ui/package.json     packages/ui/package.json
RUN pnpm install --frozen-lockfile

# ---- build: compile both Next apps to standalone ----
FROM deps AS build
COPY . .
RUN pnpm --filter @senu/pwa build && pnpm --filter @senu/console build

# ---- pwa runtime: the participant app ----
FROM base AS pwa
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000
# Standalone trace is rooted at the monorepo root (outputFileTracingRoot), so it
# unpacks to /app/apps/pwa/server.js + /app/node_modules + /app/packages.
COPY --from=build /app/apps/pwa/.next/standalone ./
COPY --from=build /app/apps/pwa/.next/static     ./apps/pwa/.next/static
COPY --from=build /app/apps/pwa/public           ./apps/pwa/public
EXPOSE 3000
CMD ["node", "apps/pwa/server.js"]

# ---- console runtime: operator UI + the S2S /complete + payout webhooks ----
FROM base AS console
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000
COPY --from=build /app/apps/console/.next/standalone ./
COPY --from=build /app/apps/console/.next/static     ./apps/console/.next/static
# (console has no public/ dir — nothing to copy)
EXPOSE 3000
CMD ["node", "apps/console/server.js"]

# ---- migrate: one-shot Drizzle migration runner (needs devDeps for drizzle-kit) ----
# Keeps the source + drizzle-kit so it can `db:migrate` and (optionally) `db:seed`.
FROM deps AS migrate
COPY . .
WORKDIR /app/packages/db
CMD ["pnpm", "db:migrate"]
