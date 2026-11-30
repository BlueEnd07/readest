#!/usr/bin/env bash
# Builds the APK on this machine instead of in the GitHub workflow: brings the
# clone that setup.sh made up to date with the fork, then runs build.sh on it.
# Publish the result with publish.sh.
#
# Env: SIGNING_DIR  folder with keystore.properties (keyAlias, password,
#                   storeFile) and the keystore it names
#      OUT_DIR      where the APK and build.env go (see build.sh)
set -euo pipefail

: "${SIGNING_DIR:?}"
RT_BUILD="${RT_BUILD:-$HOME/read-together-build}"
here=$(cd "$(dirname "$0")" && pwd)
source "$RT_BUILD/env.sh"

cd "$RT_BUILD/readest"
git fetch origin read-together
git checkout -f -B read-together origin/read-together
git submodule update --init --recursive
pnpm install --frozen-lockfile --prefer-offline
pnpm --filter @readest/readest-app setup-vendors

prop() { grep "^$1=" "$SIGNING_DIR/keystore.properties" | cut -d= -f2- | tr -d '\r'; }
store=$(prop storeFile)
KEY_ALIAS=$(prop keyAlias) KEY_PASSWORD=$(prop password) \
  KEYSTORE_FILE="$SIGNING_DIR/${store##*[\\/]}" REPO_DIR="$PWD" \
  exec bash "$here/build.sh"
