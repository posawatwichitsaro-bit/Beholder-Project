#!/bin/sh
# Scheduled backups for the live table (0.18), run by the `backup` service in compose.yaml.
# Every BEHOLDER_BACKUP_HOURS (default 6): pg_dump of the database plus a tar of uploaded maps into
# /backups/<date>/, keeping the newest BEHOLDER_BACKUP_KEEP copies (default 28, about a week).
# Restore: see docs/self-host.md.
set -eu
hours="${BEHOLDER_BACKUP_HOURS:-6}"
keep="${BEHOLDER_BACKUP_KEEP:-28}"
until pg_isready -h db -U beholder -d beholder >/dev/null 2>&1; do sleep 3; done
while true; do
  folder="/backups/$(date +%Y-%m-%d_%H%M)"
  mkdir -p "$folder"
  if pg_dump -h db -U beholder -d beholder --clean --if-exists > "$folder/beholder.sql.partial" &&
     tar -C /data -cf "$folder/maps.tar" maps; then
    mv "$folder/beholder.sql.partial" "$folder/beholder.sql"
    echo "backup saved: $folder"
  else
    echo "backup failed: $folder" >&2
    rm -rf "$folder"
  fi
  # Keep the newest $keep folders (names sort by date).
  ls -1d /backups/????-??-??_???? 2>/dev/null | sort | head -n -"$keep" | while read -r old; do rm -rf "$old"; done
  sleep "$((hours * 3600))"
done
