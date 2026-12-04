# Pinned by digest so every build uses the same base image; bump it on purpose.
ARG NODE_IMAGE=node:24-alpine@sha256:da569d43a16b0fb87cfd57abdbf55e8bf7175a19683ebca4328bbddb68061a4c

FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM ${NODE_IMAGE}
WORKDIR /app
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0 \
    NODE_OPTIONS=--disable-warning=ExperimentalWarning \
    BLOOM_CONFIG=/app/config/config.yaml BLOOM_DB=/app/data/bloommonitor.db
# copy-static.mjs already placed .next/static and public inside standalone
COPY --from=build /app/.next/standalone ./
# Runtime only needs node: apply Alpine security fixes and drop npm, yarn and corepack
RUN apk upgrade --no-cache \
 && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
           /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-* \
 && mkdir -p /app/data /app/config && chown -R node:node /app
USER node
EXPOSE 3000
# 401 means the app is up and asking for a login
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/run').then(r => process.exit(r.ok || r.status === 401 ? 0 : 1), () => process.exit(1))"
CMD ["node", "server.js"]
