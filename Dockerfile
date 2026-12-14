# Uses the same native release archives as GitHub Releases, built on Ubuntu 24.04.
FROM ubuntu:24.04
ARG TARGETARCH
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libstdc++6 \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /app /usr/share/licenses/tuki \
    && chown 65532:65532 /app
COPY dist/linux-${TARGETARCH}/tuki /usr/local/bin/tuki
COPY dist/linux-${TARGETARCH}/LICENSE dist/linux-${TARGETARCH}/THIRD_PARTY_NOTICES.md /usr/share/licenses/tuki/
WORKDIR /app
USER 65532:65532
ENTRYPOINT ["/usr/local/bin/tuki"]
