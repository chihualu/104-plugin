#!/bin/sh
set -eu
umask 077
while true; do
  file="/backups/ehr-$(date -u +%Y%m%d-%H%M%S).dump"
  pg_dump -Fc -f "$file.partial"
  pg_restore -l "$file.partial" >/dev/null
  mv "$file.partial" "$file"
  echo "Backup completed: $file"
  find /backups -type f -name 'ehr-*.dump' -mtime +29 -delete
  if [ "${BACKUP_ONCE:-}" = 1 ]; then exit 0; fi
  sleep 86400
done
