#!/usr/bin/env bash
# Builds the signed Read Together APK (arm64). The GitHub workflow and local.sh
# both run this, so a build made on a PC is the same as one made by GitHub.
#
# Before: dependencies installed (pnpm install, setup-vendors), ANDROID_HOME
# and NDK_HOME set.
# Env: KEY_ALIAS, KEY_PASSWORD, KEYSTORE_FILE   the signing key
#      REPO_DIR      the checkout to build (default: the one this file is in)
#      OUT_DIR       where the APK and build.env go
#      BUILD_NUMBER  default: the UTC time as YYMMDDHHMM, so later is higher
#      REPO          owner/name of the fork whose release holds the updates
set -euo pipefail

: "${KEY_ALIAS:?}" "${KEY_PASSWORD:?}" "${KEYSTORE_FILE:?}"
cd "${REPO_DIR:-$(dirname "$0")/../..}"
out="${OUT_DIR:-${RUNNER_TEMP:-/tmp}/read-together-apk}"
build="${BUILD_NUMBER:-$(date -u +%y%m%d%H%M)}"
repo="${REPO:-${GITHUB_REPOSITORY:-BlueEnd07/readest}}"
commit=$(git rev-parse HEAD)

# A personal build: no Readest account, so no sign-in page and no features held
# back for a paid plan. Updates come from this fork's rolling release, not from
# Readest's: the app compares its build number with the one in latest.json.
cat > .env.local <<EOF
NEXT_PUBLIC_APP_PLATFORM=tauri
NEXT_PUBLIC_DISABLE_SIGN_IN=true
NEXT_PUBLIC_SELF_HOSTED=true
NEXT_PUBLIC_BUILD_NUMBER=$build
NEXT_PUBLIC_UPDATER_FILE=https://github.com/$repo/releases/download/read-together-latest/latest.json
EOF
cp .env.local apps/readest-app/.env.local

cd apps/readest-app
rm -rf src-tauri/gen/android
pnpm tauri android init
pnpm tauri icon ../../data/icons/readest-book.png
git checkout .

# Its own app id and name, so it installs beside the official Readest (same id
# + another signing key is refused by Android). The Kotlin namespace stays, so
# no source moves. Both files are in git; each check fails the build if its
# substitution stops matching.
gradle=src-tauri/gen/android/app/build.gradle.kts
manifest=src-tauri/gen/android/app/src/main/AndroidManifest.xml
sed -i 's/applicationId = "com.bilingify.readest"/applicationId = "io.github.blueend07.readtogether"/' "$gradle"
sed -i 's/android:label="@string\/\(app_name\|main_activity_title\)"/android:label="Read Together"/' "$manifest"
grep -q 'applicationId = "io.github.blueend07.readtogether"' "$gradle" || { echo "app id not set"; exit 1; }
[ "$(grep -c 'android:label="Read Together"' "$manifest")" = 2 ] || { echo "app name not set"; exit 1; }

cat > src-tauri/gen/android/keystore.properties <<EOF
keyAlias=$KEY_ALIAS
password=$KEY_PASSWORD
storeFile=$KEYSTORE_FILE
EOF

version=$(node -p "require('./package.json').version")
apk="ReadTogether_${version}_${commit::7}_arm64.apk"
pnpm tauri android build -t aarch64
mkdir -p "$out"
cp src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release.apk "$out/$apk"
git checkout .

cat > "$out/build.env" <<EOF
APK_NAME=$apk
APK_PATH=$out/$apk
VERSION=$version
BUILD_NUMBER=$build
COMMIT=$commit
EOF
echo "Built $out/$apk (build $build)"
