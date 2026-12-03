# Hauslotse – ein Container: API + ausgeliefertes Frontend. Datenbank läuft separat (siehe docker-compose.yml).

FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable
WORKDIR /app

# ---- Abhängigkeiten (Layer-Cache: nur Manifest-Dateien)
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/twin/package.json packages/twin/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile

# ---- Frontend bauen
FROM deps AS build
COPY tsconfig.base.json ./
COPY packages packages
COPY apps apps
RUN pnpm --filter @hauslotse/web build && pnpm --filter @hauslotse/api typecheck

# ---- Laufzeit: nur Produktionsabhängigkeiten, ohne Root
FROM base AS runtime
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0 WEB_DIST=/app/apps/web/dist STORAGE_DIR=/data/storage
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
COPY packages/twin/package.json packages/twin/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --prod --filter @hauslotse/api...
COPY packages/shared packages/shared
COPY packages/twin/src/fixtures packages/twin/src/fixtures
COPY apps/api apps/api
COPY --from=build /app/apps/web/dist apps/web/dist
RUN mkdir -p /data/storage && chown -R node:node /data
USER node
WORKDIR /app/apps/api
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
# Migrationen laufen bei jedem Start (idempotent), danach der Server
CMD ["sh", "-c", "node --import tsx src/migrate.ts && exec node --import tsx src/index.ts"]
