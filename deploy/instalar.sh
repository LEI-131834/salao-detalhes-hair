#!/usr/bin/env bash
# Instala a app num VPS Ubuntu 22.04/24.04 (ex.: OVHcloud VPS-1), de uma vez:
#   Node.js 22, utilizador próprio, .env de produção, serviço systemd, Nginx, HTTPS (Let's Encrypt),
#   firewall e cópias de segurança diárias da base de dados.
#
# Uso (no VPS, dentro da pasta onde extraiu o pacote):
#   sudo bash deploy/instalar.sh salao-exemplo.pt o-seu-email@exemplo.pt
#
# Pode correr outra vez sem perder nada: o .env e a base de dados existentes são mantidos.
set -euo pipefail

DOMINIO="${1:-}"
EMAIL="${2:-}"
APP_DIR=/opt/salao
DATA_DIR=/var/lib/salao
BACKUP_DIR=/var/backups/salao
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

ok()   { echo -e "\e[32m✔\e[0m $*"; }
info() { echo -e "\e[36m→\e[0m $*"; }
erro() { echo -e "\e[31m✘ $*\e[0m" >&2; exit 1; }

[[ $EUID -eq 0 ]] || erro "Corra com sudo:  sudo bash deploy/instalar.sh <domínio> <email>"
[[ -n "$DOMINIO" && -n "$EMAIL" ]] || erro "Falta o domínio ou o email. Ex.: sudo bash deploy/instalar.sh salao-exemplo.pt eu@exemplo.pt"
[[ "$DOMINIO" =~ ^[a-z0-9.-]+\.[a-z]{2,}$ ]] || erro "Domínio inválido: $DOMINIO (só letras minúsculas, sem https:// nem /)"
[[ "$EMAIL" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]] || erro "Email inválido: $EMAIL"
[[ -f "$SRC_DIR/server.js" && -f "$SRC_DIR/package.json" ]] || erro "Não encontrei a app em $SRC_DIR. Extraia o pacote e corra o script a partir dessa pasta."

# ---------- 1. Sistema ----------
info "A atualizar o sistema e a instalar Nginx, certbot e firewall…"
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get upgrade -y -qq
apt-get install -y -qq curl ca-certificates gnupg nginx certbot python3-certbot-nginx ufw dnsutils
ok "Sistema atualizado"

# Node 22.13 ou mais recente: a base de dados usa o SQLite que vem com o Node (node:sqlite)
if ! command -v node >/dev/null || ! node -e "const [a,b]=process.versions.node.split('.').map(Number); process.exit(a>22||(a===22&&b>=13)?0:1)"; then
  info "A instalar o Node.js 22…"
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
  apt-get install -y -qq nodejs
fi
ok "Node.js $(node -v)"

# ---------- 2. Utilizador e pastas ----------
id salao >/dev/null 2>&1 || useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin salao
mkdir -p "$APP_DIR" "$DATA_DIR" "$BACKUP_DIR"

# ---------- 3. App ----------
info "A copiar a app para $APP_DIR…"
if [[ "$SRC_DIR" != "$APP_DIR" ]]; then
  # Copia tudo menos o .env (o do servidor fica) e node_modules
  tar -C "$SRC_DIR" --exclude=./node_modules --exclude=./.env -cf - . | tar -C "$APP_DIR" -xf -
fi
chown -R salao:salao "$APP_DIR" "$DATA_DIR" "$BACKUP_DIR"
chmod 750 "$DATA_DIR" "$BACKUP_DIR"
info "A instalar as dependências (pode demorar um minuto)…"
sudo -u salao -H bash -c "cd '$APP_DIR' && npm ci --omit=dev --no-audit --no-fund --loglevel=error"
ok "App instalada"

# ---------- 4. .env de produção ----------
ENV_FILE="$APP_DIR/.env"
if [[ -f "$ENV_FILE" ]]; then
  ok "O .env já existe: mantido (para mudar algo, edite $ENV_FILE)"
else
  echo
  echo "Escolha a palavra-passe da DONA para entrar na gestão (pelo menos 10 caracteres)."
  echo "As cabeleireiras recebem a sua depois, no painel (Definições → Cabeleireiras)."
  while true; do
    read -rsp "Palavra-passe da dona: " PW1; echo
    read -rsp "Repita a palavra-passe: " PW2; echo
    [[ "$PW1" == "$PW2" ]] || { echo "Não coincidem. Tente de novo."; continue; }
    [[ ${#PW1} -ge 10 ]] || { echo "Curta demais (mínimo 10 caracteres)."; continue; }
    break
  done
  HASH=$(cd "$APP_DIR" && PW="$PW1" node -e "require('bcryptjs').hash(process.env.PW, 12).then((h) => process.stdout.write(h))")
  unset PW1 PW2
  SECRET=$(node -e "process.stdout.write(require('crypto').randomBytes(48).toString('hex'))")
  read -r VPUB VPRIV < <(cd "$APP_DIR" && node -e "const k = require('web-push').generateVAPIDKeys(); console.log(k.publicKey, k.privateKey)")

  umask 077
  cat > "$ENV_FILE" <<EOF
# Gerado por deploy/instalar.sh em $(date -I). Depois de editar: sudo systemctl restart salao
NODE_ENV=production
PORT=3000
TZ=Europe/Lisbon
BASE_URL=https://$DOMINIO
# O Nginx corre no próprio VPS: confia nele para saber o IP real da cliente e que o pedido veio em HTTPS
TRUST_PROXY=loopback
DB_FILE=$DATA_DIR/salao.db

SESSION_SECRET=$SECRET
ADMIN_PASSWORD_HASH='$HASH'

# Notificações na app da gestão (não trocar: os telemóveis já registados deixariam de receber)
VAPID_PUBLIC_KEY=$VPUB
VAPID_PRIVATE_KEY=$VPRIV
VAPID_SUBJECT=mailto:$EMAIL

# ---- Dados do salão (preencha e reinicie) ----
SHOP_NAME=
SHOP_TAGLINE=
SHOP_ADDRESS=
SHOP_CONTACT=
SHOP_INSTAGRAM=
OWNER_NAME=

# ---- Emails às clientes (Resend: https://resend.com) ----
RESEND_API_KEY=
EMAIL_FROM=
REPLY_TO=$EMAIL

# ---- Avaliações no Google ----
GOOGLE_REVIEW_URL=

# ---- WhatsApp ao salão (opcional, CallMeBot) ----
SHOP_WHATSAPP=
CALLMEBOT_APIKEY=
EOF
  umask 022
  chown salao:salao "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  ok ".env criado (palavra-passe da dona, segredo de sessão e chaves das notificações)"
fi

# ---------- 5. Serviço ----------
install -m 644 "$APP_DIR/deploy/salao.service" /etc/systemd/system/salao.service
systemctl daemon-reload
systemctl enable salao >/dev/null 2>&1
systemctl restart salao
for i in $(seq 1 20); do
  curl -fs http://127.0.0.1:3000/api/config >/dev/null 2>&1 && break
  sleep 1
done
if curl -fs http://127.0.0.1:3000/api/config >/dev/null 2>&1; then
  ok "App a correr (serviço salao)"
else
  journalctl -u salao -n 30 --no-pager
  erro "A app não arrancou. Veja as mensagens acima (sudo journalctl -u salao -n 50)."
fi

# ---------- 6. Nginx ----------
IP_VPS=$(curl -fs4 https://api.ipify.org || hostname -I | awk '{print $1}')
DOMINIOS="$DOMINIO"
WWW_OK=0
if [[ "$(dig +short A "www.$DOMINIO" | tail -n1)" == "$IP_VPS" ]]; then DOMINIOS="$DOMINIO www.$DOMINIO"; WWW_OK=1; fi
sed "s/__DOMINIOS__/$DOMINIOS/" "$APP_DIR/deploy/nginx.conf" > /etc/nginx/sites-available/salao
ln -sf /etc/nginx/sites-available/salao /etc/nginx/sites-enabled/salao
rm -f /etc/nginx/sites-enabled/default
nginx -t -q
systemctl reload nginx
ok "Nginx configurado para $DOMINIOS"

# ---------- 7. Firewall ----------
ufw allow OpenSSH >/dev/null
ufw allow 'Nginx Full' >/dev/null
ufw --force enable >/dev/null
ok "Firewall ligada (só SSH, HTTP e HTTPS)"

# ---------- 8. HTTPS ----------
DNS_IP=$(dig +short A "$DOMINIO" | tail -n1)
if [[ "$DNS_IP" == "$IP_VPS" ]]; then
  CERT_ARGS=(-d "$DOMINIO"); [[ $WWW_OK -eq 1 ]] && CERT_ARGS+=(-d "www.$DOMINIO")
  if certbot --nginx "${CERT_ARGS[@]}" --non-interactive --agree-tos -m "$EMAIL" --redirect -q; then
    ok "HTTPS ativo (o certificado renova-se sozinho)"
  else
    echo "⚠  O certificado HTTPS falhou. Quando o domínio estiver certo, corra: sudo certbot --nginx -d $DOMINIO --redirect"
  fi
else
  echo "⚠  O domínio $DOMINIO ainda não aponta para este VPS ($IP_VPS; agora aponta para: ${DNS_IP:-nada})."
  echo "   Crie no seu fornecedor de domínio um registo A  $DOMINIO → $IP_VPS  e, quando propagar, corra:"
  echo "   sudo certbot --nginx -d $DOMINIO --redirect -m $EMAIL --agree-tos"
fi

# ---------- 9. Cópias de segurança diárias ----------
cat > /etc/cron.d/salao-backup <<EOF
# Cópia da base de dados todos os dias às 03:30; guarda os últimos 30 dias
30 3 * * * salao cd $APP_DIR && /usr/bin/node scripts/backup.js $BACKUP_DIR >/dev/null 2>&1 && find $BACKUP_DIR -name 'salao-*.db' -mtime +30 -delete
EOF
chmod 644 /etc/cron.d/salao-backup
ok "Cópias de segurança diárias em $BACKUP_DIR (30 dias)"

echo
echo "────────────────────────────────────────────────────────"
echo " Pronto!  Site:    https://$DOMINIO"
echo "          Gestão:  https://$DOMINIO/gestao   (Quem é? → a dona)"
echo
echo " A seguir: preencha os dados do salão e a chave dos emails em"
echo "   sudo nano $ENV_FILE      e depois   sudo systemctl restart salao"
echo "────────────────────────────────────────────────────────"
