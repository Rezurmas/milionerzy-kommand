#!/bin/sh
# Kopia zapasowa bazy z działającego kontenera. Do crona na serwerze, np.:
#   15 3 * * * cd /opt/droga-do-miliona && ./scripts/backup.sh >> backup.log 2>&1
set -e
cd "$(dirname "$0")/.."
docker compose exec -T app node --disable-warning=ExperimentalWarning scripts/backup.js
