#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

[[ $# == 1 ]] || { echo 'Usage: setu-verify.sh /path/to/backup-set' >&2; exit 1; }
B="$(realpath "$1")"
[[ -d "$B" && "$(basename "$B")" != .partial-* && -f "$B/SHA256SUMS" && -f "$B/finished-at" ]] || { echo 'Not a completed backup set.' >&2; exit 1; }
cd "$B"
sha256sum --quiet -c SHA256SUMS
[[ -s database/manifest.tsv ]] || { echo 'Database manifest missing.' >&2; exit 1; }
while IFS=$'\t' read -r name file; do
  [[ "$file" =~ ^(app|db-[0-9]+)\.dump$ && -s "database/$file" && -s "database/$file.toc" ]] || { echo "Invalid dump entry: $name" >&2; exit 1; }
done < database/manifest.tsv
case "$(cat mode)" in
  database) ;;
  full)
    [[ -d uploads && -s database/globals.sql && -s coordinated-at && -s app-image-id && -s db-image-id ]]
    tar -tzf settings/host-settings.tar.gz >/dev/null
    tar -tzf application-source.tar.gz >/dev/null
    gzip -t images.tar.gz
    gzip -t app-filesystem.tar.gz
    ;;
  *) echo 'Unknown backup mode.' >&2; exit 1 ;;
esac
printf 'VERIFIED: %s (%s)\n' "$B" "$(cat mode)"
echo 'Integrity checks passed. A separate restore drill is still required.'
