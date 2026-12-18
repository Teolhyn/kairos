# Settings shared by deploy.sh and remove.sh. Override any of them in the
# environment, e.g. `DOMAIN=options.example.com scripts/server/deploy.sh host`.
# DOMAIN can also live in .env.

# Name of the install: system user, systemd units (<name>-relay,
# <name>-vault-bot), /opt/<name>, /var/www/<name>, /etc/caddy/<name>.caddy.
NAME="${NAME:-kairos}"
# Public hostname, from the environment or from DOMAIN=… in the repo's .env
# (which stays out of git). Its DNS A/AAAA records must point at the server.
if [ -z "${DOMAIN:-}" ]; then
  env_file="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/.env"
  [ -f "$env_file" ] && DOMAIN="$(sed -n 's/^DOMAIN=//p' "$env_file" | tail -n 1 | tr -d "\"'")"
fi
[ -n "${DOMAIN:-}" ] || { echo "no DOMAIN: add DOMAIN=options.example.com to .env" >&2; exit 1; }
# Relay port on the server's loopback; Caddy proxies https://DOMAIN/api/* to it.
PORT="${PORT:-8790}"
# Address the relay listens on. 127.0.0.1 suits a Caddy on the host; a Caddy
# in Docker needs one it can reach, e.g. 0.0.0.0 (the relay is public via
# /api anyway).
BIND="${BIND:-127.0.0.1}"
# Where the web build is served from (must be visible to Caddy).
WEB_DIR="${WEB_DIR:-/var/www/$NAME}"
# Deployment file: deployments/<NETWORK>.json.
NETWORK="${NETWORK:-testnet}"
# The server's main Caddyfile, which gets one `import` line for this install.
CADDYFILE="${CADDYFILE:-/etc/caddy/Caddyfile}"

# One SSH connection for the whole run, so a password is asked once (an SSH
# key, `ssh-copy-id user@server`, avoids it entirely).
SSH_OPTS=(-o ControlMaster=auto -o "ControlPath=$HOME/.ssh/kairos-%C" -o ControlPersist=120)
# Opens the shared connection (asks for the password, if any) and closes it on exit.
ssh_open() {
  ssh "${SSH_OPTS[@]}" -fN "$1"
  trap "ssh ${SSH_OPTS[*]} -O exit '$1' 2>/dev/null || true" EXIT
}
