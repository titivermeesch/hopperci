#!/usr/bin/env bash
# Copy action/ to the titivermeesch/hopper-action repo, which is what `uses: titivermeesch/hopper-action@v1` runs.
# When something changed it commits, tags the next v1.x.y, moves the v1 tag and creates a release there.
#   GH_TOKEN=<token with contents:write on hopper-action> scripts/sync-action.sh <hopperci version>
set -euo pipefail
cd "$(dirname "$0")/.."

REPO=titivermeesch/hopper-action
VERSION=${1:?usage: scripts/sync-action.sh <hopperci version>}
: "${GH_TOKEN:?GH_TOKEN must be a token that can push to $REPO}"

dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
git clone -q "https://x-access-token:$GH_TOKEN@github.com/$REPO.git" "$dir"
find "$dir" -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
cp -r action/. "$dir/"

cd "$dir"
git add -A
if git diff --cached --quiet; then
  echo "$REPO already matches action/, nothing to sync"
  exit 0
fi

git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
git commit -q -m "Sync from hopperci v$VERSION"

last=$(git tag --list 'v1.*.*' --sort=-v:refname | head -1)
IFS=. read -r major minor patch <<<"${last#v}"
next="v$major.$minor.$((patch + 1))"
git tag -a "$next" -m "$next (hopperci v$VERSION)"
git tag -f "v$major"
git push -q origin main "$next"
git push -q -f origin "v$major"
gh release create "$next" --repo "$REPO" --title "$next" --notes "Runs hopperci v$VERSION."
echo "synced $REPO to $next"
