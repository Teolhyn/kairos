#!/usr/bin/env bash
# Runs on the server as root, uploaded by deploy.sh / remove.sh.
#
#   remote.sh install          install or update from $STAGE/src
#   remote.sh remove [--purge] stop and remove; --purge also deletes the app,
#                              its keys (.env) and indexed data
#
# Expects NAME, DOMAIN, PORT, NETWORK, CADDYFILE and STAGE in the environment.
#
# Two Caddy setups are handled:
#   - Caddy on the host: writes <caddy dir>/<name>.caddy and adds one
#     `import` line to the Caddyfile (backed up; restored if invalid).
#   - Caddy in Docker whose Caddyfile imports $SITES_DIR/*/site.caddy (a
#     host folder mounted at the same path): writes $SITES_DIR/<name>/ with
#     site.caddy and the web build in www/, has the relay listen where the
#     container can reach it, and reloads Caddy inside the container.
# It touches nothing else.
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

# A running Caddy container that imports per-site files from a folder shared
# with the host. Sets DOCKER_CADDY, SITES_DIR, CADDY_CONF, GATEWAY, SUBNET
# and points WEB, SNIPPET, BIND and UPSTREAM at it. CADDY_CONTAINER picks
# the container when the name does not contain "caddy".
detect_docker_caddy() {
  DOCKER_CADDY=""
  command -v docker >/dev/null || return 0
  local c=${CADDY_CONTAINER:-}
  [ -n "$c" ] || c=$(docker ps --format '{{.Names}}' | grep -i caddy | head -1 || true)
  [ -n "$c" ] || return 0
  local sites
  sites=$(docker exec "$c" printenv SITES_DIR 2>/dev/null || true)
  [ -n "$sites" ] && [ -d "$sites" ] || return 0
  # The folder must be the same on both sides of the mount.
  docker inspect "$c" --format '{{range .Mounts}}{{.Source}}={{.Destination}}{{"\n"}}{{end}}' | grep -qxF "$sites=$sites" || return 0
  local net
  net=$(docker inspect "$c" --format '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{"\n"}}{{end}}' | head -1)
  DOCKER_CADDY=$c
  SITES_DIR=$sites
  CADDY_CONF=$(docker inspect "$c" --format '{{join .Config.Cmd " "}}' | sed -n 's/.*--config[ =]\([^ ]*\).*/\1/p')
  CADDY_CONF=${CADDY_CONF:-/etc/caddy/Caddyfile}
  GATEWAY=$(docker network inspect "$net" --format '{{(index .IPAM.Config 0).Gateway}}')
  SUBNET=$(docker network inspect "$net" --format '{{(index .IPAM.Config 0).Subnet}}')
  WEB="$SITES_DIR/$NAME/www"
  SNIPPET="$SITES_DIR/$NAME/site.caddy"
  UPSTREAM=$GATEWAY
  # The container reaches the host on the network gateway; the relay's API is
  # public through /api anyway.
  [ "${BIND:-127.0.0.1}" = 127.0.0.1 ] && BIND=0.0.0.0
  return 0
}

# Validates and reloads the Caddy in $DOCKER_CADDY; removes $SNIPPET on failure.
docker_caddy_apply() {
  if ! docker exec "$DOCKER_CADDY" caddy validate --config "$CADDY_CONF" --adapter caddyfile >/tmp/"$NAME"-caddy-validate.log 2>&1; then
    rm -f "$SNIPPET"
    cat /tmp/"$NAME"-caddy-validate.log >&2
    die "Caddy rejected the config; removed $SNIPPET"
  fi
  docker exec "$DOCKER_CADDY" caddy reload --config "$CADDY_CONF" --adapter caddyfile
}

ufw_active() { command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q '^Status: active'; }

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

  detect_docker_caddy
  if [ -n "$DOCKER_CADDY" ]; then
    say "Caddy runs in Docker ($DOCKER_CADDY): site in $SITES_DIR/$NAME, relay on $BIND:$PORT via $GATEWAY"
    # Left over from installs before this mode existed.
    rm -rf "/var/www/$NAME" "$APP/$NAME.caddy"
  fi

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
  [ -n "$DOCKER_CADDY" ] || find_caddy
  mkdir -p "$(dirname "$SNIPPET")"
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
  if [ -n "$DOCKER_CADDY" ]; then
    chmod -R a+rX "$SITES_DIR/$NAME"
    if ufw_active; then
      ufw allow from "$SUBNET" to any port "$PORT" proto tcp comment "$NAME relay for $DOCKER_CADDY" >/dev/null
    fi
    docker_caddy_apply
    say "done: https://$DOMAIN"
  elif have_caddy; then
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

  detect_docker_caddy
  if [ -n "$DOCKER_CADDY" ]; then
    say "Caddy ($DOCKER_CADDY)"
    rm -rf "${SITES_DIR:?}/$NAME"
    docker exec "$DOCKER_CADDY" caddy reload --config "$CADDY_CONF" --adapter caddyfile || true
    if ufw_active; then
      ufw delete allow from "$SUBNET" to any port "$PORT" proto tcp >/dev/null 2>&1 || true
    fi
  fi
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
