FROM node:24.22.1-bookworm AS reference
FROM ubuntu:24.04

RUN apt-get update \
    && apt-get install --yes --no-install-recommends python3 git ca-certificates libstdc++6 libatomic1 \
    && rm -rf /var/lib/apt/lists/*

COPY --from=reference /usr/local/bin/node /usr/local/bin/node
ENV PATH=/usr/local/bin:/usr/bin:/bin
WORKDIR /work
