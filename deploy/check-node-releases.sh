#!/usr/bin/env bash
# Validate the Linux x86_64 downloads used by the installer on a disposable Ubuntu runner.
set -euo pipefail
cd "$(dirname "$0")/.."
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

version="$(sed -n 's/^TELEMT_VERSION=//p' .env.example)"
sha="$(sed -n 's/^TELEMT_SHA256_X86_64=//p' .env.example)"
curl -fsSL --retry 3 "https://github.com/telemt/telemt/releases/download/$version/telemt-x86_64-linux-gnu.tar.gz" -o "$work/engine.tgz"
echo "$sha  $work/engine.tgz" | sha256sum -c -
tar -xzf "$work/engine.tgz" -C "$work" telemt
"$work/telemt" --version | grep -F "$version"

version="$(awk -F '"' '/^[[:space:]]*CaddyVersion *=/ {print $2}' internal/nodeinstall/render.go)"
sha="$(awk -F '"' '/^[[:space:]]*CaddySHA256 *=/ {print $2}' internal/nodeinstall/render.go)"
curl -fsSL --retry 3 "https://github.com/caddyserver/caddy/releases/download/v$version/caddy_${version}_linux_amd64.tar.gz" -o "$work/caddy.tgz"
echo "$sha  $work/caddy.tgz" | sha256sum -c -
tar -xzf "$work/caddy.tgz" -C "$work" caddy
"$work/caddy" version | grep -F "v$version"
# Substitute just the two installer variables, without executing the rendered script.
sed -n '/^cat > \/etc\/caddy\/Caddyfile <<EOF$/,/^EOF$/p' internal/nodeinstall/script.sh.tmpl |
  sed '1d;$d;s/\$ACME_EMAIL/admin@example.org/;s/\$NODE_HOSTNAME/node.example.org/' > "$work/Caddyfile"
grep -q node.example.org "$work/Caddyfile"
"$work/caddy" validate --config "$work/Caddyfile" --adapter caddyfile
