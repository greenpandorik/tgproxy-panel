#!/usr/bin/env bash
# Run inside the disposable Compose project after migrations.
set -euo pipefail

echo "verifying a PostgreSQL 16 backup in a separate database"
backup="$(docker compose exec -T panel /app/panel db backup)"
file="$(sed -n 's/^backup written: \(.*\) ([0-9]* bytes)$/\1/p' <<<"$backup")"
[[ -n "$file" ]] || { echo "FAIL: backup path missing"; exit 1; }
docker compose exec -T panel /app/panel db verify "${file##*/}"
