#!/usr/bin/env bash
# Publishes a built APK to the fork's rolling release, with the update file
# (latest.json) the app reads to find it. The GitHub workflow runs this, and so
# does a PC after local.sh. Needs gh (signed in, or GITHUB_TOKEN) and node.
#
# Env, as build.sh writes them to build.env:
#      APK_PATH, VERSION, BUILD_NUMBER, COMMIT
#      REPO  owner/name of the fork
set -euo pipefail

: "${APK_PATH:?}" "${VERSION:?}" "${BUILD_NUMBER:?}" "${COMMIT:?}"
repo="${REPO:-${GITHUB_REPOSITORY:-BlueEnd07/readest}}"
tag=read-together-latest
apk=$(basename "$APK_PATH")
work=$(mktemp -d)

if ! gh release view "$tag" --repo "$repo" >/dev/null 2>&1; then
  gh release create "$tag" --repo "$repo" --prerelease --target "$COMMIT" \
    --title "Read Together (latest build)" \
    --notes "Latest Android build of the Read Together fork. Install the arm64 APK below."
fi

# The notes are the commits since the build this one replaces, whose commit is
# in the update file that build published.
field='process.stdout.write(String(JSON.parse(require("fs").readFileSync(0, "utf8")).commit || ""))'
prev=$(gh release download "$tag" --repo "$repo" --pattern latest.json --output - 2>/dev/null | node -e "$field" 2>/dev/null || true)
subjects=""
if [ -n "$prev" ] && [ "$prev" != "$COMMIT" ]; then
  subjects=$(gh api "repos/$repo/compare/$prev...$COMMIT" \
    --jq '[.commits[].commit.message | split("\n")[0]] | reverse | .[]' || true)
fi
[ -n "$subjects" ] || subjects=$(gh api "repos/$repo/commits/$COMMIT" --jq '.commit.message | split("\n")[0]')

SUBJECTS="$subjects" URL="https://github.com/$repo/releases/download/$tag/$apk" node -e '
  const env = process.env;
  const notes = env.SUBJECTS.split("\n").filter(Boolean).map((subject, i) => `${i + 1}. ${subject}`);
  const manifest = {
    version: `${env.VERSION}+${env.BUILD_NUMBER}`,
    pub_date: new Date().toISOString(),
    notes: notes.join(" "),
    commit: env.COMMIT,
    platforms: { "android-arm64": { url: env.URL } },
  };
  process.stdout.write(JSON.stringify(manifest, null, 2) + "\n");
' > "$work/latest.json"
cat "$work/latest.json"

# The APK goes up before the update file that points at it, and the older APKs
# go last, so a phone that checks mid-publish finds a file.
gh release upload "$tag" "$APK_PATH" --repo "$repo" --clobber
gh release upload "$tag" "$work/latest.json" --repo "$repo" --clobber
for old in $(gh release view "$tag" --repo "$repo" --json assets -q '.assets[].name' | grep '\.apk$' | grep -vx "$apk" || true); do
  gh release delete-asset "$tag" "$old" --repo "$repo" --yes
done
rm -rf "$work"
