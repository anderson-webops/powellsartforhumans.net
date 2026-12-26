#!/usr/bin/env bash
set -euo pipefail
umask 022
cd "$(dirname "$0")/.."
[[ "$(uname -sm)" = "Linux aarch64" ]]
[[ "$(getconf GNU_LIBC_VERSION)" = glibc* ]]
[[ "$(node -v)" = v26.13.1 && "$(npm -v)" = 12.2.3 ]]
[[ "$SOURCE_COMMIT" =~ ^[0-9a-f]{40}$ ]]
if [[ -d .git || -f .git ]]; then
  [[ "$(git rev-parse HEAD)" = "$SOURCE_COMMIT" && -z "$(git status --porcelain)" ]]
fi
output=$(realpath "$1")
[[ -d "$output" && -z "$(ls -A "$output")" ]]
version=$(node -p 'require("./package.json").version')
stage=$(mktemp -d)
trap 'rm -rf -- "$stage"' EXIT
npm ci --include=optional --no-fund --no-audit
npm run audit
npm run audit:production
npm audit signatures
npm run verify
mkdir -p "$stage/front-end" "$stage/back-end"
cp package{,-lock}.json "$stage/"
for workspace in front-end back-end; do
  cp "$workspace/package.json" "$stage/$workspace/"
  cp -R "$workspace/dist" "$stage/$workspace/"
done
(
  cd "$stage"
  npm ci --omit=dev --include=optional --ignore-scripts --no-fund --no-audit
  npm ls --all --omit=dev >/dev/null
  npm audit --workspaces --include-workspace-root --omit=dev --audit-level=low
  npm audit signatures
  for workspace in front-end back-end; do
    [[ "$(readlink "node_modules/$workspace")" = "../$workspace" ]]
    unlink "node_modules/$workspace"
  done
  rm -rf node_modules/.bin
  rm node_modules/.package-lock.json
  find . -type d -exec chmod 0755 {} +
  find . -type f -exec chmod 0644 {} +
)
archive="$output/powellsartforhumans.net-v$version-linux-arm64.tar.gz"
python3 -B scripts/runtime-artifact.py pack "$stage" --commit "$SOURCE_COMMIT" --archive "$archive"
