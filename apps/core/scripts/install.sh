#!/usr/bin/env sh
# Download core-cli for this machine from the newest Core release on a channel. The
# release manifest's minisign signature is checked against the release key first, then the
# binary against the manifest's SHA-256. Then run `sudo core-cli setup` to set the Core up as a
# service. From there Core updates itself and checks every update's signature the same way.
set -eu

repository="amberitedev/code"
# The release key. The same as PUBLIC_KEY in apps/core/src/update/release.rs; the release
# workflow refuses to publish when they differ.
public_key="RWQqPj5ql/C7RJ/2nm3MHZkzq7zGJNkPz82ttxT3HnQokqfiRH2Uqzjb"
channel="stable"
install_dir="${CORE_INSTALL_DIR:-$HOME/.local/bin}"

while [ "$#" -gt 0 ]; do
	case "$1" in
		--channel) channel="$2"; shift 2 ;;
		--install-dir) install_dir="$2"; shift 2 ;;
		*) printf '%s\n' "Unknown option: $1" >&2; exit 2 ;;
	esac
done

case "$(uname -s)-$(uname -m)" in
	Linux-x86_64) asset="core-cli-linux-x64" ;;
	Linux-aarch64 | Linux-arm64) asset="core-cli-linux-arm64" ;;
	Darwin-arm64) asset="core-cli-macos-arm64" ;;
	*) printf '%s\n' "The Amberite Core is released for Linux x64, Linux arm64, macOS arm64, and Windows x64." >&2; exit 1 ;;
esac

command -v curl >/dev/null 2>&1 || { printf '%s\n' "curl is required." >&2; exit 1; }
command -v python3 >/dev/null 2>&1 || { printf '%s\n' "python3 is required." >&2; exit 1; }
command -v minisign >/dev/null 2>&1 || {
	printf '%s\n' "minisign is required to check the release's signature. Install it first:" >&2
	printf '%s\n' "  Debian or Ubuntu: sudo apt install minisign" >&2
	printf '%s\n' "  macOS: brew install minisign" >&2
	exit 1
}

temporary_dir="$(mktemp -d)"
cleanup() { rm -rf "$temporary_dir"; }
trap cleanup EXIT INT TERM

# The same rules as Core's updater: core-v tags only, and each channel also gets the ones
# before it (beta gets stable releases, alpha gets both). The Modrinth App's releases share the
# list, so it is read page by page until a page holds a release on the channel.
cat > "$temporary_dir/resolve.py" <<'EOF'
import json, re, sys

releases = json.load(open(sys.argv[1]))
allowed = {"stable": ["stable"], "beta": ["stable", "beta"], "alpha": ["stable", "beta", "alpha"]}[sys.argv[2]]
pattern = re.compile(r"core-v(\d+)\.(\d+)\.(\d+)(?:-(beta|alpha)(?:\.(\d+))?)?$")
order = {"alpha": 0, "beta": 1, None: 2}
best = None
for release in releases:
    match = pattern.match(release["tag_name"])
    if release.get("draft") or not match:
        continue
    major, minor, patch, pre, number = match.groups()
    if (pre or "stable") not in allowed:
        continue
    key = (int(major), int(minor), int(patch), order[pre], int(number or 0))
    if best is None or key > best[0]:
        best = (key, release["tag_name"])
print(best[1] if best else "")
EOF
tag=""
for page in 1 2 3 4 5; do
	curl --fail --silent --show-error "https://api.github.com/repos/$repository/releases?per_page=100&page=$page" -o "$temporary_dir/releases.json"
	tag="$(python3 "$temporary_dir/resolve.py" "$temporary_dir/releases.json" "$channel")"
	[ -n "$tag" ] && break
	grep -q '"tag_name"' "$temporary_dir/releases.json" || break
done
[ -n "$tag" ] || { printf '%s\n' "No Amberite Core release is on the $channel channel yet." >&2; exit 1; }

base_url="https://github.com/$repository/releases/download/$tag"
curl --fail --location --silent --show-error "$base_url/$asset" -o "$temporary_dir/core-cli"
curl --fail --location --silent --show-error "$base_url/core-manifest.json" -o "$temporary_dir/manifest.json"
curl --fail --location --silent --show-error "$base_url/core-manifest.json.minisig" -o "$temporary_dir/manifest.json.minisig"
# Nothing in the manifest is used before its signature checks out.
minisign -V -q -P "$public_key" -m "$temporary_dir/manifest.json" -x "$temporary_dir/manifest.json.minisig" || {
	printf '%s\n' "The release manifest's signature is not valid, so nothing was installed." >&2
	exit 1
}
python3 - "$temporary_dir/manifest.json" "$temporary_dir/core-cli" "$asset" <<'EOF'
import hashlib, json, sys

manifest = json.load(open(sys.argv[1]))
expected = next(file["sha256"] for file in manifest["files"] if file["name"] == sys.argv[3])
if hashlib.sha256(open(sys.argv[2], "rb").read()).hexdigest() != expected:
    sys.exit("The download does not match the release manifest.")
EOF

mkdir -p "$install_dir"
install -m 0755 "$temporary_dir/core-cli" "$install_dir/core-cli"
printf '%s\n' "Installed the Amberite Core ${tag#core-v} to $install_dir/core-cli"
printf '%s\n' "Set it up as a service with: sudo $install_dir/core-cli setup"
