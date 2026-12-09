#!/usr/bin/env bash
# Droga do Miliona – instalator dla kontenera LXC z Debianem 13 (trixie). Uruchom jako root JEDNĄ komendą:
#
#   bash <(curl -fsSL https://raw.githubusercontent.com/Rezurmas/milionerzy-kommand/main/install.sh)
#
# (w świeżym kontenerze najpierw:  apt update && apt install -y curl git)
#
# Kreator zapyta o: domenę i subdomenę, klucze API Porkbun, port HTTPS, login i hasło organizatora.
# Potem sam:
#   1. instaluje pakiety i Node.js 22 (trixie ma tylko Node 20, a gra wymaga >= 22.13),
#   2. pobiera grę z tego repo (git) i instaluje zależności,
#   3. wybiera wolne porty (aplikacja tylko na 127.0.0.1, HTTPS na porcie, który podasz),
#   4. (tryb https) instaluje Caddy z wtyczką Porkbun (certyfikat Let's Encrypt przez DNS-01 – port 80 niepotrzebny),
#   5. ustawia automatyczną aktualizację rekordu A w Porkbun (co 5 min porównuje IP i zmienia tylko gdy trzeba),
#   6. tworzy usługi systemd (autostart, restart po awarii, health-check, kopia bazy).
#
# Tryby: MODE=http  – bez certyfikatu, jak strony foto i mc (login organizatora idzie niezaszyfrowany);
#        MODE=https – Caddy + Let's Encrypt przez DNS Porkbun. Zmiana trybu: uruchom instalator ponownie z MODE=...
# Bez pytań (np. z automatu): podaj zmienne MODE DOMAIN_ROOT SUBDOMAIN HTTPS_PORT ADMIN_LOGIN ADMIN_PASSWORD
#   PORKBUN_API_KEY PORKBUN_API_SECRET_KEY ACME_EMAIL YES=1. Inne: REPO_URL REPO_BRANCH FORCE_DNS=1.
# Skrypt można uruchomić ponownie – zachowuje ustawienia, klucze i dane, a kod gry aktualizuje z GitHuba.
set -Eeuo pipefail
trap 'rc=$?; echo "BŁĄD: polecenie w linii $LINENO zakończyło się kodem $rc" >&2' ERR
die() { echo "BŁĄD: $*" >&2; exit 1; }
step() { echo; echo ">>> $*"; }
[ "$(id -u)" -eq 0 ] || die "Uruchom jako root."
export DEBIAN_FRONTEND=noninteractive NPM_CONFIG_UPDATE_NOTIFIER=false NPM_CONFIG_FUND=false NPM_CONFIG_AUDIT=false

ENV_DIR=/etc/millionerzy
MILLION_ENV="$ENV_DIR/million.env"   # domena, porty, klucze Porkbun
APP_ENV="$ENV_DIR/app.env"           # zmienne aplikacji
APP_DIR=/opt/droga-do-miliona
DATA_DIR=/var/lib/millionerzy/data

# --- wartości z poprzedniej instalacji (zmienne podane w poleceniu mają pierwszeństwo) ---
FORCE_DNS="${FORCE_DNS:-0}"; HAD_ENV=0
if [ -f "$MILLION_ENV" ]; then
  HAD_ENV=1
  while IFS='=' read -r k v; do
    case "$k" in ''|\#*) continue ;; esac
    [ -n "${!k:-}" ] || export "$k=$v"
  done < "$MILLION_ENV"
fi

# --- 1. pakiety potrzebne już do kreatora ---
step "1/8 Pakiety systemowe"
apt-get update -qq
apt-get install -y -qq --no-install-recommends ca-certificates curl git jq xz-utils iproute2 openssl procps >/dev/null
case "$(uname -m)" in
  x86_64)  NODE_ARCH=x64;   GO_ARCH=amd64 ;;
  aarch64) NODE_ARCH=arm64; GO_ARCH=arm64 ;;
  *) die "Nieobsługiwana architektura: $(uname -m)" ;;
esac

port_busy() { # port, nazwa-naszego-procesu → 0 gdy zajęty przez kogoś innego
  local l; l="$(ss -H -ltnp "sport = :$1" 2>/dev/null || true)"
  [ -n "$l" ] && ! grep -q "\"$2\"" <<<"$l"
}
pick_port() { local p="$1"; while port_busy "$p" "$2"; do p=$((p + 1)); done; echo "$p"; }

# --- 2. kreator ---
step "2/8 Konfiguracja"
TTY_OK=0; if { : </dev/tty; } 2>/dev/null; then TTY_OK=1; fi
out() { if [ "$TTY_OK" -eq 1 ]; then printf '%s\n' "$*" >/dev/tty; else printf '%s\n' "$*"; fi; }

# ask ZMIENNA "Pytanie" "domyślna" tryb(plain|secret|secret-opt) "regex" "komunikat błędu"
# Pomija pytanie, gdy zmienna jest już ustawiona (środowisko albo poprzednia instalacja).
ask() {
  local var="$1" q="$2" def="${3:-}" mode="${4:-plain}" re="${5:-}" err="${6:-Niepoprawna wartość.}" ans=""
  [ -z "${!var:-}" ] || return 0
  if [ "$TTY_OK" -ne 1 ]; then
    [ -n "$def" ] || [ "$mode" = secret-opt ] || die "Brak $var, a nie ma terminala do zapytania. Podaj zmienną środowiskową."
    printf -v "$var" '%s' "$def"; return 0
  fi
  while :; do
    if [ -n "$def" ] && [ "$mode" = plain ]; then printf '%s [%s]: ' "$q" "$def" >/dev/tty; else printf '%s: ' "$q" >/dev/tty; fi
    if [ "$mode" = plain ]; then IFS= read -r ans </dev/tty; else IFS= read -rs ans </dev/tty; printf '\n' >/dev/tty; fi
    ans="${ans:-$def}"
    if [ -z "$ans" ] && [ "$mode" != secret-opt ]; then out "   Ta wartość jest wymagana."; continue; fi
    if [ -n "$ans" ] && [ -n "$re" ] && ! [[ "$ans" =~ $re ]]; then out "   $err"; continue; fi
    break
  done
  printf -v "$var" '%s' "$ans"
}

PORKBUN_API_BASE="${PORKBUN_API_BASE:-https://api.porkbun.com/api/json/v3}"
[[ "$PORKBUN_API_BASE" =~ ^https?://[A-Za-z0-9._:/-]+$ ]] || die "PORKBUN_API_BASE ma niepoprawny format."
SKIP_CERT_WAIT="${SKIP_CERT_WAIT:-0}"
REPO_URL="${REPO_URL:-https://github.com/Rezurmas/milionerzy-kommand.git}"
REPO_BRANCH="${REPO_BRANCH:-main}"
ACME_EMAIL="${ACME_EMAIL:-}"
[[ -z "$ACME_EMAIL" || "$ACME_EMAIL" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$ ]] || die "ACME_EMAIL ma niepoprawny format."

out ""
out "  Droga do Miliona – instalator. Enter = wartość domyślna w [nawiasie]."
out ""
ask DOMAIN_ROOT "Domena główna (zarządzana w Porkbun)" "kleszyk.xyz" plain '^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$' "Podaj samą domenę, np. kleszyk.xyz."
ask SUBDOMAIN   "Subdomena gry"                       "million"      plain '^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?$' "Tylko litery, cyfry i myślnik."

porkbun_status() { # klucz sekret → status JSON z /ping (klucze tylko w środowisku procesu jq, nie w argumentach)
  K="$1" S="$2" jq -n '{apikey:$ENV.K, secretapikey:$ENV.S}' \
    | curl -4 -sS --max-time 20 -H 'Content-Type: application/json' -d @- "$PORKBUN_API_BASE/ping" 2>/dev/null \
    | jq -r '"\(.status // "?")|\(.message // "")"' 2>/dev/null || echo "?|brak połączenia z API Porkbun"
}
KEY_RE='^[A-Za-z0-9_.-]+$'
while :; do
  ASKED_KEYS=0; { [ -z "${PORKBUN_API_KEY:-}" ] || [ -z "${PORKBUN_API_SECRET_KEY:-}" ]; } && ASKED_KEYS=1
  ask PORKBUN_API_KEY        "Porkbun API key (pk1_…)"                       "" plain  "$KEY_RE" "Klucz ma tylko litery, cyfry i _ . -"
  ask PORKBUN_API_SECRET_KEY "Porkbun secret key (sk1_…, nie jest widoczny)" "" secret "$KEY_RE" "Klucz ma tylko litery, cyfry i _ . -"
  [[ "$PORKBUN_API_KEY" =~ $KEY_RE && "$PORKBUN_API_SECRET_KEY" =~ $KEY_RE ]] || die "Klucze Porkbun mają nietypowe znaki."
  [ "$ASKED_KEYS" -eq 1 ] || break                      # klucze z poprzedniej instalacji/środowiska sprawdzi krok DNS
  res="$(porkbun_status "$PORKBUN_API_KEY" "$PORKBUN_API_SECRET_KEY")"
  if [ "${res%%|*}" = SUCCESS ]; then out "   Klucze Porkbun: OK"; break; fi
  out "   Porkbun odrzucił klucze: ${res#*|}"
  [ "$TTY_OK" -eq 1 ] || die "Klucze Porkbun nie działają."
  PORKBUN_API_KEY=""; PORKBUN_API_SECRET_KEY=""
done

# Tryb: http = bez certyfikatu (jak strony foto i mc), https = Caddy + Let's Encrypt (DNS-01 Porkbun).
MODE="${MODE:-}"
if [ "$HAD_ENV" = 1 ] && [ -z "$MODE" ]; then MODE=https; fi   # instalacje sprzed trybów były https
if [ -z "$MODE" ]; then
  out ""
  out "  Tryb dostępu:"
  out "    http  = bez certyfikatu, tak jak Twoje strony foto i mc (proste, ale login organizatora idzie niezaszyfrowany)"
  out "    https = Caddy + certyfikat Let's Encrypt przez DNS Porkbun (bezpieczniej, wymaga działającego DNS-01)"
fi
ask MODE "Tryb (http / https)" "http" plain '^(http|https)$' "Wpisz http albo https."
[[ "$MODE" =~ ^(http|https)$ ]] || die "MODE musi być http albo https."
if [ "$MODE" = http ]; then OWNER=node; DEF_PORT=8080; else OWNER=caddy-million; DEF_PORT=8443; fi

# Port publiczny: wolny w kontenerze; to na niego robisz przekierowanie na routerze.
while :; do
  sug="$(pick_port "$DEF_PORT" "$OWNER")"
  ask HTTPS_PORT "Port gry (ten przekierujesz na routerze, TCP)" "$sug" plain '^[0-9]{1,5}$' "Podaj numer portu (1-65535)."
  if ! [[ "$HTTPS_PORT" =~ ^[0-9]+$ ]] || [ "$HTTPS_PORT" -lt 1 ] || [ "$HTTPS_PORT" -gt 65535 ]; then out "   Port musi być z zakresu 1-65535."; HTTPS_PORT=""; [ "$TTY_OK" -eq 1 ] || die "Zły port."; continue; fi
  if port_busy "$HTTPS_PORT" "$OWNER"; then
    out "   Port $HTTPS_PORT jest zajęty w tym kontenerze."
    HTTPS_PORT=""; [ "$TTY_OK" -eq 1 ] || { HTTPS_PORT="$sug"; out "   Używam $sug."; break; }
    continue
  fi
  break
done

ADMIN_LOGIN="${ADMIN_LOGIN:-}"; ADMIN_PASSWORD="${ADMIN_PASSWORD:-}"
if [ ! -f "$DATA_DIR/app.db" ]; then   # konto organizatora zakłada się tylko przy pierwszym starcie
  ask ADMIN_LOGIN    "Login organizatora"                                  "admin" plain '^[A-Za-z0-9._-]{3,40}$' "3-40 znaków: litery, cyfry, . _ -"
  ask ADMIN_PASSWORD "Hasło organizatora (Enter = wygeneruj losowe)"        ""      secret-opt '^[A-Za-z0-9._@%+=:,-]{8,}$' "Min. 8 znaków; dozwolone litery, cyfry i . _ @ % + = : , -"
else
  ADMIN_LOGIN="${ADMIN_LOGIN:-admin}"
fi
[[ "$ADMIN_LOGIN" =~ ^[A-Za-z0-9._-]+$ ]] || die "ADMIN_LOGIN: tylko litery, cyfry, . _ -"
[[ -z "$ADMIN_PASSWORD" || "$ADMIN_PASSWORD" =~ ^[A-Za-z0-9._@%+=:,-]{8,}$ ]] || die "ADMIN_PASSWORD: min. 8 znaków, dozwolone litery, cyfry i . _ @ % + = : , -"
[[ "$DOMAIN_ROOT" =~ ^[A-Za-z0-9.-]+$ && "$SUBDOMAIN" =~ ^[A-Za-z0-9-]+$ ]] || die "Niepoprawna domena/subdomena."
MILLION_HOST="${SUBDOMAIN}.${DOMAIN_ROOT}"

# --- porty ---
if [ "$MODE" = http ]; then
  APP_PORT="$HTTPS_PORT"   # bez proxy: gra słucha wprost na porcie publicznym
  if [ "$HTTPS_PORT" = 80 ]; then PUBLIC_URL="http://$MILLION_HOST"; else PUBLIC_URL="http://$MILLION_HOST:$HTTPS_PORT"; fi
else
  WANT_APP="${APP_PORT:-3000}"
  APP_PORT="$(pick_port "$WANT_APP" node)"
  [ "$APP_PORT" != "$HTTPS_PORT" ] || APP_PORT="$(pick_port $((APP_PORT + 1)) node)"
  if [ "$HTTPS_PORT" = 443 ]; then PUBLIC_URL="https://$MILLION_HOST"; else PUBLIC_URL="https://$MILLION_HOST:$HTTPS_PORT"; fi
fi

out ""
out "  Podsumowanie:"
out "    adres gry:            $PUBLIC_URL"
out "    tryb:                 $MODE"
out "    port (router):        TCP $HTTPS_PORT -> ten kontener"
if [ "$MODE" = https ]; then out "    aplikacja (lokalnie): 127.0.0.1:$APP_PORT"; else out "    UWAGA: w trybie http login i hasło organizatora idą niezaszyfrowane."; fi
out "    rekord DNS:           A $MILLION_HOST (aktualizowany automatycznie w Porkbun)"
[ -f "$DATA_DIR/app.db" ] || out "    organizator:          $ADMIN_LOGIN ($( [ -n "$ADMIN_PASSWORD" ] && echo 'hasło podane' || echo 'hasło zostanie wygenerowane' ))"
out ""
if [ "$TTY_OK" -eq 1 ] && [ "${YES:-0}" != 1 ]; then
  printf '  Zainstalować? [T/n]: ' >/dev/tty; IFS= read -r go </dev/tty
  case "${go:-T}" in n|N|nie|NIE) die "Przerwano na Twoje żądanie. Nic nie zostało zmienione." ;; esac
fi

# --- konfiguracja domeny/kluczy ---
umask 077
mkdir -p "$ENV_DIR"; chmod 700 "$ENV_DIR"
cat > "$MILLION_ENV" <<EOF
DOMAIN_ROOT=$DOMAIN_ROOT
SUBDOMAIN=$SUBDOMAIN
MILLION_HOST=$MILLION_HOST
MODE=$MODE
HTTPS_PORT=$HTTPS_PORT
APP_PORT=$APP_PORT
PUBLIC_URL=$PUBLIC_URL
PORKBUN_API_KEY=$PORKBUN_API_KEY
PORKBUN_API_SECRET_KEY=$PORKBUN_API_SECRET_KEY
PORKBUN_API_BASE=$PORKBUN_API_BASE
ACME_EMAIL=$ACME_EMAIL
EOF
chmod 600 "$MILLION_ENV"
umask 022

# --- 3. skrypty pomocnicze (DDNS, health, update, status) ---
step "3/8 Aktualizacja rekordu DNS w Porkbun (million-ddns)"
cat > /usr/local/sbin/million-ddns <<'EOF'
#!/usr/bin/env bash
# Ustawia rekord A <SUBDOMAIN>.<DOMAIN_ROOT> w Porkbun na aktualny publiczny IPv4 tego kontenera.
# Zapisuje do Porkbun tylko gdy IP się zmieniło. Uruchamiany z systemd co 5 min i przy starcie.
set -Eeuo pipefail
ENV_FILE="${MILLION_ENV:-/etc/millionerzy/million.env}"
set -a; . "$ENV_FILE"; set +a
API="${PORKBUN_API_BASE:-https://api.porkbun.com/api/json/v3}"
TTL=600   # minimum w Porkbun
log() { echo "[million-ddns] $*"; }

post() { # ścieżka [json-z-dodatkowymi-polami] – klucze idą w treści żądania, nie w argumentach (ps)
  local extra="${2:-}"; [ -n "$extra" ] || extra='{}'
  jq -n --argjson x "$extra" \
     '{apikey:$ENV.PORKBUN_API_KEY, secretapikey:$ENV.PORKBUN_API_SECRET_KEY} + $x' \
    | curl -4 -sS --max-time 20 -H 'Content-Type: application/json' -d @- "$API$1"
}
fail() { log "BŁĄD: $1"; exit 1; }
status_of() { jq -r '.status // "?"' <<<"$1" 2>/dev/null || echo "?"; }
msg_of()    { jq -r '.message // .status // "brak odpowiedzi"' <<<"$1" 2>/dev/null || echo "nieczytelna odpowiedź"; }
warn_of()   { jq -r '(.warnings // [])[]' <<<"$1" 2>/dev/null || true; }

r="$(post /ping)" || fail "brak połączenia z API Porkbun"
[ "$(status_of "$r")" = SUCCESS ] || fail "ping: $(msg_of "$r") (złe klucze albo wyłączony API Access dla domeny?)"
IP="$(jq -r '.yourIp // empty' <<<"$r")"
[[ "$IP" =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]] || fail "nie dostałem publicznego IPv4 (odpowiedź: $IP)"

r="$(post "/dns/retrieveByNameType/$DOMAIN_ROOT/A/$SUBDOMAIN")" || fail "retrieve: brak połączenia"
[ "$(status_of "$r")" = SUCCESS ] || fail "odczyt rekordu: $(msg_of "$r")"
CUR="$(jq -r '.records[0].content // empty' <<<"$r")"

if [ -z "$CUR" ]; then
  r="$(post "/dns/create/$DOMAIN_ROOT" "$(jq -n --arg n "$SUBDOMAIN" --arg c "$IP" --arg t "$TTL" '{name:$n,type:"A",content:$c,ttl:$t}')")" || fail "create: brak połączenia"
  [ "$(status_of "$r")" = SUCCESS ] || fail "utworzenie rekordu: $(msg_of "$r")"
  log "utworzono A $SUBDOMAIN.$DOMAIN_ROOT -> $IP"; warn_of "$r"
elif [ "$CUR" != "$IP" ]; then
  # Pierwsza instalacja nie nadpisuje cudzego rekordu (np. literówka w SUBDOMAIN → istniejące foto/mc).
  [ "${MILLION_REQUIRE_EMPTY:-0}" != 1 ] || fail "rekord A $SUBDOMAIN.$DOMAIN_ROOT już istnieje ($CUR) i wskazuje inny adres niż ten kontener ($IP). Nic nie zmieniono. Jeśli to ma być ten rekord, uruchom instalator z FORCE_DNS=1."
  r="$(post "/dns/editByNameType/$DOMAIN_ROOT/A/$SUBDOMAIN" "$(jq -n --arg c "$IP" --arg t "$TTL" '{content:$c,ttl:$t}')")" || fail "edit: brak połączenia"
  [ "$(status_of "$r")" = SUCCESS ] || fail "zmiana rekordu: $(msg_of "$r")"
  log "zmieniono A $SUBDOMAIN.$DOMAIN_ROOT: $CUR -> $IP"; warn_of "$r"
else
  log "bez zmian: $SUBDOMAIN.$DOMAIN_ROOT -> $IP"
fi
EOF
cat > /usr/local/sbin/million-health <<'EOF'
#!/usr/bin/env bash
# Co minutę: jeśli /health aplikacji nie odpowiada 3 razy z rzędu, restartuje grę.
set -u
. /etc/millionerzy/million.env
f=/run/million-health.fail
if curl -fsS --max-time 5 "http://127.0.0.1:${APP_PORT}/health" >/dev/null 2>&1; then rm -f "$f"; exit 0; fi
n=$(( $(cat "$f" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$f"
if [ "$n" -ge 3 ]; then
  logger -t million-health "aplikacja nie odpowiada ($n prób) – restart"
  systemctl restart millionerzy.service; rm -f "$f"
fi
EOF
cat > /usr/local/sbin/million-update <<'EOF'
#!/usr/bin/env bash
# Aktualizacja gry z GitHuba (dane w /var/lib/millionerzy nie są ruszane).
set -Eeuo pipefail
cd /opt/droga-do-miliona
git pull --ff-only
npm ci --omit=dev --no-audit --no-fund
systemctl restart millionerzy.service
echo "Zaktualizowano i zrestartowano grę."
EOF
cat > /usr/local/sbin/million-passwd <<'EOF'
#!/usr/bin/env bash
# Zmiana hasła (lub założenie) konta organizatora:  million-passwd <login> <nowe-hasło>
set -Eeuo pipefail
[ $# -eq 2 ] || { echo "Użycie: million-passwd <login> <nowe-hasło>" >&2; exit 2; }
cd /opt/droga-do-miliona
runuser -u millionerzy -- env DATA_DIR=/var/lib/millionerzy/data \
  /usr/local/bin/node --disable-warning=ExperimentalWarning scripts/create-admin.js "$1" "$2"
EOF
cat > /usr/local/sbin/million-status <<'EOF'
#!/usr/bin/env bash
# Szybki przegląd: usługi, porty, rekord DNS, certyfikat.
. /etc/millionerzy/million.env
echo "Adres gry:  $PUBLIC_URL   (admin: $PUBLIC_URL/admin)"
UNITS="millionerzy million-ddns.timer million-health.timer million-backup.timer"; [ "${MODE:-https}" = https ] && UNITS="millionerzy caddy-million million-ddns.timer million-health.timer million-backup.timer"
for u in $UNITS; do
  printf '%-22s %s\n' "$u" "$(systemctl is-active "$u")"
done
echo "Aplikacja:  $(curl -fsS --max-time 5 "http://127.0.0.1:$APP_PORT/health" 2>&1 || echo 'NIE ODPOWIADA')"
echo "DNS:        $MILLION_HOST -> $(getent ahostsv4 "$MILLION_HOST" | awk 'NR==1{print $1}')   (IP kontenera w sieci publicznej: $(curl -4 -fsS --max-time 8 https://api.porkbun.com/api/json/v3/ip 2>/dev/null | jq -r .yourIp 2>/dev/null))"
if [ "${MODE:-https}" = https ]; then
  HTTPS_OUT="$(curl -fsS --max-time 8 --resolve "$MILLION_HOST:$HTTPS_PORT:127.0.0.1" "https://$MILLION_HOST:$HTTPS_PORT/health" 2>&1)" || HTTPS_OUT="BŁĄD (brak certyfikatu/połączenia): $HTTPS_OUT"
  echo "HTTPS lokal: ${HTTPS_OUT:0:200}"
else
  echo "Tryb:       http (bez certyfikatu), port $HTTPS_PORT"
fi
echo "Ostatnie DDNS:"; journalctl -u million-ddns.service -n 3 --no-pager -o cat 2>/dev/null
EOF
chmod 755 /usr/local/sbin/million-*

# Pierwsze uruchomienie od razu – błędne klucze lub brak API Access wychodzą teraz, a nie po kwadransie.
REQ_EMPTY=1; { [ "$FORCE_DNS" = 1 ] || [ "$HAD_ENV" = 1 ]; } && REQ_EMPTY=0
MILLION_REQUIRE_EMPTY=$REQ_EMPTY /usr/local/sbin/million-ddns || { [ "$HAD_ENV" = 1 ] || rm -f "$MILLION_ENV"; die "Aktualizacja DNS w Porkbun nie powiodła się (komunikat wyżej). Sprawdź klucze, 'API ACCESS' dla domeny $DOMAIN_ROOT oraz czy rekord $MILLION_HOST nie istnieje już z innym adresem (wtedy FORCE_DNS=1). Po poprawce uruchom instalator ponownie."; }

# --- 4. Node.js 22 ---
step "4/8 Node.js 22"
node_ok() { [ -x /opt/node/bin/node ] && /opt/node/bin/node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=13)?0:1)'; }
if ! node_ok; then
  T="$(mktemp -d)"
  BASE=https://nodejs.org/dist/latest-v22.x
  curl -fsSL "$BASE/SHASUMS256.txt" -o "$T/SHASUMS256.txt"
  FILE="$(awk -v re="node-v[0-9.]+-linux-${NODE_ARCH}\\.tar\\.xz$" '$2 ~ re {print $2}' "$T/SHASUMS256.txt" | head -n1)"
  [ -n "$FILE" ] || die "Nie znalazłem paczki Node 22 dla $NODE_ARCH."
  curl -fsSL "$BASE/$FILE" -o "$T/$FILE"
  (cd "$T" && grep " $FILE\$" SHASUMS256.txt | sha256sum -c -) || die "Suma kontrolna Node nie zgadza się."
  rm -rf /opt/node; mkdir -p /opt/node
  tar -xJf "$T/$FILE" -C /opt/node --strip-components=1
  rm -rf "$T"
fi
ln -sf /opt/node/bin/node /usr/local/bin/node
ln -sf /opt/node/bin/npm /usr/local/bin/npm
ln -sf /opt/node/bin/npx /usr/local/bin/npx
node_ok || die "Node jest za stary."
echo "   $(node -v), npm $(npm -v)"

# --- 5. aplikacja ---
step "5/8 Kod gry i instalacja zależności"
id millionerzy >/dev/null 2>&1 || useradd --system --home-dir /var/lib/millionerzy --create-home --shell /usr/sbin/nologin millionerzy
mkdir -p "$DATA_DIR"; chown -R millionerzy:millionerzy /var/lib/millionerzy
if [ -d "$APP_DIR/.git" ]; then
  git -C "$APP_DIR" pull --ff-only || die "git pull nie powiódł się (zmienione pliki w $APP_DIR?). Zajrzyj: git -C $APP_DIR status"
else
  if [ -e "$APP_DIR" ]; then mv "$APP_DIR" "$APP_DIR.stary.$(date +%s)"; fi   # niczego nie kasujemy
  git clone --depth 50 --branch "$REPO_BRANCH" "$REPO_URL" "$APP_DIR" \
    || die "Nie udało się pobrać kodu z $REPO_URL (gałąź $REPO_BRANCH)."
fi
(cd "$APP_DIR" && npm ci --omit=dev --no-audit --no-fund)
echo "   wersja: $(git -C "$APP_DIR" log --oneline -1)"

FIRST_RUN=0
if [ ! -f "$DATA_DIR/app.db" ]; then
  FIRST_RUN=1
  [ -n "$ADMIN_PASSWORD" ] || ADMIN_PASSWORD="$(openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | head -c 20)"
fi
umask 077
{
  echo "NODE_ENV=production"
  if [ "$MODE" = http ]; then echo "HOST=0.0.0.0"; else echo "HOST=127.0.0.1"; fi
  echo "PORT=$APP_PORT"
  echo "DATA_DIR=$DATA_DIR"
  echo "PUBLIC_URL=$PUBLIC_URL"
  if [ "$MODE" = http ]; then echo "TRUST_PROXY=0"; echo "SECURE_COOKIES=0"; else echo "TRUST_PROXY=1"; echo "SECURE_COOKIES=1"; fi
  echo "ADMIN_LOGIN=$ADMIN_LOGIN"
  # hasło tylko przy pierwszej instalacji (tworzy konto); później nie leży w konfiguracji
  if [ "$FIRST_RUN" -eq 1 ] && [ -n "$ADMIN_PASSWORD" ]; then echo "ADMIN_PASSWORD=$ADMIN_PASSWORD"; fi
} > "$APP_ENV"
if [ "$FIRST_RUN" -eq 1 ]; then   # zapis od razu, zanim wystartuje usługa – hasło nie zginie przy awarii instalatora
  (umask 077; printf 'Adres:  %s/admin\nLogin:  %s\nHasło:  %s\n' "$PUBLIC_URL" "$ADMIN_LOGIN" "$ADMIN_PASSWORD" > /root/million-admin.txt)
fi
chmod 600 "$APP_ENV"
umask 022

# --- 6. Caddy z wtyczką Porkbun (tylko tryb https) ---
CADDY=/usr/local/bin/caddy-million
if [ "$MODE" = https ]; then
step "6/8 Caddy (HTTPS przez DNS-01 Porkbun)"
if ! { [ -x "$CADDY" ] && "$CADDY" list-modules 2>/dev/null | grep -q '^dns.providers.porkbun$'; }; then
  curl -fsSL "https://caddyserver.com/api/download?os=linux&arch=${GO_ARCH}&p=github.com/caddy-dns/porkbun" -o "$CADDY.new"
  chmod 755 "$CADDY.new"; mv "$CADDY.new" "$CADDY"
fi
"$CADDY" list-modules 2>/dev/null | grep -q '^dns.providers.porkbun$' || die "Caddy bez wtyczki Porkbun."
echo "   $("$CADDY" version | head -n1)"
id caddy-million >/dev/null 2>&1 || useradd --system --home-dir /var/lib/caddy-million --create-home --shell /usr/sbin/nologin caddy-million
mkdir -p /etc/caddy-million
{
  echo '{'
  echo '	admin off'
  echo '	auto_https disable_redirects'
  [ -z "$ACME_EMAIL" ] || echo "	email $ACME_EMAIL"
  echo '	servers {'
  echo '		protocols h1 h2'
  echo '	}'
  echo '}'
  cat <<'CADDYEOF'

{$MILLION_HOST}:{$HTTPS_PORT} {
	tls {
		dns porkbun {
			api_key {env.PORKBUN_API_KEY}
			api_secret_key {env.PORKBUN_API_SECRET_KEY}
		}
		resolvers 1.1.1.1 9.9.9.9
		propagation_delay 90s
		propagation_timeout 10m
	}
	encode zstd gzip
	reverse_proxy 127.0.0.1:{$APP_PORT}
	header {
		Strict-Transport-Security "max-age=31536000"
		-Server
	}
}
CADDYEOF
} > /etc/caddy-million/Caddyfile
if ! VAL="$(set -a; . "$MILLION_ENV"; set +a; "$CADDY" validate --config /etc/caddy-million/Caddyfile --adapter caddyfile 2>&1)"; then
  echo "$VAL" >&2; die "Caddyfile nie przechodzi walidacji."
fi
else
  step "6/8 Caddy – pominięty (tryb http)"
fi

# --- 7. systemd ---
step "7/8 Usługi systemd (autostart + restart po awarii)"
cat > /etc/systemd/system/millionerzy.service <<EOF
[Unit]
Description=Droga do Miliona (gra)
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=0

[Service]
User=millionerzy
Group=millionerzy
WorkingDirectory=$APP_DIR
EnvironmentFile=$APP_ENV
ExecStart=/usr/local/bin/node --disable-warning=ExperimentalWarning server/index.js
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF
if [ "$MODE" = https ]; then
cat > /etc/systemd/system/caddy-million.service <<EOF
[Unit]
Description=Caddy (HTTPS dla gry, DNS-01 Porkbun)
After=network-online.target millionerzy.service
Wants=network-online.target
StartLimitIntervalSec=0

[Service]
User=caddy-million
Group=caddy-million
Environment=HOME=/var/lib/caddy-million XDG_DATA_HOME=/var/lib/caddy-million/data XDG_CONFIG_HOME=/var/lib/caddy-million/config
EnvironmentFile=$MILLION_ENV
ExecStart=$CADDY run --config /etc/caddy-million/Caddyfile --adapter caddyfile
Restart=always
RestartSec=5
TimeoutStopSec=10
LimitNOFILE=1048576
AmbientCapabilities=CAP_NET_BIND_SERVICE
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF
fi
cat > /etc/systemd/system/million-ddns.service <<EOF
[Unit]
Description=Aktualizacja rekordu A w Porkbun (publiczne IP kontenera)
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/million-ddns
EOF
cat > /etc/systemd/system/million-ddns.timer <<EOF
[Unit]
Description=Co 5 minut sprawdź publiczne IP i zaktualizuj Porkbun

[Timer]
OnBootSec=20s
OnUnitActiveSec=5min
AccuracySec=10s

[Install]
WantedBy=timers.target
EOF
cat > /etc/systemd/system/million-health.service <<EOF
[Unit]
Description=Health-check gry (restart gdy nie odpowiada)

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/million-health
EOF
cat > /etc/systemd/system/million-health.timer <<EOF
[Unit]
Description=Co minutę sprawdź /health gry

[Timer]
OnBootSec=2min
OnUnitActiveSec=1min

[Install]
WantedBy=timers.target
EOF
cat > /etc/systemd/system/million-backup.service <<EOF
[Unit]
Description=Kopia zapasowa bazy gry (zostaje 14 dni)

[Service]
Type=oneshot
User=millionerzy
WorkingDirectory=$APP_DIR
EnvironmentFile=$APP_ENV
ExecStart=/usr/local/bin/node --disable-warning=ExperimentalWarning scripts/backup.js
EOF
cat > /etc/systemd/system/million-backup.timer <<EOF
[Unit]
Description=Codzienna kopia bazy gry

[Timer]
OnCalendar=*-*-* 03:15:00
Persistent=true

[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
if [ "$MODE" = https ]; then
  systemctl enable caddy-million.service >/dev/null 2>&1
else   # przełączenie z https na http: wyłącz Caddy
  systemctl disable --now caddy-million.service >/dev/null 2>&1 || true
fi
systemctl enable millionerzy.service million-ddns.timer million-health.timer million-backup.timer >/dev/null 2>&1
systemctl restart millionerzy.service
if [ "$MODE" = https ]; then systemctl restart caddy-million.service; fi
systemctl start million-ddns.timer million-health.timer million-backup.timer

# --- 8. sprawdzenie ---
step "8/8 Sprawdzam, czy wszystko wstało"
ok=0
for _ in $(seq 1 30); do
  if curl -fsS --max-time 3 "http://127.0.0.1:$APP_PORT/health" >/dev/null 2>&1; then ok=1; break; fi
  sleep 1
done
[ "$ok" -eq 1 ] || { journalctl -u millionerzy -n 30 --no-pager; die "Aplikacja nie odpowiada na /health."; }
echo "   aplikacja: OK ($(curl -fsS "http://127.0.0.1:$APP_PORT/health"))"
if [ "$MODE" = https ]; then
  ss -H -ltn "sport = :$HTTPS_PORT" | grep -q . && echo "   Caddy nasłuchuje na porcie $HTTPS_PORT" || die "Caddy nie nasłuchuje na $HTTPS_PORT (journalctl -u caddy-million)."
else
  ss -H -ltn "sport = :$HTTPS_PORT" | grep -q . && echo "   gra nasłuchuje na porcie $HTTPS_PORT (http, bez certyfikatu)" || die "Gra nie nasłuchuje na $HTTPS_PORT."
fi

# Hasło organizatora: zapisz do pliku i usuń z konfiguracji, żeby nie leżało w niej na stałe.
if [ "$FIRST_RUN" -eq 1 ]; then
  acct=0
  for _ in $(seq 1 20); do
    if journalctl -u millionerzy.service -o cat --no-pager 2>/dev/null | grep -q "Założono konto organizatora"; then acct=1; break; fi
    sleep 1
  done
  if [ "$acct" -eq 1 ]; then
    sed -i '/^ADMIN_PASSWORD=/d' "$APP_ENV"
    echo "   konto organizatora założone"
  else
    echo "   UWAGA: nie widzę potwierdzenia założenia konta organizatora – sprawdź: journalctl -u millionerzy -n 30"
  fi
fi

CERT_OK=0
if [ "$MODE" = https ] && [ "$SKIP_CERT_WAIT" != 1 ]; then
  echo "   czekam na certyfikat Let's Encrypt (DNS-01, do 6 min)…"
  for _ in $(seq 1 72); do
    if curl -fsS --max-time 5 --resolve "$MILLION_HOST:$HTTPS_PORT:127.0.0.1" "https://$MILLION_HOST:$HTTPS_PORT/health" >/dev/null 2>&1; then CERT_OK=1; break; fi
    sleep 5
  done
  if [ "$CERT_OK" -eq 1 ]; then echo "   HTTPS: OK – certyfikat wystawiony"; else
    echo "   UWAGA: certyfikatu jeszcze nie ma. Caddy ponawia próby sam. Log: journalctl -u caddy-million -n 50 --no-pager"
  fi
fi

IP_LOCAL="$(hostname -I | awk '{print $1}')"
cat <<EOF

============================================================
GOTOWE
============================================================
Adres gry:        $PUBLIC_URL
Panel organizatora: $PUBLIC_URL/admin
$( [ "$FIRST_RUN" -eq 1 ] && printf 'Login / hasło:    %s / %s   (zapisane w /root/million-admin.txt)' "$ADMIN_LOGIN" "$ADMIN_PASSWORD" || echo 'Konto organizatora: bez zmian (istniejąca baza).')

NA ROUTERZE przekieruj port TCP $HTTPS_PORT (zewnętrzny) -> $IP_LOCAL:$HTTPS_PORT (ten kontener).
Port 80 i UDP nie są potrzebne.
$( [ "$MODE" = http ] && echo "Tryb http: bez certyfikatu, login organizatora idzie niezaszyfrowany. Na HTTPS: MODE=https bash <(curl -fsSL https://raw.githubusercontent.com/Rezurmas/milionerzy-kommand/main/install.sh)" )

Przydatne polecenia (w kontenerze):
  million-status                         # podsumowanie
  journalctl -u millionerzy -f           # log gry
  journalctl -u caddy-million -f         # log HTTPS / certyfikatu (tryb https)
  journalctl -u million-ddns -n 20       # log aktualizacji IP w Porkbun
  million-update                         # aktualizacja gry z GitHuba
  million-passwd admin nowehaslo123      # zmiana hasła organizatora
Kopie bazy: $DATA_DIR/backups (codziennie 03:15, 14 dni).
EOF
