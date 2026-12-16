# Settings shared by deploy.sh and remove.sh. Override any of them in the
# environment, e.g. `DOMAIN=options.example.com scripts/server/deploy.sh host`.

# Name of the install: system user, systemd units (<name>-relay,
# <name>-vault-bot), /opt/<name>, /var/www/<name>, /etc/caddy/<name>.caddy.
NAME="${NAME:-kairos}"
# Public hostname. Its DNS A/AAAA records must point at the server.
DOMAIN="${DOMAIN:-kairos.hynnaconsulting.fi}"
# Relay port on the server's loopback; Caddy proxies https://DOMAIN/api/* to it.
PORT="${PORT:-8790}"
# Deployment file: deployments/<NETWORK>.json.
NETWORK="${NETWORK:-testnet}"
# The server's main Caddyfile, which gets one `import` line for this install.
CADDYFILE="${CADDYFILE:-/etc/caddy/Caddyfile}"
