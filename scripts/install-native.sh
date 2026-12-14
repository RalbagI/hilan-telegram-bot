#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
app="$(pwd -P)"
data="${HILAN_BOT_DATA:-$HOME/.local/share/hilan-telegram-bot}"
key="${HILAN_BOT_KEY:-$HOME/.config/hilan-telegram-bot/state.key}"
provider_key="${HILAN_CREDENTIAL_KEY:-$(dirname -- "$key")/provider.key}"
node_bin="$(command -v node)"
for bin in cargo git npm flock systemctl; do command -v "$bin" >/dev/null || { echo "Missing prerequisite: $bin" >&2; exit 1; }; done
"$node_bin" -e 'if(+process.versions.node.split(".")[0]<24)process.exit(1)'
[[ "$app:$data:$key:$provider_key:$node_bin" != *%* && "$app:$data:$key:$provider_key:$node_bin" != *\"* && "$app:$data:$key:$provider_key:$node_bin" != *\\* && "$app:$data:$key:$provider_key:$node_bin" != *'$'* && "$app:$data:$key:$provider_key:$node_bin" != *$'\r'* && "$app:$data:$key:$provider_key:$node_bin" != *$'\n'* ]] || { echo 'Unsupported install path' >&2; exit 1; }
[[ "$data" = /* && "$key" = /* && "$provider_key" = /* ]] || { echo "State and key paths must be absolute" >&2; exit 1; }
mkdir -p "$data" "$HOME/.config/systemd/user"
npm ci --omit=dev --ignore-scripts
"$node_bin" scripts/install-hilan.mjs "$data"
unit="$HOME/.config/systemd/user/hilan-telegram-bot.service"
( set -o noclobber; cat > "$unit" <<UNIT
[Unit]
Description=Private Hilan Telegram bot
After=network-online.target

[Service]
WorkingDirectory="$app"
Environment="HILAN_BOT_DATA=$data"
Environment="HILAN_BOT_KEY=$key"
Environment="HILAN_CREDENTIAL_KEY=$provider_key"
ExecStart="$node_bin" "$app/src/cli.mjs" run
Restart=on-failure
RestartSec=10s
UMask=0077
NoNewPrivileges=yes

[Install]
WantedBy=default.target
UNIT
)
systemctl --user daemon-reload
printf '%s\n' 'Installed but not started. Run setup locally before enabling the user service.'
