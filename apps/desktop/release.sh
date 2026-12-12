#!/usr/bin/env bash

set -euo pipefail

usage() {
  cat <<'EOF'
usage: ./release.sh <version>

Example:
  ./release.sh 1.3.0
EOF
}

if [[ $# -ne 1 ]]; then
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

CURRENT_BRANCH="$(git -C "$REPO_ROOT" rev-parse --abbrev-ref HEAD)"
if [[ "$CURRENT_BRANCH" != "main" ]]; then
  echo "error: release must run from main (current: $CURRENT_BRANCH)"
  exit 1
fi

if [[ -n "$(git -C "$REPO_ROOT" status --short)" ]]; then
  echo "error: git worktree is not clean"
  git -C "$REPO_ROOT" status --short
  exit 1
fi

CURRENT_VERSION="$(node -p "require('./package.json').version")"
if [[ "$CURRENT_VERSION" == "$VERSION" ]]; then
  echo "error: package.json is already at version $VERSION"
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

echo "==> Bumping version: $CURRENT_VERSION -> $VERSION"
npm version "$VERSION" --no-git-tag-version

echo "==> Validating node typecheck"
npm run typecheck:node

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

echo "==> Creating release commit"
git -C "$REPO_ROOT" add apps/desktop/package.json apps/desktop/package-lock.json
git -C "$REPO_ROOT" commit -m "Release $TAG

Co-Authored-By: Claude Code <noreply@anthropic.com>"

echo "==> Creating git tag"
git -C "$REPO_ROOT" tag -a "$TAG" -m "Release $TAG"

echo "==> Pushing commit and tag"
git -C "$REPO_ROOT" push origin main
git -C "$REPO_ROOT" push origin "$TAG"

# Build through the same unified pipeline every other build uses, so the
# release gets both Mac architectures, the universal Windows installer, and
# the post-package signature + launch checks. `npm run release` (a bare
# `electron-builder --mac --publish always`) skipped all of that.
echo "==> Building, signing, notarizing, and publishing"
node scripts/build-all.mjs --publish

echo
echo "Release complete:"
echo "  tag:     $TAG"
echo "  release: https://github.com/Rodgervvv/OpenMail/releases/tag/$TAG"
