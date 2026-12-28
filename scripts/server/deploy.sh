#!/usr/bin/env bash
# Deploys this checkout to a server that already runs Caddy.
#
#   scripts/server/deploy.sh user@server
#
# Uploads the code (and .env with its keys) to ~/.kairos-stage/<name> over
# SSH, then, as root on the server:
#   - copies it to /opt/<name>, installs dependencies and builds the web app
#     against https://<domain>/api;
#   - serves the build from /var/www/<name>;
#   - runs the relay (127.0.0.1:<port>) and the vault bot as systemd units;
#   - writes /etc/caddy/<name>.caddy and adds one `import` line to the
#     Caddyfile (backed up; restored if Caddy rejects the result).
# If Caddy runs in Docker and imports $SITES_DIR/*/site.caddy, the site goes
# in $SITES_DIR/<name>/ instead (site.caddy and www/) and Caddy is reloaded in
# its container. Other sites are left alone. Run it again to update.
#
# The public hostname comes from DOMAIN=… in .env, which is uploaded with the
# keys. Other settings (name, port, network) are in config.sh; override any of
# them in the environment. Needs Node 22+ on the server, and rsync on both ends.
set -euo pipefail

HOST="${1:-}"
[ -n "$HOST" ] || { echo "usage: $0 user@server" >&2; exit 1; }
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
# shellcheck source=config.sh
source "$HERE/config.sh"
STAGE=".kairos-stage/$NAME"

[ -f "$ROOT/.env" ] || { echo "no .env in $ROOT: run pnpm setup:testnet first" >&2; exit 1; }
[ -f "$ROOT/deployments/$NETWORK.json" ] || { echo "no deployments/$NETWORK.json" >&2; exit 1; }
if [ -n "$(git -C "$ROOT" status --porcelain --untracked-files=no 2>/dev/null)" ]; then
  echo "note: deploying uncommitted changes in $ROOT"
fi

echo "==> uploading $ROOT to $HOST:~/$STAGE (https://$DOMAIN, $NETWORK)"
ssh_open "$HOST"
ssh "${SSH_OPTS[@]}" "$HOST" "mkdir -p ~/$STAGE && chmod 700 ~/.kairos-stage"
rsync -az -e "ssh ${SSH_OPTS[*]}" --delete \
  --exclude='.git' --exclude='node_modules/' --exclude='target/' --exclude='dist/' \
  --exclude='.claude/' --exclude='.stellar-keys/' --exclude='apps/relay/data/' \
  --exclude='test_snapshots/' --exclude='*.log' --exclude='.DS_Store' \
  --exclude='.env.*' --exclude='maker.config.json' --exclude='.kairos-maker-key*' \
  "$ROOT/" "$HOST:$STAGE/src/"
rsync -az -e "ssh ${SSH_OPTS[*]}" "$HERE/remote.sh" "$HOST:$STAGE/remote.sh"

echo "==> installing on $HOST (sudo may ask for your password)"
# shellcheck disable=SC2029 # expand the settings locally on purpose
ssh "${SSH_OPTS[@]}" -t "$HOST" "S=; [ \"\$(id -u)\" = 0 ] || S=sudo; \$S env NAME='$NAME' DOMAIN='$DOMAIN' PORT='$PORT' BIND='$BIND' WEB_DIR='$WEB_DIR' NETWORK='$NETWORK' CADDYFILE='$CADDYFILE' STAGE=\"\$HOME/$STAGE\" bash \"\$HOME/$STAGE/remote.sh\" install"
