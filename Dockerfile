FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci

FROM node:22-bookworm-slim AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN mkdir -p public
ENV DATABASE_URL="file:/tmp/build.db"
ENV NEXT_TELEMETRY_DISABLED=1
RUN npx prisma generate
RUN node -p "require('./node_modules/prisma/package.json').version" > /tmp/prisma-version
RUN npm run build

FROM node:22-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME=0.0.0.0
ENV PORT=3000

RUN apt-get update && apt-get install -y --no-install-recommends \
    poppler-utils \
    openssl \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

COPY --from=builder /tmp/prisma-version /tmp/prisma-version
RUN npm install --no-save --prefix /opt/prisma-cli "prisma@$(cat /tmp/prisma-version)" \
  && rm -f /tmp/prisma-version

COPY --from=builder /app/public ./public
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/prisma ./prisma

RUN mkdir -p /app/data /app/uploads \
  && chown -R node:node /app /opt/prisma-cli

USER node

EXPOSE 3000

CMD ["sh", "-c", "/opt/prisma-cli/node_modules/.bin/prisma migrate deploy && node server.js"]
