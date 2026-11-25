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

# Order matters: the CLI depends on the other two.
for name in core agent; do
  tgz=$(ls "$OUT"/hopperci-$name-*.tgz)
  if [[ $PUBLISH == 1 ]]; then npm publish "$tgz" --access public; else npm publish "$tgz" --access public --dry-run; fi
done
tgz=$(ls "$OUT"/hopperci-[0-9]*.tgz)
if [[ $PUBLISH == 1 ]]; then npm publish "$tgz" --access public; else npm publish "$tgz" --access public --dry-run; fi

echo "packages in $OUT/ $( [[ $PUBLISH == 1 ]] && echo published || echo checked, nothing published )"
