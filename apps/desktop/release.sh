#!/usr/bin/env bash

set -euo pipefail

DRY_RUN=false
RELEASE_PUBLISHED=false
RELEASE_TAG_PUSHED=false
RELEASE_COMMIT_CREATED=false
RELEASE_COMMIT_SHA=
RELEASE_BASE_SHA=

cleanup_release() {
  local exit_code=$?
  if [[ "$DRY_RUN" == "false" && "$RELEASE_PUBLISHED" == "false" ]]; then
    if gh release view "$TAG" >/dev/null 2>&1; then
      echo "==> Removing incomplete draft release $TAG"
      gh release delete "$TAG" --yes >/dev/null 2>&1 ||
        echo "warning: could not remove draft release $TAG; remove it manually"
    fi
    if [[ "$RELEASE_TAG_PUSHED" == "true" ]]; then
      echo "==> Removing remote tag $TAG"
      git -C "$REPO_ROOT" push origin ":refs/tags/$TAG" >/dev/null 2>&1 ||
        echo "warning: could not remove remote tag $TAG; remove it manually"
      echo "==> Restoring remote main to the pre-release commit"
      git -C "$REPO_ROOT" push \
        --force-with-lease="refs/heads/main:$RELEASE_COMMIT_SHA" \
        origin "$RELEASE_BASE_SHA:main" >/dev/null 2>&1 ||
        echo "warning: could not restore remote main; restore it manually"
      git -C "$REPO_ROOT" fetch origin main >/dev/null 2>&1 || true
    fi
  fi
  if [[ "$DRY_RUN" == "false" && "$RELEASE_PUBLISHED" == "false" ]]; then
    echo "==> Restoring local release worktree to the pre-release commit"
    git -C "$REPO_ROOT" tag -d "$TAG" >/dev/null 2>&1 || true
    git -C "$REPO_ROOT" reset --hard "$RELEASE_BASE_SHA" >/dev/null 2>&1 ||
      echo "warning: could not reset the local release worktree"
  fi
  exit "$exit_code"
}

usage() {
  cat <<'EOF'
usage: ./release.sh [--dry-run] <version>

Example:
  ./release.sh --dry-run 1.3.0
  ./release.sh 1.3.0
EOF
}

if [[ $# -eq 2 && "$1" == "--dry-run" ]]; then
  DRY_RUN=true
  shift
elif [[ $# -ne 1 || "$1" == "--dry-run" ]]; then
  usage
  exit 1
fi

VERSION="$1"
TAG="v$VERSION"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$ROOT_DIR/../.." && pwd)"
SIGNING_ENV="$REPO_ROOT/.signing/release.env"

if [[ ! "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+([-.][0-9A-Za-z.-]+)?$ ]]; then
  echo "error: version must look like 1.3.0 or 1.3.0-beta.1"
  exit 1
fi

cd "$ROOT_DIR"

if [[ ! -f package.json ]]; then
  echo "error: package.json not found in $ROOT_DIR"
  exit 1
fi

if [[ ! -f "$SIGNING_ENV" ]]; then
  echo "error: .signing/release.env not found at $SIGNING_ENV"
  exit 1
fi

CURRENT_VERSION="$(node -p "require('./package.json').version")"
if [[ "$CURRENT_VERSION" == "$VERSION" ]]; then
  echo "error: package.json is already at version $VERSION"
  exit 1
fi

CURRENT_BRANCH="$(git -C "$REPO_ROOT" rev-parse --abbrev-ref HEAD)"
if [[ "$CURRENT_BRANCH" != "main" ]]; then
  echo "error: release must run from main (current: $CURRENT_BRANCH)"
  exit 1
fi

if git -C "$REPO_ROOT" rev-parse "$TAG" >/dev/null 2>&1; then
  echo "error: git tag $TAG already exists locally"
  exit 1
fi

if git -C "$REPO_ROOT" ls-remote --tags origin "refs/tags/$TAG" | grep -q "$TAG"; then
  echo "error: git tag $TAG already exists on origin"
  exit 1
fi

# Export the signing credentials so `npm run dist` picks them up too; it reads
# the same file itself, and electron-builder needs CSC_LINK from the env.
set -a
# shellcheck source=/dev/null
. "$SIGNING_ENV"
set +a

# electron-builder uploads the assets itself, which needs a GitHub token.
if [[ -z "${GH_TOKEN:-}" ]]; then
  GH_TOKEN="$(gh auth token 2>/dev/null || true)"
fi
if [[ -z "${GH_TOKEN:-}" ]]; then
  echo "error: no GH_TOKEN — set it in .signing/release.env or run 'gh auth login'"
  exit 1
fi
export GH_TOKEN

WORKTREE_STATUS="$(git -C "$REPO_ROOT" status --short)"
if [[ -n "$WORKTREE_STATUS" && "$DRY_RUN" == "false" ]]; then
  echo "error: git worktree is not clean"
  printf '%s\n' "$WORKTREE_STATUS"
  exit 1
fi

RELEASE_BASE_SHA="$(git -C "$REPO_ROOT" rev-parse HEAD)"
trap cleanup_release EXIT

echo "==> Bumping version: $CURRENT_VERSION -> $VERSION"
npm version "$VERSION" --no-git-tag-version

echo "==> Running release checks"
npm run check:release

echo "==> Building, verifying, and preparing release artifacts"
node scripts/build-all.mjs --prepare-release

ARTIFACTS=(
  "release/OpenMail-$VERSION-mac-arm64.dmg"
  "release/OpenMail-$VERSION-mac-arm64.zip"
  "release/OpenMail-$VERSION-mac-x64.dmg"
  "release/OpenMail-$VERSION-mac-x64.zip"
  "release/OpenMail-$VERSION-win-setup.exe"
  "release/latest-mac.yml"
  "release/latest.yml"
)
EXPECTED_ASSETS="$(
  for artifact in "${ARTIFACTS[@]}"; do
    basename "$artifact"
  done | sort
)"
node - "$VERSION" <<'NODE'
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const yaml = require('js-yaml')

const version = process.argv[2]

function verifyManifest(name, expectedFiles, expectedPath) {
  const manifest = yaml.load(fs.readFileSync(`release/${name}`, 'utf8'))
  const files = Array.isArray(manifest?.files) ? manifest.files : []
  if (
    manifest?.version !== version ||
    files.length !== expectedFiles.length ||
    expectedFiles.some((file) => !files.some((entry) => entry.url === file)) ||
    manifest.path !== expectedPath
  ) {
    throw new Error(`${name} does not describe the ${version} release artifacts`)
  }
  for (const file of files) {
    const bytes = fs.readFileSync(`release/${file.url}`)
    const digest = createHash('sha512').update(bytes).digest('base64')
    if (digest !== file.sha512 || bytes.length !== file.size) {
      throw new Error(`${name}: ${file.url} does not match its recorded SHA-512 and size`)
    }
  }
}

verifyManifest(
  'latest-mac.yml',
  [
    `OpenMail-${version}-mac-arm64.zip`,
    `OpenMail-${version}-mac-x64.zip`,
    `OpenMail-${version}-mac-arm64.dmg`,
    `OpenMail-${version}-mac-x64.dmg`
  ],
  `OpenMail-${version}-mac-arm64.zip`
)
verifyManifest(
  'latest.yml',
  [`OpenMail-${version}-win-setup.exe`],
  `OpenMail-${version}-win-setup.exe`
)
NODE

for artifact in "${ARTIFACTS[@]}"; do
  if [[ ! -s "$artifact" ]]; then
    echo "error: missing or empty release artifact: $artifact"
    exit 1
  fi
done

if [[ "$DRY_RUN" == "true" ]]; then
  echo
  echo "Dry run complete. Verified artifacts:"
  printf '  %s\n' "${ARTIFACTS[@]}"
  exit 0
fi

echo "==> Creating release commit"
# `npm version` in this non-workspace package bumps both the desktop manifest
# and its lockfile. Stage only those two paths so the root manifest cannot be
# included accidentally.
git -C "$REPO_ROOT" add "$ROOT_DIR/package.json" "$ROOT_DIR/package-lock.json"
git -C "$REPO_ROOT" commit -m "Release $TAG

Co-Authored-By: Claude Code <noreply@anthropic.com>"
RELEASE_COMMIT_CREATED=true
RELEASE_COMMIT_SHA="$(git -C "$REPO_ROOT" rev-parse HEAD)"

echo "==> Creating git tag"
git -C "$REPO_ROOT" tag -a "$TAG" -m "Release $TAG"

echo "==> Pushing commit and tag"
git -C "$REPO_ROOT" push --atomic origin main "$TAG"
RELEASE_TAG_PUSHED=true

echo "==> Creating draft GitHub release"
gh release create "$TAG" \
  --draft \
  --verify-tag \
  --title "OpenMail $VERSION" \
  --generate-notes

echo "==> Uploading verified release artifacts"
gh release upload "$TAG" "${ARTIFACTS[@]}" --clobber

echo "==> Verifying uploaded assets"
ACTUAL_ASSETS="$(
  gh release view "$TAG" --json assets --jq '.assets[].name' | sort
)"
if [[ "$ACTUAL_ASSETS" != "$EXPECTED_ASSETS" ]]; then
  echo "error: uploaded assets do not match the expected release set"
  diff <(printf '%s\n' "$EXPECTED_ASSETS") <(printf '%s\n' "$ACTUAL_ASSETS") || true
  echo "The draft release remains available at:"
  echo "  https://github.com/Rodgervvv/OpenMail/releases"
  exit 1
fi

echo "==> Publishing GitHub release"
if [[ "$VERSION" =~ -[0-9A-Za-z.-]+$ ]]; then
  gh release edit "$TAG" --draft=false --prerelease
else
  gh release edit "$TAG" --draft=false
fi
RELEASE_PUBLISHED=true
trap - EXIT

echo
echo "Release complete:"
echo "  tag:     $TAG"
echo "  release: https://github.com/Rodgervvv/OpenMail/releases/tag/$TAG"
