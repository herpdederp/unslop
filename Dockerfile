FROM node:24.19.0-bookworm-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df AS compile
WORKDIR /opt/line
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --ignore-scripts --no-fund --no-audit
COPY src/ src/
# Keep the protected worker toolchain off the controller.
RUN npm run build && \
    npm pkg delete dependencies.@stryker-mutator/core dependencies.@stryker-mutator/vitest-runner \
      dependencies.dependency-cruiser dependencies.eslint dependencies.jscpd dependencies.knip \
      dependencies.prettier dependencies.typescript-eslint dependencies.vitest && \
    npm prune --omit=dev --ignore-scripts --no-fund --no-audit && \
    node --input-type=module -e 'await import("./dist/src/service/runtime.js")'

FROM node:24.19.0-bookworm-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df
RUN apt-get update && apt-get install --no-install-recommends -y git ca-certificates && apt-get clean
WORKDIR /opt/line
COPY --from=compile /opt/line/package.json ./
COPY --from=compile /opt/line/node_modules ./node_modules
COPY --from=compile /opt/line/dist/src ./dist/src
USER node
ENV NODE_ENV=production HOME=/tmp PORT=8080
EXPOSE 8080
CMD ["node", "dist/src/service/main.js", "--hosted"]
