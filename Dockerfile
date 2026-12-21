# syntax=docker/dockerfile:1

FROM node:22-alpine AS base
WORKDIR /app
ENV NODE_ENV=production
# OpenSSL is required by Prisma query engine on Alpine
RUN apk add --no-cache openssl

FROM base AS deps
COPY package.json package-lock.json* bun.lock* ./
COPY prisma ./prisma
# Use npm ci when package-lock.json is present; fall back to npm install --legacy-peer-deps otherwise
RUN if [ -f package-lock.json ]; then npm ci; else npm install --legacy-peer-deps; fi
RUN npx prisma generate

FROM deps AS build
COPY . .
RUN npm run build

FROM base AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000

# Run as non-root user
RUN addgroup -S twiggy && adduser -S twiggy -G twiggy

COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/server ./server
COPY --from=build /app/server.ts ./server.ts
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/data/raw/twiggy_genie_v1 ./data/raw/twiggy_genie_v1

RUN chown -R twiggy:twiggy /app
USER twiggy

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 3000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server.ts"]
