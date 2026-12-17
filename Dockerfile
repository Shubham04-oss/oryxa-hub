# syntax=docker/dockerfile:1.7
# eve runs on Node 26 LTS; .node-version and CI use the same line.
FROM node:26-trixie-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5 AS build
# eve's CLI would otherwise send usage data to Vercel, from the build and at run time.
ENV EVE_TELEMETRY_DISABLED=1
WORKDIR /app
RUN npm install --global pnpm@12.29.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm build && pnpm prune --prod

FROM node:26-trixie-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5
ENV NODE_ENV=production PORT=3000 EVE_TELEMETRY_DISABLED=1
WORKDIR /app
COPY --from=build --chown=root:root /app /app
# The image's unprivileged user; the app files stay root-owned and read-only to it.
USER node
EXPOSE 3000
# Fail fast on a missing setting, then run the Postgres world's migrations (idempotent, under a
# lock) before eve starts.
CMD ["sh", "-c", "node scripts/check-env.ts && node node_modules/@workflow/world-postgres/bin/setup.js && exec node_modules/.bin/eve start --host 0.0.0.0"]
