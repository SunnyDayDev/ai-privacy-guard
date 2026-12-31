#!/bin/sh
# The outer block is intentional. A truncated download must not start installation.
(
set -eu
umask 077
unset CDPATH
default=v0.5.0
base=https://github.com/SunnyDayDev/ai-privacy-guard/releases/download
case "$(uname -s)" in
  Darwin) os=apple-darwin ;;
  Linux) os=unknown-linux-musl ;;
  *) echo 'Supported platforms are macOS and Linux.' >&2; exit 1 ;;
esac
case "$(uname -m)" in
  arm64|aarch64) arch=aarch64 ;;
  x86_64|amd64) arch=x86_64 ;;
  *) echo 'Supported CPUs are ARM64 and x86-64.' >&2; exit 1 ;;
esac

# Only independent pins need Python. Never interpolate unchecked pins into URLs.
check_selection() {
  python3 -IS - "$1" "$with_bb" <<'PY'
import json, os, re, sys

def unique(pairs):
    if len(dict(pairs)) != len(pairs):
        raise ValueError()
    return dict(pairs)

def manifest(name, version):
    with open(name + "/component.json", "rb") as file:
        data = json.loads(file.read(16385).decode("utf-8"), object_pairs_hook=unique)
    if (type(data) is not dict
            or set(data) != {"schema", "component", "version", "provides", "requires", "optional"}
            or type(data["schema"]) is not int or data["schema"] != 1
            or data["component"] != name or data["version"] != version):
        raise ValueError()
    for field in ("provides", "requires", "optional"):
        if type(data[field]) is not dict or any(
            not re.fullmatch("[a-z][a-z0-9-]{0,62}", key)
            or type(value) is not int or not 1 <= value <= 65535
            for key, value in data[field].items()
        ):
            raise ValueError()
    if data["requires"].keys() & data["optional"].keys():
        raise ValueError()
    return data

def agree(left, right):
    return all(left[key] == right[key] for key in left.keys() & right.keys())

def contracts(cli, bb, with_bb):
    legacy = {"cli": 1, "vault": 1}
    offered = legacy
    optional = {}
    if cli:
        release = manifest("cli", cli)
        offered = release["provides"]
        optional = release["optional"]
        if offered.get("cli") != 1 or release["requires"]:
            raise ValueError()
    if not with_bb:
        return
    needed = legacy
    provided = {"bb": 1}
    if bb:
        plugin = manifest("bb", bb)
        needed = plugin["requires"]
        provided = plugin["provides"]
        minimum = dict(legacy, strategy=1)
        if (provided.get("bb") != 1 or not minimum.items() <= needed.items()
                or not agree(plugin["optional"], offered)):
            raise ValueError()
    if (not needed.items() <= offered.items() or not agree(optional, provided)
            or not agree(offered, provided)):
        raise ValueError()

try:
    cli, bb = (os.environ.get(key) for key in ("APG_CLI_VERSION", "APG_BB_VERSION"))
    number = r"(?:0|[1-9][0-9]*)"
    pre = rf"(?:{number}|[0-9]*[A-Za-z-][A-Za-z0-9-]*)"
    semver = rf"{number}\.{number}\.{number}(?:-{pre}(?:\.{pre})*)?(?:\+[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?"
    for pin in (cli, bb):
        if pin is not None and (len(pin) > 100 or not re.fullmatch(semver, pin)):
            raise ValueError()
    if sys.argv[1] == "contracts":
        contracts(cli, bb, sys.argv[2] == "yes")
except (OSError, ValueError, TypeError, RecursionError):
    sys.exit("Invalid or incompatible CLI or BB release.")
PY
}

with_bb=no
if command -v bb >/dev/null; then
  answer=${APG_INSTALL_BB:-ask}
  if [ "$answer" = ask ] && ( : </dev/tty ) 2>/dev/null; then
    pin=$default
    if [ "${APG_BB_VERSION+x}" = x ]; then
      pin='(custom version)'
      case "$APG_BB_VERSION" in
        *[!0-9A-Za-z.+-]*|'') ;;
        *) [ "${#APG_BB_VERSION}" -gt 100 ] || pin="bb-v$APG_BB_VERSION" ;;
      esac
    fi
    printf 'Install the BB plugin from SunnyDayDev/ai-privacy-guard %s? [y/N] ' "$pin" >/dev/tty
    read -r answer </dev/tty || answer=n
  fi
  case "$answer" in
    y|Y|yes) with_bb=yes ;;
  esac
fi
[ "$with_bb" = yes ] || unset APG_BB_VERSION
independent=${APG_CLI_VERSION+x}${APG_BB_VERSION+x}
[ -z "$independent" ] || check_selection versions
cli_tag=${APG_CLI_VERSION+cli-v$APG_CLI_VERSION}
bb_tag=${APG_BB_VERSION+bb-v$APG_BB_VERSION}

dir="$HOME/.local/bin"
mkdir -p "$dir"
tmp=$(mktemp -d "$dir/.privacy-guard.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
get() {
  curl -q --proto '=https' --proto-redir '=https' -fsSL --retry 2 --max-filesize "$3" "$base/$1/$2" -o "$2"
  [ "$(wc -c < "$2")" -le "$3" ] || { echo 'Release asset too large.' >&2; exit 1; }
}
verify() {
  digest=$(awk -v file="$1" '$2==file {count++; if (NF==2) hash=$1}
    END {if (count==1) print hash}' SHA256SUMS)
  if command -v sha256sum >/dev/null; then
    actual=$(sha256sum "$1")
  else
    actual=$(shasum -a 256 "$1")
  fi
  if [ "${#digest}" -ne 64 ] || [ "$digest" != "${actual%% *}" ]; then
    echo "Checksum failed for $1" >&2
    exit 1
  fi
}
release() {
  mkdir "$1"
  cd "$1"
  get "${2:-$default}" SHA256SUMS 65536
  if [ -n "$2" ]; then
    get "$2" component.json 16384
    verify component.json
  fi
  cd ..
}
release cli "$cli_tag"
[ -z "$bb_tag" ] || release bb "$bb_tag"
[ -z "$independent" ] || check_selection contracts

cd cli
asset="privacy-guard-$arch-$os"
get "${cli_tag:-$default}" "$asset" 134217728
verify "$asset"
chmod 755 "$asset"
reported=$("./$asset" --version)
if [ -n "$cli_tag" ] && [ "$reported" != "privacy-guard $APG_CLI_VERSION" ]; then
  echo 'Unexpected CLI version.' >&2
  exit 1
fi
printf '%s\n' "$reported"
[ ! -d "$dir/privacy-guard" ] || exit 1
mv -f "$asset" "$dir/privacy-guard"
echo "Installed $dir/privacy-guard"
echo 'From a trusted project root run ~/.local/bin/privacy-guard init'
if [ "$with_bb" = yes ]; then
  bb plugin install "git:https://github.com/SunnyDayDev/ai-privacy-guard.git@${bb_tag:-$default}" --plugin ai-privacy-guard --yes
  echo 'Enable automatic checks in BB plugin settings after verifying your CLI.'
fi
)
