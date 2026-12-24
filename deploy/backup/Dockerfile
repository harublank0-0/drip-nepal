# syntax=docker/dockerfile:1

# The backup image (docs/11 §11.2): the client tools of the server's own major version, `age` to
# encrypt and `rclone` to copy. It holds no secret: every value comes from the env file of the run.
#   docker build --tag dripnepal-backup deploy/backup

# Each tool by its version and its release's SHA-256, for both kinds of processor: BuildKit sets
# TARGETARCH and builds only the stage of that name.
FROM docker.io/postgres:18.4 AS amd64
ADD --checksum=sha256:63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd \
    https://github.com/FiloSottile/age/releases/download/v1.4.0/age-v1.4.0-linux-amd64.tar.gz /age.tar.gz
ADD --checksum=sha256:76e009a1d5d9325eeec3f9e0f6140c48f7b06a8cc66cec4d8ce8f1024ffa6c31 \
    https://github.com/rclone/rclone/releases/download/v1.76.1/rclone-v1.76.1-linux-amd64.zip /rclone.zip

FROM docker.io/postgres:18.4 AS arm64
ADD --checksum=sha256:2d6f8a8c3eb30f365103993601a71fce71e57eeccf6a4c43c42192f899eab436 \
    https://github.com/FiloSottile/age/releases/download/v1.4.0/age-v1.4.0-linux-arm64.tar.gz /age.tar.gz
ADD --checksum=sha256:3eef4b7ed3f71f9d8c37ab63939caafb35f61441819bb91c53b4ce5c1181c698 \
    https://github.com/rclone/rclone/releases/download/v1.76.1/rclone-v1.76.1-linux-arm64.zip /rclone.zip

FROM ${TARGETARCH} AS tools
RUN apt-get update && apt-get install -y --no-install-recommends unzip && rm -rf /var/lib/apt/lists/*
RUN mkdir /tools \
    && tar -xzf /age.tar.gz -C /tools --strip-components=1 age/age age/age-keygen \
    && unzip -j /rclone.zip '*/rclone' -d /tools \
    && chmod 0755 /tools/*

# The version of the server (docs/11 §4.5): an older pg_dump refuses a newer server.
FROM docker.io/postgres:18.4
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*
COPY --from=tools /tools/ /usr/local/bin/
COPY --chmod=0755 run restore /backup/
COPY --chmod=0644 lib.sh manifest.sql /backup/
# An ID that no account of the host has: only this user and root can open the mounted work folder,
# where the dump lies for a moment before it is encrypted.
RUN useradd --uid 10999 --no-create-home dripnepal-backup
ENV HOME=/tmp
USER dripnepal-backup
WORKDIR /work
# Not the server's entrypoint: this image never starts a database.
ENTRYPOINT []
CMD ["/backup/run"]
