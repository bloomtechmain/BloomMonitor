FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0 \
    NODE_OPTIONS=--disable-warning=ExperimentalWarning \
    BLOOM_CONFIG=/app/config/config.yaml BLOOM_DB=/app/data/bloommonitor.db
# copy-static.mjs already placed .next/static and public inside standalone
COPY --from=build /app/.next/standalone ./
RUN mkdir -p /app/data /app/config && chown -R node:node /app
USER node
EXPOSE 3000
CMD ["node", "server.js"]
