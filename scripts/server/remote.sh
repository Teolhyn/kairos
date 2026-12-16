#!/usr/bin/env bash
# Runs on the server as root, uploaded by deploy.sh / remove.sh.
#
#   remote.sh install          install or update from $STAGE/src
#   remote.sh remove [--purge] stop and remove; --purge also deletes the app,
#                              its keys (.env) and indexed data
#
# Expects NAME, DOMAIN, PORT, NETWORK, CADDYFILE and STAGE in the environment.
# It touches only its own files and one `import` line in the Caddyfile.
set -euo pipefail

: "${NAME:?}" "${DOMAIN:?}" "${PORT:?}" "${NETWORK:?}" "${CADDYFILE:?}" "${STAGE:?}"
APP="/opt/$NAME"
WEB="${WEB_DIR:-/var/www/$NAME}"
DATA_HOME="/var/lib/$NAME"
UNIT_DIR=/etc/systemd/system

say() { printf '\033[1m==> %s\033[0m\n' "$*"; }
die() { printf '\033[31merror: %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die "run as root"

# Finds the Caddyfile: $CADDYFILE if it exists, else the --config of a
# running caddy process. Sets CADDYFILE, SNIPPET (next to it) and IMPORT;
# without one, SNIPPET goes in $APP and nothing is imported.
find_caddy() {
  if [ ! -f "$CADDYFILE" ]; then
    local running
    running=$(pgrep -a caddy 2>/dev/null | sed -n 's/.*--config[ =]\([^ ]*\).*/\1/p' | head -1)
    [ -n "$running" ] && [ -f "$running" ] && CADDYFILE=$running
  fi
  if [ -f "$CADDYFILE" ]; then
    SNIPPET="$(dirname "$CADDYFILE")/$NAME.caddy"
  else
    SNIPPET="$APP/$NAME.caddy"
  fi
  IMPORT="import $SNIPPET"
}

have_caddy() { command -v caddy >/dev/null && [ -f "$CADDYFILE" ]; }

# Validates the Caddyfile and reloads Caddy; restores $1 (a backup) on failure.
caddy_apply() {
  local backup=$1
  if ! caddy validate --config "$CADDYFILE" --adapter caddyfile >/tmp/"$NAME"-caddy-validate.log 2>&1; then
    cp "$backup" "$CADDYFILE"
    cat /tmp/"$NAME"-caddy-validate.log >&2
    die "the Caddyfile did not validate; restored $backup"
  fi
  systemctl reload caddy
}

install() {
  local src="$STAGE/src"
  [ -f "$src/package.json" ] || die "no upload in $src"

  say "checking tools"
  command -v rsync >/dev/null || die "rsync missing: apt install rsync"
  # The services run as their own user, so Node must be installed system-wide
  # (an nvm install lives in one user's home and is not on PATH here).
  local major=0
  command -v node >/dev/null && major=$(node -p 'process.versions.node.split(".")[0]')
  if [ "$major" -lt 22 ]; then
    command -v apt-get >/dev/null || die "need Node 22+ installed system-wide (not via nvm)"
    say "installing Node 22 system-wide from NodeSource (found: ${major/#0/none})"
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
    apt-get install -y nodejs >/dev/null
    hash -r
  fi
  if ! command -v pnpm >/dev/null; then
    local want
    want=$(node -p "require('$src/package.json').packageManager.split('@')[1]")
    say "installing pnpm $want"
    npm install -g "pnpm@$want" >/dev/null
  fi
  local pnpm
  pnpm=$(command -v pnpm)

  say "user and files"
  id -u "$NAME" >/dev/null 2>&1 ||
    useradd --system --home-dir "$DATA_HOME" --create-home --shell /usr/sbin/nologin "$NAME"
  mkdir -p "$APP"
  # Keep what the server made itself: dependencies, the build, indexed fills
  # and the vault bot's key and config.
  rsync -a --delete \
    --filter='P node_modules/' --filter='P apps/web/dist/' --filter='P apps/relay/data/' \
    --filter='P vault-bot.config.json' --filter='P .kairos-vault-bot-key' \
    "$src/" "$APP/"
  chown -R "$NAME:$NAME" "$APP"
  chmod 600 "$APP/.env"

  say "installing dependencies and building the web app"
  runuser -u "$NAME" -- env HOME="$DATA_HOME" CI=true bash -c "
    set -e
    cd '$APP'
    '$pnpm' install --frozen-lockfile
    VITE_NETWORK='$NETWORK' VITE_RELAY_URL='https://$DOMAIN/api' '$pnpm' --filter @kairos/web build
  "
  mkdir -p "$WEB"
  rsync -a --delete "$APP/apps/web/dist/" "$WEB/"
  chmod -R a+rX "$WEB"

  say "systemd units"
  cat >"$UNIT_DIR/$NAME-relay.service" <<EOF
[Unit]
Description=Kairos relay ($NAME, $NETWORK)
After=network-online.target
Wants=network-online.target

[Service]
User=$NAME
WorkingDirectory=$APP
Environment=HOME=$DATA_HOME NETWORK=$NETWORK PORT=$PORT BIND=${BIND:-127.0.0.1}
ExecStart=$pnpm --filter @kairos/relay start
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF
  cat >"$UNIT_DIR/$NAME-vault-bot.service" <<EOF
[Unit]
Description=Kairos vault bot ($NAME, $NETWORK)
After=$NAME-relay.service
Wants=$NAME-relay.service

[Service]
User=$NAME
WorkingDirectory=$APP
Environment=HOME=$DATA_HOME NETWORK=$NETWORK
ExecStart=$pnpm vault-bot
Restart=always
RestartSec=15

[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable "$NAME-relay" "$NAME-vault-bot" >/dev/null 2>&1
  systemctl restart "$NAME-relay"
  say "waiting for the relay"
  local ok=""
  for _ in $(seq 1 60); do
    if curl -fsS "http://127.0.0.1:$PORT/health" >/dev/null 2>&1; then ok=1; break; fi
    sleep 2
  done
  [ -n "$ok" ] || { journalctl -u "$NAME-relay" -n 40 --no-pager; die "the relay did not come up"; }
  systemctl restart "$NAME-vault-bot"

  say "Caddy"
  find_caddy
  cat >"$SNIPPET" <<EOF
# Kairos ($NAME): written by scripts/server/remote.sh, removed by remove.sh.
$DOMAIN {
	encode zstd gzip
	handle_path /api/* {
		reverse_proxy ${UPSTREAM:-127.0.0.1}:$PORT
	}
	handle {
		root * $WEB
		try_files {path} /index.html
		file_server
	}
}
EOF
  if have_caddy; then
    local backup
    backup="$CADDYFILE.bak-$NAME-$(date +%Y%m%d%H%M%S)"
    cp "$CADDYFILE" "$backup"
    grep -qxF "$IMPORT" "$CADDYFILE" || printf '\n%s\n' "$IMPORT" >>"$CADDYFILE"
    caddy_apply "$backup"
    say "done: https://$DOMAIN (Caddyfile backup: $backup)"
  else
    say "no Caddyfile found (looked at $CADDYFILE and running caddy processes)"
    echo "    The site block is in $SNIPPET. Add it to your Caddy config, or rerun with"
    echo "    CADDYFILE=/path/to/Caddyfile. The relay (127.0.0.1:$PORT) and the build in $WEB are running."
    pgrep -a caddy || echo "    (no caddy process found; is Caddy running in Docker?)"
  fi
  systemctl --no-pager --lines=0 status "$NAME-relay" "$NAME-vault-bot" || true
}

remove() {
  local purge=${1:-}
  say "stopping services"
  systemctl disable --now "$NAME-vault-bot" "$NAME-relay" >/dev/null 2>&1 || true
  rm -f "$UNIT_DIR/$NAME-relay.service" "$UNIT_DIR/$NAME-vault-bot.service"
  systemctl daemon-reload

  find_caddy
  if [ -f "$SNIPPET" ] || { [ -f "$CADDYFILE" ] && grep -qxF "$IMPORT" "$CADDYFILE"; }; then
    say "Caddy"
    if have_caddy; then
      local backup
      backup="$CADDYFILE.bak-$NAME-$(date +%Y%m%d%H%M%S)"
      cp "$CADDYFILE" "$backup"
      grep -vxF "$IMPORT" "$backup" >"$CADDYFILE" || true
      rm -f "$SNIPPET"
      caddy_apply "$backup"
    else
      rm -f "$SNIPPET"
    fi
  fi

  rm -rf "$WEB"
  if [ "$purge" = "--purge" ]; then
    say "purging $APP, $DATA_HOME and the $NAME user"
    rm -rf "$APP" "$DATA_HOME"
    id -u "$NAME" >/dev/null 2>&1 && userdel "$NAME"
  else
    say "kept $APP (keys, indexed data): remove.sh --purge deletes it"
  fi
  say "removed $NAME"
}

case "${1:-}" in
  install) install ;;
  remove) remove "${2:-}" ;;
  *) die "usage: remote.sh install | remove [--purge]" ;;
esac
