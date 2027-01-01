#!/usr/bin/env sh
# Build the Bubblewrap that the Core for Linux carries inside (see apps/core/build.rs) for this
# machine's processor: one file that needs no library of the system. Needs Docker. Leaves `bwrap`
# and the source it was built from in the folder given.
set -eu

out="${1:?the folder to put it in}"
version="0.13.1"
sha256="0e85c8702248b8dd64144f594147553650cdd0e4c951690345faace79c217c4d"
source="bubblewrap-$version.tar.xz"
image="alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f"

mkdir -p "$out"
out="$(cd "$out" && pwd)"
curl --fail --location --silent --show-error \
	"https://github.com/containers/bubblewrap/releases/download/v$version/$source" -o "$out/$source"
echo "$sha256  $out/$source" | sha256sum --check --quiet

docker run --rm --volume "$out:/out" "$image" sh -euc "
	apk add --quiet build-base meson libcap-dev libcap-static linux-headers
	tar -xf /out/$source
	cd bubblewrap-$version
	meson setup build --buildtype=release --strip -Dprefer_static=true -Dc_link_args=-static \
		-Dman=disabled -Dselinux=disabled -Dbash_completion=disabled -Dzsh_completion=disabled -Dtests=false
	meson compile -C build
	install -m 0755 -s build/bwrap /out/bwrap
"
"$out/bwrap" --version
