#!/bin/sh
# The outer block is intentional. A truncated download must not start installation.
(
set -eu
umask 077
version=v0.2.0
base="https://github.com/SunnyDayDev/ai-privacy-guard/releases/download/$version"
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
dir="$HOME/.local/bin"
mkdir -p "$dir"
tmp=$(mktemp -d "$dir/.privacy-guard.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
get() {
  curl --proto '=https' --proto-redir '=https' -fsSL --retry 2 "$base/$1" -o "$1"
}
verify() {
  digest=$(awk -v file="$1" '$2==file {print $1}' SHA256SUMS)
  if command -v sha256sum >/dev/null; then
    actual=$(sha256sum "$1")
  else
    actual=$(shasum -a 256 "$1")
  fi
  [ "$digest" = "${actual%% *}" ] || { echo "Checksum failed for $1" >&2; exit 1; }
}
get SHA256SUMS
asset="privacy-guard-$arch-$os"
get "$asset"
verify "$asset"
chmod 755 "$asset"
"./$asset" --version
[ ! -d "$dir/privacy-guard" ] || exit 1
mv -f "$asset" "$dir/privacy-guard"
echo "Installed $dir/privacy-guard"
echo 'From a trusted project root run ~/.local/bin/privacy-guard init'
if command -v bb >/dev/null; then
  answer=${APG_INSTALL_BB:-ask}
  if [ "$answer" = ask ] && ( : </dev/tty ) 2>/dev/null; then
    printf 'Install the BB plugin from SunnyDayDev/ai-privacy-guard %s? [y/N] ' "$version" >/dev/tty
    read -r answer </dev/tty || answer=n
  fi
  case "$answer" in
    y|Y|yes)
      bb plugin install "git:https://github.com/SunnyDayDev/ai-privacy-guard.git@$version" --plugin ai-privacy-guard --yes
      echo 'Enable automatic checks in BB plugin settings after verifying your CLI.'
      ;;
  esac
fi
)
