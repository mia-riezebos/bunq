FROM node:24.18.0-alpine AS base

ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
ENV TURBO_TELEMETRY_DISABLED=1
RUN corepack enable \
    && corepack prepare pnpm@10.34.5 --activate \
    && pnpm add --global turbo@2.10.12
WORKDIR /app

FROM base AS pruner
COPY . .
RUN turbo prune @mia-riezebos/bunq-mcp --docker

FROM base AS builder
COPY --from=pruner /app/out/json/ .
COPY --from=pruner /app/out/pnpm-lock.yaml ./pnpm-lock.yaml
RUN pnpm install --frozen-lockfile
COPY --from=pruner /app/out/full/ .
COPY biome.json tsconfig.base.json ./
RUN pnpm turbo run build --filter=@mia-riezebos/bunq-mcp...
RUN pnpm --filter=@mia-riezebos/bunq-mcp deploy --legacy --prod /out/bunq-mcp

FROM node:24.18.0-alpine AS runner

ENV HOST=0.0.0.0
ENV NODE_ENV=production
ENV PORT=3000
WORKDIR /app

COPY --from=builder --chown=node:node /out/bunq-mcp/ ./
RUN mkdir /data && chown node:node /data

USER node
EXPOSE 3000
CMD ["node", "dist/index.js"]
