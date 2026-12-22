#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

[[ "$(uname -s)" == Linux && "$EUID" == 0 ]] || { echo 'Run as root on Linux.' >&2; exit 1; }
[[ $# == 1 ]] || { echo 'Usage: setu-export-encrypted.sh /path/to/completed-backup' >&2; exit 1; }
command -v gpg >/dev/null || { echo 'GnuPG is required.' >&2; exit 1; }
B="$(realpath "$1")"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
bash "$HERE/setu-backup.sh" verify "$B"
[[ "$(cat "$B/mode")" == full ]] || { echo 'Use the coordinated full backup.' >&2; exit 1; }
OUT="${B}.tar.gpg"
[[ ! -e "$OUT" && ! -e "$OUT.sha256" ]] || { echo 'Encrypted export already exists; refusing overwrite.' >&2; exit 1; }
export GPG_TTY="$(tty)"
PART="$(mktemp "${OUT}.partial.XXXXXX")"
echo 'Choose a strong backup passphrase at the GnuPG prompt and retain it in the company vault.'
echo 'The archive contains credentials. Never send its passphrase in chat.'
tar -C "$(dirname "$B")" -cf - "$(basename "$B")" |
  gpg --symmetric --cipher-algo AES256 --output "$PART" --yes
[[ -s "$PART" ]]
mv -T "$PART" "$OUT"
(cd "$(dirname "$OUT")"; sha256sum "$(basename "$OUT")" > "$(basename "$OUT").sha256")
echo "ENCRYPTED EXPORT: $OUT"
echo "CHECKSUM: $OUT.sha256"
echo 'Transfer both files to approved separate storage and verify the checksum there.'
