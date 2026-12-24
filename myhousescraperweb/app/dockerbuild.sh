#!/bin/bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

version="${1:?usage: dockerbuild.sh <tag>}"

docker buildx build \
  --platform linux/amd64,linux/arm64 \
  -t "nathannnli/condolistings:${version}" \
  --push \
  .
