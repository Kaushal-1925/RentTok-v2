# syntax=docker/dockerfile:1.7
# =============================================================================
# Rentok API container image.
# UNVERIFIED ON THE PRIMARY DEV MACHINE: no Docker engine is available there, so this
# Dockerfile has not been built here. It mirrors the verified local build
# (`pnpm --filter @rentok/api build` + `node dist/main.js`).
#
#   docker build -f infra/docker/api.Dockerfile -t rentok-api .
#   docker run --env-file .env -p 3000:3000 rentok-api
# =============================================================================
FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable && corepack prepare pnpm@10.34.10 --activate
WORKDIR /repo

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY packages/config/package.json packages/config/package.json
COPY packages/api-contracts/package.json packages/api-contracts/package.json
RUN pnpm install --frozen-lockfile --filter @rentok/api... --ignore-scripts

FROM deps AS build
COPY packages/config packages/config
COPY packages/api-contracts packages/api-contracts
COPY apps/api apps/api
RUN pnpm --filter @rentok/api exec prisma generate \
 && pnpm --filter @rentok/api build

FROM base AS runtime
ENV NODE_ENV=production
ENV CHECKPOINT_DISABLE=1
COPY --from=build /repo /repo
WORKDIR /repo/apps/api
EXPOSE 3000
USER node
CMD ["node", "dist/main.js"]
