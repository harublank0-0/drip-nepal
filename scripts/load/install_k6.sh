#!/bin/sh
# T-PERF-001: the k6 binary, from its release archive, checked by SHA-256.
#
# Both values come from one k6 release: its number and the line of this archive
# in the release's checksum file. They change together.
# Usage: scripts/load/install_k6.sh <folder>
set -eu

K6_VERSION="2.4.0"
K6_SHA256="5a5ecf23529ccf93135bc7e5b0c1cd5126ecf5f2672e22eed1556a0ab74abb87"

FOLDER="$1"
NAME="k6-v$K6_VERSION-linux-amd64"
mkdir -p "$FOLDER"
curl -fsSL --retry 3 -o "$FOLDER/k6.tar.gz" \
  "https://github.com/grafana/k6/releases/download/v$K6_VERSION/$NAME.tar.gz"
echo "$K6_SHA256  $FOLDER/k6.tar.gz" | sha256sum --check --strict
tar -xzf "$FOLDER/k6.tar.gz" -C "$FOLDER" --strip-components=1 "$NAME/k6"
"$FOLDER/k6" version
