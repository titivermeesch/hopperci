#!/usr/bin/env bash
# Build, test and check the npm packages. Without --publish it only does a dry run.
#   scripts/release.sh            # dry run
#   scripts/release.sh --publish  # publish @hopperci/core, @hopperci/agent and hopperci (needs `npm login`)
set -euo pipefail
cd "$(dirname "$0")/.."

PUBLISH=0
[[ "${1:-}" == "--publish" ]] && PUBLISH=1

test -f packages/core/assets/hopper-harness.jar || { echo "missing harness jar: run 'pnpm harness'"; exit 1; }

pnpm install --frozen-lockfile
pnpm --filter @hopperci/core --filter @hopperci/agent --filter hopperci run build
pnpm --filter @hopperci/core --filter hopperci run test

OUT=.release
rm -rf "$OUT" && mkdir -p "$OUT"
for pkg in packages/core packages/agent packages/cli; do
  (cd "$pkg" && pnpm pack --pack-destination "../../$OUT" >/dev/null)
done

check() { local files; files=$(tar -tzf "$1"); grep -qx "package/$2" <<<"$files" || { echo "$1 is missing $2"; exit 1; }; }
for tgz in "$OUT"/*.tgz; do
  check "$tgz" "package.json"
  check "$tgz" "LICENSE"
  check "$tgz" "README.md"
  if grep -q "\.test\.js$" <<<"$(tar -tzf "$tgz")"; then echo "$tgz contains test files"; exit 1; fi
  if grep -q '"workspace:' <<<"$(tar -xOzf "$tgz" package/package.json)"; then echo "$tgz still has workspace: dependencies"; exit 1; fi
done
check "$OUT"/hopperci-core-*.tgz "assets/hopper-harness.jar"
check "$OUT"/hopperci-core-*.tgz "dist/index.js"
check "$OUT"/hopperci-core-*.tgz "dist/bot-host.js"
check "$OUT"/hopperci-agent-*.tgz "dist/index.js"
check "$OUT"/hopperci-[0-9]*.tgz "dist/index.js"

# A release that failed halfway can be run again: versions already on npm are skipped.
publish() {
  local name version
  name=$(tar -xOzf "$1" package/package.json | node -p 'JSON.parse(require("fs").readFileSync(0)).name')
  version=$(tar -xOzf "$1" package/package.json | node -p 'JSON.parse(require("fs").readFileSync(0)).version')
  if [[ "$(npm view "$name@$version" version 2>/dev/null)" == "$version" ]]; then
    echo "$name@$version is already published, skipping"
  elif [[ $PUBLISH == 1 ]]; then npm publish "$1" --access public
  else npm publish "$1" --access public --dry-run; fi
}

# Order matters: the CLI depends on the other two.
for name in core agent; do publish "$(ls "$OUT"/hopperci-$name-*.tgz)"; done
publish "$(ls "$OUT"/hopperci-[0-9]*.tgz)"

echo "packages in $OUT/ $( [[ $PUBLISH == 1 ]] && echo published || echo checked, nothing published )"
