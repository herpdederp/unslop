FROM node:24.19.0-bookworm-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df AS dependencies
WORKDIR /opt/line
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-fund --no-audit
COPY deploy/worker/dependencies/ /opt/dependencies/
RUN cd /opt/dependencies && npm ci --cache=/opt/npm-seed --ignore-scripts --no-audit --no-fund

FROM dependencies AS compile
COPY tsconfig.json ./
COPY src/ src/
RUN npm run build

FROM node:24.19.0-bookworm-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df
RUN apt-get update && apt-get install --no-install-recommends -y procps=2:4.0.2-3 && apt-get clean
WORKDIR /opt/line
COPY --from=compile /opt/line/node_modules ./node_modules
COPY --from=compile /opt/line/dist/src ./dist/src
COPY --from=compile /opt/line/package.json ./
COPY --from=compile /opt/npm-seed /opt/npm-seed
COPY deploy/worker/vitest.config.mjs ./
USER node
ENV HOME=/tmp CI=1 NODE_ENV=test NO_COLOR=1
ENTRYPOINT ["node", "/opt/line/dist/src/worker/guest.js"]
