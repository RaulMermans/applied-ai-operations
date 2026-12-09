# syntax=docker/dockerfile:1
FROM node:22.23.4-bookworm-slim AS build
WORKDIR /app
RUN npm install --global pnpm@10.26.0
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm build

FROM node:22.23.4-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    AAO_HOSTED_DEMO=1 \
    PORT=8080
# Keep workspace symlinks, compiled packages and registered fixture files intact.
COPY --from=build --chown=node:node /app /app
USER node
EXPOSE 8080
CMD ["node", "apps/control-plane/dist/hosted-server.js"]
