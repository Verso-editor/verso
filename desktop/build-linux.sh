#!/bin/sh
# Build the Linux installers for Verso desktop: an AppImage (runs anywhere), a .deb (Debian, Ubuntu, Mint)
# and an .rpm (Fedora, openSUSE). They land in desktop/dist/.
#
# The build runs in a Debian container (podman or docker), so it works the same on any Linux and needs
# nothing installed here except the container tool. The source is copied in read-only; only dist/ is written.
#   ./build-linux.sh            all three
#   ./build-linux.sh AppImage   just one (AppImage, deb or rpm)
set -eu
cd "$(dirname "$0")"
TARGETS="${*:-AppImage deb rpm}"
for t in $TARGETS; do
  case "$t" in AppImage|deb|rpm) ;; *) echo "unknown target: $t (use AppImage, deb or rpm)" >&2; exit 2 ;; esac
done
RUN=$(command -v podman || command -v docker || true)
[ -n "$RUN" ] || { echo "needs podman or docker" >&2; exit 1; }
IMAGE=docker.io/library/node:24-bookworm
CACHE="${XDG_CACHE_HOME:-$HOME/.cache}"
mkdir -p dist "$CACHE/electron" "$CACHE/electron-builder"
SRC=$(cd .. && pwd)

"$RUN" run --rm \
  -v "$SRC:/src:ro,z" \
  -v "$(pwd)/dist:/out:z" \
  -v "$CACHE/electron:/root/.cache/electron:z" \
  -v "$CACHE/electron-builder:/root/.cache/electron-builder:z" \
  -e TARGETS="$TARGETS" \
  "$IMAGE" sh -euc '
    apt-get update -qq && apt-get install -y -qq --no-install-recommends rpm >/dev/null
    mkdir /build
    cd /src
    # only what the app is built from (no node_modules, no old builds)
    tar --exclude=desktop/node_modules --exclude=desktop/dist -cf - core desktop extensions static sync ai LICENSE | tar -xf - -C /build
    cd /build/desktop
    npm ci --no-audit --no-fund --loglevel=error
    npx electron-builder --linux $TARGETS --x64 --publish never
    cp dist/*.AppImage dist/*.deb dist/*.rpm /out/ 2>/dev/null || true
  '
ls -la dist/*.AppImage dist/*.deb dist/*.rpm 2>/dev/null || true
