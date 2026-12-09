#!/usr/bin/env bash
# Instala ou atualiza o EscalaBus num servidor Linux (Debian/Ubuntu ou Fedora/RHEL),
# com HTTPS pelo Tailscale: só na rede Tailscale (serve) ou aberto na internet (Funnel).
# Pode ser executado de novo para atualizar.
#
#   curl -fsSL https://raw.githubusercontent.com/Edsontj2/Conferencia-/main/escalabus/deploy/instalar.sh -o instalar.sh
#   sudo bash instalar.sh
#
# Opções (variáveis antes do comando):
#   ACESSO=cloudflare  domínio próprio pelo Cloudflare Tunnel (ex.: DOMINIO=escala.suaempresa.com.br)
#   ACESSO=funnel      internet pelo Tailscale Funnel (endereço *.ts.net)
#   ACESSO=tailscale   só na rede Tailscale
#   ACESSO=local       só na rede local, por http (sem app instalável)
#   TROCAR_TOKEN=1     pede de novo o token do Cloudflare Tunnel
set -euo pipefail

REPO="${REPO:-https://github.com/Edsontj2/Conferencia-.git}"
BRANCH="${BRANCH:-main}"
SRC=/opt/escalabus
APP="$SRC/escalabus"
DATA=/var/lib/escalabus
ENVFILE=/etc/escalabus.env
PORT_PEDIDA="${PORT:-}"
SVC_USER=escalabus

# Executa um comando como o usuário do serviço
as_app() { runuser -u "$SVC_USER" -- env HOME="$DATA" "$@"; }
msg() { printf '\n\033[1;34m==> %s\033[0m\n' "$*"; }
die() { printf '\n\033[1;31mERRO: %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Execute com sudo: sudo bash instalar.sh"
[ -d /run/systemd/system ] || die "Este script precisa de systemd."

msg "Instalando dependências do sistema"
if command -v apt-get >/dev/null; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq git curl ca-certificates python3 make g++ >/dev/null
elif command -v dnf >/dev/null; then
  dnf install -y -q git curl ca-certificates python3 make gcc-c++
else
  die "Gerenciador de pacotes não suportado (use Debian/Ubuntu ou Fedora/RHEL)."
fi

NODE_MAJOR=0
command -v node >/dev/null && NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 20 ]; then
  msg "Instalando Node.js 22"
  if command -v apt-get >/dev/null; then
    curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
    apt-get install -y -qq nodejs >/dev/null
  else
    curl -fsSL https://rpm.nodesource.com/setup_22.x | bash - >/dev/null
    dnf install -y -q nodejs
  fi
fi
echo "Node.js $(node -v)"

id "$SVC_USER" >/dev/null 2>&1 || useradd --system --home "$DATA" --shell /usr/sbin/nologin "$SVC_USER"
mkdir -p "$DATA"
chown -R "$SVC_USER:$SVC_USER" "$DATA"
chmod 750 "$DATA"

msg "Baixando o código ($BRANCH)"
if [ -d "$SRC/.git" ]; then
  as_app git -C "$SRC" fetch -q origin "$BRANCH"
  as_app git -C "$SRC" checkout -q -B "$BRANCH" "origin/$BRANCH"
else
  git clone -q --branch "$BRANCH" "$REPO" "$SRC"
fi
chown -R "$SVC_USER:$SVC_USER" "$SRC"

msg "Instalando pacotes e compilando (pode levar alguns minutos)"
cd "$APP"
as_app npm ci --no-audit --no-fund --loglevel=error
as_app npm run build --silent

# HTTPS via Tailscale, se disponível
TS_NAME=""
if command -v tailscale >/dev/null && tailscale status >/dev/null 2>&1; then
  TS_NAME="$(tailscale status --json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const n=(JSON.parse(s).Self||{}).DNSName||"";console.log(n.replace(/\.$/,""))})')"
fi

# Forma de acesso (fica guardada em $ENVFILE para as próximas atualizações)
[ -f "$ENVFILE" ] && SAVED_ACESSO="$(sed -n 's/^ESCALABUS_ACESSO=//p' "$ENVFILE")" && SAVED_DOMINIO="$(sed -n 's/^ESCALABUS_DOMINIO=//p' "$ENVFILE")"
case "${PUBLICO:-}" in s|S|sim|SIM) ACESSO="${ACESSO:-funnel}" ;; n|N|nao|NAO) ACESSO="${ACESSO:-tailscale}" ;; esac
ACESSO="${ACESSO:-${SAVED_ACESSO:-}}"
DOMINIO="${DOMINIO:-${SAVED_DOMINIO:-}}"
if [ -z "$ACESSO" ]; then
  msg "Como o EscalaBus vai ser acessado?"
  cat <<TXT
  1) Pela internet com o SEU domínio (Cloudflare Tunnel)  — ex.: https://escala.suaempresa.com.br
  2) Pela internet com endereço do Tailscale (Funnel)    — ex.: https://servidor.tailXXXX.ts.net
  3) Só em aparelhos com Tailscale
  4) Só na rede local (http, sem instalar como app)
TXT
  read -r -p "Escolha [1-4]: " OPC </dev/tty
  case "$OPC" in 1) ACESSO=cloudflare ;; 2) ACESSO=funnel ;; 3) ACESSO=tailscale ;; *) ACESSO=local ;; esac
fi
case "$ACESSO" in
  cloudflare|funnel|tailscale|local) ;;
  *) die "ACESSO inválido: $ACESSO (use cloudflare, funnel, tailscale ou local)" ;;
esac
if { [ "$ACESSO" = funnel ] || [ "$ACESSO" = tailscale ]; } && [ -z "$TS_NAME" ]; then
  die "Tailscale não está ativo neste servidor. Instale e entre na sua conta (tailscale up) ou escolha outra forma de acesso."
fi
if [ "$ACESSO" = cloudflare ] && [ -z "$DOMINIO" ]; then
  read -r -p "Endereço que vai usar (ex.: escala.suaempresa.com.br): " DOMINIO </dev/tty
  DOMINIO="$(printf '%s' "$DOMINIO" | sed -E 's#^https?://##; s#/.*$##' | tr 'A-Z' 'a-z')"
  [ -n "$DOMINIO" ] || die "Informe o endereço (domínio)."
fi
if [ "$ACESSO" = local ]; then BIND=0.0.0.0; SECURE=false; else BIND=127.0.0.1; SECURE=true; fi

# Porta do EscalaBus: a informada (PORT=...), a já usada antes ou a primeira livre a partir de 3080
# (a 3000 é comum em outros programas, como o Grafana).
porta_ocupada() { ss -ltnH "( sport = :$1 )" 2>/dev/null | grep -q .; }
PORT="$PORT_PEDIDA"
[ -z "$PORT" ] && [ -f "$ENVFILE" ] && PORT="$(sed -n 's/^PORT=//p' "$ENVFILE")"
systemctl stop escalabus >/dev/null 2>&1 || true
if [ -n "$PORT" ] && porta_ocupada "$PORT"; then
  [ -n "$PORT_PEDIDA" ] && die "A porta $PORT já está em uso por outro programa neste servidor. Escolha outra: sudo PORT=3080 bash instalar.sh"
  echo "A porta $PORT está ocupada por outro programa; escolhendo outra."
  PORT=""
fi
if [ -z "$PORT" ]; then
  for p in $(seq 3080 3099); do porta_ocupada "$p" || { PORT=$p; break; }; done
  [ -n "$PORT" ] || die "Nenhuma porta livre entre 3080 e 3099. Rode com PORT=numero sudo bash instalar.sh"
fi
echo "Porta do EscalaBus: $PORT"

if [ ! -f "$ENVFILE" ]; then
  msg "Banco de dados"
  cat <<TXT
Para usar os MESMOS dados do site na Vercel, cole a "connection string" do Supabase
(Supabase → Project Settings → Database → Connection string → URI, modo "Session pooler").
Assim os dois endereços mostram as mesmas escalas e a Vercel continua como reserva.
Deixe em branco para um banco novo, só neste servidor.
TXT
  read -r -s -p "DATABASE_URL (Enter = banco local): " DB_URL </dev/tty; echo
  read -r -s -p "Chave da OpenAI para o assistente (Enter = pular): " OAI_KEY </dev/tty; echo
  CRON_SECRET_GEN="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  cat > "$ENVFILE" <<CFG
HOST=$BIND
PORT=$PORT
DATA_DIR=$DATA
COOKIE_SECURE=$SECURE
# Supabase/Postgres (vazio = banco local em $DATA)
DATABASE_URL=$DB_URL
# Assistente de escalas (chat)
OPENAI_API_KEY=$OAI_KEY
# Leitura de escala em foto/PDF (opcional)
ANTHROPIC_API_KEY=
# Protege a rotina diária (gerado automaticamente)
CRON_SECRET=$CRON_SECRET_GEN
CFG
  unset DB_URL OAI_KEY
  chmod 640 "$ENVFILE"
  chown root:"$SVC_USER" "$ENVFILE"
fi
grep -q '^CRON_SECRET=.' "$ENVFILE" || echo "CRON_SECRET=$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')" >> "$ENVFILE"
setenv() { if grep -q "^$1=" "$ENVFILE"; then sed -i "s|^$1=.*|$1=$2|" "$ENVFILE"; else echo "$1=$2" >> "$ENVFILE"; fi; }
setenv HOST "$BIND"
setenv PORT "$PORT"
setenv COOKIE_SECURE "$SECURE"
setenv ESCALABUS_ACESSO "$ACESSO"
setenv ESCALABUS_DOMINIO "$DOMINIO"

msg "Aplicando migrações do banco"
( set -a; . "$ENVFILE"; set +a; cd "$APP"; as_app env DATA_DIR="$DATA" DATABASE_URL="${DATABASE_URL:-}" npm run --silent migrate )

HAS_ADMIN="$(set -a; . "$ENVFILE"; set +a; cd "$APP" && as_app env DATA_DIR="$DATA" DATABASE_URL="${DATABASE_URL:-}" SEED_REAL_DATA=false node_modules/.bin/tsx server/cli.ts has-admin | tail -1)"
if [ "$HAS_ADMIN" = "0" ]; then
  msg "Criando o administrador do EscalaBus"
  read -r -p "Usuário [admin]: " ADM_USER </dev/tty; ADM_USER="${ADM_USER:-admin}"
  while true; do
    read -r -s -p "Senha (mín. 8 caracteres): " ADM_PW </dev/tty; echo
    read -r -s -p "Repita a senha: " ADM_PW2 </dev/tty; echo
    [ "${#ADM_PW}" -ge 8 ] && [ "$ADM_PW" = "$ADM_PW2" ] && break
    echo "Senhas diferentes ou curtas demais. Tente de novo."
  done
  ( set -a; . "$ENVFILE"; set +a; cd "$APP"; as_app env DATA_DIR="$DATA" DATABASE_URL="${DATABASE_URL:-}" ADMIN_USERNAME="$ADM_USER" ADMIN_PASSWORD="$ADM_PW" \
      node_modules/.bin/tsx server/cli.ts create-admin --env )
  unset ADM_PW ADM_PW2
fi

msg "Configurando o serviço (inicia sozinho com o servidor)"
cat > /etc/systemd/system/escalabus.service <<UNIT
[Unit]
Description=EscalaBus
After=network-online.target
Wants=network-online.target

[Service]
User=$SVC_USER
WorkingDirectory=$APP
EnvironmentFile=$ENVFILE
Environment=NODE_ENV=production
ExecStart=$APP/node_modules/.bin/tsx server/index.ts
Restart=on-failure
RestartSec=3
NoNewPrivileges=true
ProtectSystem=full
ReadWritePaths=$DATA

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now escalabus >/dev/null
systemctl restart escalabus

# confere que quem responde é o EscalaBus (e não outro programa na mesma porta)
eh_escalabus() { curl -fsS "$1/api/health" 2>/dev/null | grep -q '"app":"escalabus"'; }
for i in $(seq 1 30); do eh_escalabus "http://127.0.0.1:$PORT" && break; sleep 1; done
eh_escalabus "http://127.0.0.1:$PORT" || die "O EscalaBus não respondeu na porta $PORT. Veja: sudo journalctl -u escalabus -n 50"

# Rotina diária (monta a escala da semana na segunda, avisos e alertas no celular).
# Com o mesmo banco da Vercel, a rotina da Vercel já roda: não duplica aqui.
SHARED_DB="$(set -a; . "$ENVFILE"; set +a; [ -n "${DATABASE_URL:-}" ] && echo 1 || true)"
if [ -z "$SHARED_DB" ]; then
  msg "Agendando a rotina diária (06:00 de Brasília)"
  cat > /etc/systemd/system/escalabus-diario.service <<UNIT
[Unit]
Description=EscalaBus - rotina diária
After=escalabus.service

[Service]
Type=oneshot
EnvironmentFile=$ENVFILE
ExecStart=/bin/sh -c 'curl -fsS -H "Authorization: Bearer \$CRON_SECRET" http://127.0.0.1:$PORT/api/cron/weekly'
UNIT
  cat > /etc/systemd/system/escalabus-diario.timer <<UNIT
[Unit]
Description=EscalaBus - rotina diária às 06:00 (Brasília)

[Timer]
OnCalendar=*-*-* 06:00:00 America/Sao_Paulo
Persistent=true

[Install]
WantedBy=timers.target
UNIT
  systemctl daemon-reload
  systemctl enable --now escalabus-diario.timer >/dev/null
else
  systemctl disable --now escalabus-diario.timer >/dev/null 2>&1 || true
fi

# Instala o cloudflared (pacote oficial publicado pela Cloudflare no GitHub)
instalar_cloudflared() {
  command -v cloudflared >/dev/null && return
  local DEB RPM BASE TMP
  case "$(uname -m)" in
    x86_64|amd64) DEB=amd64; RPM=x86_64 ;;
    aarch64|arm64) DEB=arm64; RPM=aarch64 ;;
    *) die "Arquitetura $(uname -m) não suportada pelo instalador do cloudflared." ;;
  esac
  BASE=https://github.com/cloudflare/cloudflared/releases/latest/download
  TMP="$(mktemp -d)"
  if command -v apt-get >/dev/null; then
    curl -fsSL -o "$TMP/cloudflared.deb" "$BASE/cloudflared-linux-$DEB.deb"
    apt-get install -y -qq "$TMP/cloudflared.deb" >/dev/null
  else
    curl -fsSL -o "$TMP/cloudflared.rpm" "$BASE/cloudflared-linux-$RPM.rpm"
    dnf install -y -q "$TMP/cloudflared.rpm"
  fi
  rm -rf "$TMP"
}

case "$ACESSO" in
  cloudflare)
    msg "Publicando em https://$DOMINIO (Cloudflare Tunnel)"
    instalar_cloudflared
    echo "cloudflared $(cloudflared --version 2>/dev/null | head -1)"
    if systemctl is-enabled cloudflared >/dev/null 2>&1 && [ -z "${TROCAR_TOKEN:-}" ]; then
      echo "Túnel já instalado neste servidor (para trocar o token: sudo TROCAR_TOKEN=1 bash instalar.sh)."
      systemctl restart cloudflared
    else
      cat <<TXT

No painel da Cloudflare (dash.cloudflare.com), com o domínio já adicionado à sua conta:
  1. Zero Trust → Networks → Tunnels → Create a tunnel → "Cloudflared" → dê um nome (ex.: escalabus).
  2. Na tela de instalação, copie o TOKEN (o texto longo depois de "cloudflared service install").
  3. Avance para "Public Hostname" (ou "Routes" → "Published application") e preencha:
       Subdomain/Domain: $DOMINIO
       Service: HTTP   URL: 127.0.0.1:$PORT
     e salve.
TXT
      read -r -s -p "Cole aqui o TOKEN do túnel (não aparece na tela): " CF_TOKEN </dev/tty; echo
      CF_TOKEN="$(printf '%s' "$CF_TOKEN" | sed -E 's/.*service install +//; s/[[:space:]]//g')"
      [ -n "$CF_TOKEN" ] || die "Token vazio."
      cloudflared service uninstall >/dev/null 2>&1 || true
      cloudflared service install "$CF_TOKEN" || die "Não foi possível instalar o túnel. Confira o token e rode de novo: sudo TROCAR_TOKEN=1 bash instalar.sh"
      unset CF_TOKEN
    fi
    URL="https://$DOMINIO"
    printf 'Conferindo %s ' "$URL"
    OK=
    for i in $(seq 1 24); do eh_escalabus "$URL" && { OK=1; break; }; printf '.'; sleep 5; done; echo
    if [ -n "$OK" ]; then echo "Respondendo pela internet."; else cat <<TXT
Ainda não respondeu em $URL. Confira no painel do túnel se o "Public Hostname"
aponta para HTTP 127.0.0.1:$PORT e se o túnel aparece como HEALTHY.
Registros do túnel: sudo journalctl -u cloudflared -n 50
TXT
    fi
    ;;
  funnel|tailscale)
    # Porta https no Tailscale: a 443 (endereço sem número) se estiver livre ou já for do EscalaBus;
    # se outro serviço já usa a 443 (ex.: Grafana), usa a 8443. As outras configurações do Tailscale ficam como estão.
    TS_HTTPS="${TS_HTTPS:-$(sed -n 's/^ESCALABUS_TS_HTTPS=//p' "$ENVFILE")}"
    if [ -z "$TS_HTTPS" ]; then
      TS_HTTPS="$(tailscale serve status --json 2>/dev/null | node -e '
        let s = ""; process.stdin.on("data", (d) => (s += d)).on("end", () => {
          let j = {}; try { j = JSON.parse(s || "{}"); } catch {}
          const web = j.Web || {}; const port = process.argv[1];
          const k = Object.keys(web).find((x) => x.endsWith(":443"));
          const alvos = k ? Object.values(web[k].Handlers || {}).map((h) => h.Proxy || "") : [];
          const livre = !k || alvos.every((a) => a.endsWith(":" + port));
          console.log(livre ? "443" : "8443");
        });' "$PORT")"
    fi
    setenv ESCALABUS_TS_HTTPS "$TS_HTTPS"
    if [ "$ACESSO" = funnel ]; then
      msg "Publicando na internet com HTTPS (Tailscale Funnel, porta $TS_HTTPS)"
      if ! tailscale funnel --bg --https="$TS_HTTPS" "http://127.0.0.1:$PORT"; then
        cat <<TXT
O Funnel ainda não está liberado para este servidor. No painel do Tailscale
(login.tailscale.com/admin) ative "HTTPS Certificates" em DNS e permita o Funnel
(o próprio comando acima mostra o link para liberar). Depois rode de novo:
  sudo ACESSO=funnel bash instalar.sh
TXT
      fi
    else
      msg "Publicando com HTTPS só na rede Tailscale (porta $TS_HTTPS)"
      tailscale funnel --https="$TS_HTTPS" off >/dev/null 2>&1 || true
      tailscale serve --bg --https="$TS_HTTPS" "http://127.0.0.1:$PORT" >/dev/null
    fi
    if [ "$TS_HTTPS" = 443 ]; then URL="https://$TS_NAME"; else URL="https://$TS_NAME:$TS_HTTPS"; fi
    ;;
  local)
    IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
    URL="http://$IP:$PORT"
    ;;
esac
[ "$ACESSO" != cloudflare ] && systemctl is-enabled cloudflared >/dev/null 2>&1 && echo "Aviso: o Cloudflare Tunnel continua ativo (para desligar: sudo cloudflared service uninstall)."

msg "Pronto!"
cat <<FIM
EscalaBus rodando em: $URL
App da equipe:         $URL/func/

FIM
case "$ACESSO" in
  cloudflare|funnel) echo "Aberto na internet: funciona em qualquer celular ou computador." ;;
  tailscale) cat <<FIM
Abra esse endereço em qualquer aparelho conectado ao Tailscale.
Se o https não abrir, ative no painel do Tailscale (login.tailscale.com/admin/dns)
"MagicDNS" e "HTTPS Certificates" e rode de novo: sudo bash instalar.sh
FIM
  ;;
  local) echo "Acesso só na rede local, por http: sem instalação como app, sem modo offline e sem alertas no celular." ;;
esac
cat <<FIM

Comandos úteis:
  sudo systemctl status escalabus      # situação
  sudo journalctl -u escalabus -f      # registros
  sudo bash instalar.sh                # atualizar para a versão mais nova
FIM
if [ -n "$SHARED_DB" ]; then echo "Banco de dados: Supabase (o mesmo da Vercel)."
else echo "Dados (banco local): $DATA  (faça backup desta pasta)"; fi
