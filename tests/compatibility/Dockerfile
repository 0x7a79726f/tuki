FROM node:24.22.1-bookworm AS reference
FROM ubuntu:24.04

# The user and group that run measurements. Build with the host's IDs so bind-mounted
# results stay writable. Without account entries for them, os.userInfo() and the
# passwd fallback of os.homedir() fail in the Node reference as well as in Tuki.
ARG UID=1000
ARG GID=1000

# Refresh package indexes on each attempt: Ubuntu mirrors can briefly advertise
# packages that are not available yet, or serve an inconsistent index.
RUN set -eu; \
    for attempt in 1 2 3 4 5; do \
        rm -rf /var/lib/apt/lists/*; \
        if apt-get -o APT::Update::Error-Mode=any -o Acquire::http::No-Cache=true update \
            && apt-get install --yes --no-install-recommends python3 git ca-certificates libstdc++6 libatomic1; then \
            rm -rf /var/lib/apt/lists/*; \
            exit 0; \
        fi; \
        if [ "$attempt" -eq 5 ]; then exit 1; fi; \
        echo "APT attempt $attempt failed; refreshing indexes and retrying" >&2; \
        sleep "$((attempt * 15))"; \
    done

RUN groupadd --non-unique --gid "$GID" tuki \
    && useradd --non-unique --uid "$UID" --gid "$GID" --home-dir /home/tuki --create-home \
        --shell /bin/sh tuki

COPY --from=reference /usr/local/bin/node /usr/local/bin/node
ENV PATH=/usr/local/bin:/usr/bin:/bin
WORKDIR /work
