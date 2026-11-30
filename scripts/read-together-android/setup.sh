#!/usr/bin/env bash
# Sets up a Linux machine (or WSL) to build the Read Together APK without the
# GitHub workflow. Everything goes into one folder, $RT_BUILD (default
# ~/read-together-build): JDK 17, Node 24, pnpm, Rust, the Android SDK and NDK
# and a clone of the fork. Nothing is installed system-wide and no sudo is
# needed; delete the folder to undo it. Safe to run again.
#
# Needs gcc, make, git, curl, unzip, tar and xz on the machine already.
set -euo pipefail

RT_BUILD="${RT_BUILD:-$HOME/read-together-build}"
REPO_URL="${REPO_URL:-https://github.com/BlueEnd07/readest.git}"
NDK_VERSION=28.2.13676358
tools="$RT_BUILD/tools"
mkdir -p "$tools"
cd "$tools"

if [ ! -x jdk/bin/java ]; then
  echo "== JDK 17"
  curl -fL --retry 3 -o jdk.tar.gz \
    "https://api.adoptium.net/v3/binary/latest/17/ga/linux/x64/jdk/hotspot/normal/eclipse"
  rm -rf jdk && mkdir jdk && tar -xzf jdk.tar.gz -C jdk --strip-components=1 && rm jdk.tar.gz
fi

if [ ! -x node/bin/node ]; then
  echo "== Node 24"
  file=$(curl -fsSL https://nodejs.org/dist/latest-v24.x/SHASUMS256.txt | grep -o 'node-v[0-9.]*-linux-x64.tar.xz')
  curl -fL --retry 3 -o node.tar.xz "https://nodejs.org/dist/latest-v24.x/$file"
  rm -rf node && mkdir node && tar -xJf node.tar.xz -C node --strip-components=1 && rm node.tar.xz
fi
export PATH="$tools/node/bin:$PATH"
[ -x node/bin/pnpm ] || npm install -g pnpm@11.1.1

export RUSTUP_HOME="$tools/rustup" CARGO_HOME="$tools/cargo"
if [ ! -x cargo/bin/cargo ]; then
  echo "== Rust"
  curl -fsSL https://sh.rustup.rs | sh -s -- -y --no-modify-path --profile minimal \
    --default-toolchain stable --target aarch64-linux-android
fi

export JAVA_HOME="$tools/jdk" ANDROID_HOME="$tools/android-sdk"
sdkmanager="$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager"
if [ ! -x "$sdkmanager" ]; then
  echo "== Android command-line tools"
  curl -fL --retry 3 -o cmdline-tools.zip \
    https://dl.google.com/android/repository/commandlinetools-linux-13114758_latest.zip
  rm -rf "$ANDROID_HOME/cmdline-tools" && mkdir -p "$ANDROID_HOME/cmdline-tools"
  unzip -q cmdline-tools.zip -d "$ANDROID_HOME/cmdline-tools"
  mv "$ANDROID_HOME/cmdline-tools/cmdline-tools" "$ANDROID_HOME/cmdline-tools/latest"
  rm cmdline-tools.zip
fi
if [ ! -d "$ANDROID_HOME/ndk/$NDK_VERSION" ]; then
  echo "== Android SDK packages"
  yes | "$sdkmanager" --licenses >/dev/null || true
  "$sdkmanager" "platform-tools" "ndk;$NDK_VERSION"
fi

if [ ! -d "$RT_BUILD/readest/.git" ]; then
  echo "== Clone"
  git clone --branch read-together "$REPO_URL" "$RT_BUILD/readest"
fi

cat > "$RT_BUILD/env.sh" <<EOF
export JAVA_HOME="$tools/jdk"
export ANDROID_HOME="$tools/android-sdk"
export NDK_HOME="$tools/android-sdk/ndk/$NDK_VERSION"
export RUSTUP_HOME="$tools/rustup"
export CARGO_HOME="$tools/cargo"
export PATH="$tools/jdk/bin:$tools/node/bin:$tools/cargo/bin:$tools/android-sdk/platform-tools:\$PATH"
EOF
echo "== Ready: $RT_BUILD"
