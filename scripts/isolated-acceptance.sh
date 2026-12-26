#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
[[ "$SOURCE_COMMIT" =~ ^[a-f0-9]{40}$ ]]
output=$(realpath "$1")
harness=$(mktemp -d)
trap 'rm -rf -- "$harness"' EXIT
mkdir "$harness/scripts" "$harness/deploy"
cp scripts/{accept-runtime.py,runtime-artifact.py,exercise.mjs} "$harness/scripts/"
cp deploy/runtime-artifact.json "$harness/deploy/"
image=$(docker build --platform linux/arm64 --quiet - < deploy/acceptance.Dockerfile)
docker run --rm --network none --read-only --user "$(id -u):$(id -g)" \
  --cap-drop ALL --security-opt no-new-privileges --pids-limit 256 \
  --mount "type=bind,src=$harness,dst=/harness,readonly" \
  --mount "type=bind,src=$output,dst=/release" \
  --tmpfs /tmp:rw,exec,nosuid,nodev,size=512m --env SOURCE_COMMIT "$image"
(cd "$output" && sha256sum -c SHA256SUMS)
