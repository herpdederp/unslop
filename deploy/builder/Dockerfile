FROM node:24.19.0-bookworm-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df AS compile
WORKDIR /opt/line
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY src/ src/
RUN npm run build

FROM node:24.19.0-bookworm-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df
RUN apt-get update && apt-get install --no-install-recommends -y git util-linux mount && apt-get clean
COPY --from=compile /opt/line/dist/src /opt/line/dist/src
COPY --from=compile /opt/line/package.json /opt/line/package.json
COPY --from=compile /opt/line/node_modules /opt/line/node_modules
COPY deploy/builder/reach.mjs /opt/line/reach.mjs
COPY --chmod=0555 deploy/builder/isolated.sh /opt/line/isolated.sh
RUN ln -s /opt/line/node_modules /node_modules && ln -s /opt/line/dist/src/cli.js /opt/line/line.js
USER node
ENV HOME=/tmp CI=1 GIT_TERMINAL_PROMPT=0
WORKDIR /session
CMD ["node", "/opt/line/reach.mjs"]
