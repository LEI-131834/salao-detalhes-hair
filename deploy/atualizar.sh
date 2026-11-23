#!/usr/bin/env bash
# Atualiza a app no VPS com um pacote novo, sem perder dados nem o .env.
# Faz antes uma cópia da base de dados; se a app nova não arrancar, volta à versão anterior.
#
# Uso (no VPS):  sudo bash /opt/salao/deploy/atualizar.sh ~/salao-app.tar.gz
set -euo pipefail

PACOTE="${1:-}"
APP_DIR=/opt/salao
BACKUP_DIR=/var/backups/salao

ok()   { echo -e "\e[32m✔\e[0m $*"; }
erro() { echo -e "\e[31m✘ $*\e[0m" >&2; exit 1; }

[[ $EUID -eq 0 ]] || erro "Corra com sudo."
[[ -f "$PACOTE" ]] || erro "Indique o pacote: sudo bash $APP_DIR/deploy/atualizar.sh ~/salao-app.tar.gz"
[[ -f "$APP_DIR/.env" ]] || erro "A app ainda não está instalada. Use primeiro deploy/instalar.sh."

# 1. Cópia da base de dados e da versão atual
sudo -u salao -H bash -c "cd '$APP_DIR' && node scripts/backup.js '$BACKUP_DIR'" >/dev/null
ANTERIOR=$(mktemp -d)
tar -C "$APP_DIR" --exclude=./node_modules -cf "$ANTERIOR/app.tar" .
ok "Cópia feita (base de dados em $BACKUP_DIR)"

# 2. Nova versão (o .env do servidor fica)
NOVO=$(mktemp -d)
tar -xzf "$PACOTE" -C "$NOVO"
[[ -f "$NOVO/server.js" ]] || erro "O pacote não parece ser da app."
rm -f "$NOVO/.env"
tar -C "$NOVO" -cf - . | tar -C "$APP_DIR" -xf -
chown -R salao:salao "$APP_DIR"
sudo -u salao -H bash -c "cd '$APP_DIR' && npm ci --omit=dev --no-audit --no-fund --loglevel=error"
install -m 644 "$APP_DIR/deploy/salao.service" /etc/systemd/system/salao.service
systemctl daemon-reload
systemctl restart salao

# 3. Confirma que arrancou; se não, repõe a versão anterior
for i in $(seq 1 20); do curl -fs http://127.0.0.1:3000/api/config >/dev/null 2>&1 && break; sleep 1; done
if curl -fs http://127.0.0.1:3000/api/config >/dev/null 2>&1; then
  ok "Atualizado e a correr"
else
  echo "A versão nova não arrancou; a repor a anterior…"
  journalctl -u salao -n 30 --no-pager
  tar -C "$APP_DIR" -xf "$ANTERIOR/app.tar"
  chown -R salao:salao "$APP_DIR"
  sudo -u salao -H bash -c "cd '$APP_DIR' && npm ci --omit=dev --no-audit --no-fund --loglevel=error"
  systemctl restart salao
  erro "Atualização desfeita: a app voltou à versão anterior."
fi
rm -rf "$NOVO" "$ANTERIOR"
