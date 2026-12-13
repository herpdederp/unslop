# Pin the qualified builder, including its offline /opt/line/bin/agent.
# Only the sandbox setup step needs a private mount and process namespace.
ARG BUILDER=scratch
FROM ${BUILDER}
USER root
RUN --mount=type=tmpfs,target=/tmp \
    --mount=type=tmpfs,target=/var/cache/apt \
    --mount=type=tmpfs,target=/var/lib/apt/lists \
    apt-get update && apt-get install --no-install-recommends -y iproute2
WORKDIR /
CMD ["/opt/line/isolated.sh", "probe"]
