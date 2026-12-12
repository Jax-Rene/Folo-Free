FROM node:24-bookworm AS web
WORKDIR /src
RUN npm install -g pnpm@12.5.1 --ignore-scripts
COPY . .
ENV VERCEL_GIT_COMMIT_SHA=self-hosted NODE_OPTIONS=--max-old-space-size=6144
RUN pnpm --filter Folo... --filter @follow/monorepo --filter './apps/desktop/layer/*...' install --frozen-lockfile --ignore-scripts
RUN cd apps/desktop && VITE_SELF_HOSTED=1 pnpm run build:web

FROM node:24-bookworm-slim
WORKDIR /app/selfhost
COPY selfhost/package*.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force && mkdir /data && chown node:node /data
COPY selfhost/*.ts ./
COPY selfhost/public ./public
COPY --from=web /src/apps/desktop/out/web /app/apps/desktop/out/web
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080 DATA_DIR=/data
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s CMD node -e "fetch('http://127.0.0.1:8080/healthz').then(r=>r.json()).then(x=>process.exit(x.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server.ts"]
