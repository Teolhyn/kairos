#!/usr/bin/env bash
# Removes what deploy.sh installed on a server.
#
#   scripts/server/remove.sh user@server           stop and unpublish; keep /opt/<name>
#   scripts/server/remove.sh user@server --purge   also delete /opt/<name> (its .env
#                                                  keys and indexed data), the
#                                                  <name> user and the upload
#
# Stops and deletes the systemd units, deletes /etc/caddy/<name>.caddy and its
# `import` line (the Caddyfile is backed up and Caddy reloaded) and the web
# build in /var/www/<name>. Other sites are left alone. Uses config.sh.
set -euo pipefail

HOST="${1:-}"
PURGE="${2:-}"
[ -n "$HOST" ] && { [ -z "$PURGE" ] || [ "$PURGE" = "--purge" ]; } || { echo "usage: $0 user@server [--purge]" >&2; exit 1; }
HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=config.sh
source "$HERE/config.sh"
STAGE=".kairos-stage/$NAME"

echo "==> removing $NAME (https://$DOMAIN) from $HOST${PURGE:+, purging its files}"
ssh_open "$HOST"
ssh "${SSH_OPTS[@]}" "$HOST" "mkdir -p ~/$STAGE"
rsync -az -e "ssh ${SSH_OPTS[*]}" "$HERE/remote.sh" "$HOST:$STAGE/remote.sh"
# shellcheck disable=SC2029 # expand the settings locally on purpose
ssh "${SSH_OPTS[@]}" -t "$HOST" "S=; [ \"\$(id -u)\" = 0 ] || S=sudo; \$S env NAME='$NAME' DOMAIN='$DOMAIN' PORT='$PORT' BIND='$BIND' WEB_DIR='$WEB_DIR' NETWORK='$NETWORK' CADDYFILE='$CADDYFILE' STAGE=\"\$HOME/$STAGE\" bash \"\$HOME/$STAGE/remote.sh\" remove $PURGE"
if [ "$PURGE" = "--purge" ]; then
  ssh "${SSH_OPTS[@]}" "$HOST" "rm -rf ~/$STAGE"
fi
