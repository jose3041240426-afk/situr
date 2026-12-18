FROM node:22-alpine AS build

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build
RUN ./node_modules/.bin/esbuild runtime/server.mjs \
  --bundle \
  --platform=node \
  --format=cjs \
  --target=node22 \
  --outfile=dist/server.cjs

FROM node:22-alpine AS runtime

WORKDIR /app
ENV NODE_ENV=production PORT=8080

COPY --from=build --chown=node:node /app/dist ./dist

USER node
EXPOSE 8080
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=3s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:8080/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]

CMD ["node", "dist/server.cjs"]