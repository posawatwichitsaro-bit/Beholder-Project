#!/bin/sh
# Scheduled backups for the live table, run by the `backup` service in compose.yaml.
# Every BEHOLDER_BACKUP_HOURS (default 6):
#   - the database (pg_dump) into /backups/<date>/beholder.sql, keeping the newest BEHOLDER_BACKUP_KEEP (default 28);
#   - uploaded files (maps, pictures, songs) into ONE shared folder /backups/files, copying only new ones (0.20).
#     A file never changes under its name, so a copy made once stays good. Files deleted from the table move to
#     /backups/files-deleted and are kept BEHOLDER_BACKUP_DELETED_DAYS (default 7) days in case they are wanted back.
# Restore: see docs/self-host.md.
set -eu
hours="${BEHOLDER_BACKUP_HOURS:-6}"
keep="${BEHOLDER_BACKUP_KEEP:-28}"
grace="${BEHOLDER_BACKUP_DELETED_DAYS:-7}"
files=/backups/files
deleted=/backups/files-deleted
mkdir -p "$files" "$deleted"
until pg_isready -h db -U beholder -d beholder >/dev/null 2>&1; do sleep 3; done
while true; do
  folder="/backups/$(date +%Y-%m-%d_%H%M)"
  mkdir -p "$folder"
  if pg_dump -h db -U beholder -d beholder --clean --if-exists > "$folder/beholder.sql.partial"; then
    mv "$folder/beholder.sql.partial" "$folder/beholder.sql"
    added=0
    for path in /data/maps/*; do
      [ -f "$path" ] || continue
      name="$(basename "$path")"
      if [ ! -f "$files/$name" ]; then
        if [ -f "$deleted/$name" ]; then mv "$deleted/$name" "$files/$name"; else cp "$path" "$files/$name.partial" && mv "$files/$name.partial" "$files/$name"; fi
        added=$((added + 1))
      fi
    done
    gone=0
    for path in "$files"/*; do
      [ -f "$path" ] || continue
      name="$(basename "$path")"
      if [ ! -f "/data/maps/$name" ]; then mv "$path" "$deleted/$name" && touch "$deleted/$name"; gone=$((gone + 1)); fi
    done
    find "$deleted" -type f -mtime +"$grace" -delete
    echo "backup saved: $folder · new files $added · moved to deleted $gone"
  else
    echo "backup failed: $folder" >&2
    rm -rf "$folder"
  fi
  # Keep the newest $keep database folders (names sort by date). Older ones may still hold a maps.tar from before 0.20.
  ls -1d /backups/????-??-??_???? 2>/dev/null | sort | head -n -"$keep" | while read -r old; do rm -rf "$old"; done
  sleep "$((hours * 3600))"
done
