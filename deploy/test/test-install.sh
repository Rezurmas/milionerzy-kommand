#!/usr/bin/env bash
# Test instalatora: Debian 13 (trixie) z systemd w Dockerze + atrapa API Porkbun (bez prawdziwych kluczy i DNS).
# Wymaga: docker, node (do atrapy), git. Uruchom z dowolnego miejsca:  bash deploy/test/test-install.sh
# Testuje ZACOMMITOWANY stan repo (klonuje go w kontenerze). Internet jest potrzebny (apt, nodejs.org, caddyserver.com).
set -uo pipefail
export MSYS_NO_PATHCONV=1
HERE="$(cd "$(dirname "$0")" && { pwd -W 2>/dev/null || pwd; })"; REPO="$(cd "$HERE/../.." && { pwd -W 2>/dev/null || pwd; })"   # pwd -W: ścieżki w stylu C:/ dla Dockera na Windows
IMG=million-test-trixie; CT=million-t1; MOCK_PORT=${MOCK_PORT:-18080}
PASS=0; FAIL=0
ok()   { echo "  PASS  $*"; PASS=$((PASS+1)); }
bad()  { echo "  FAIL  $*"; FAIL=$((FAIL+1)); }
chk()  { local d="$1"; shift; if "$@" >/dev/null 2>&1; then ok "$d"; else bad "$d"; fi; }
dx()   { docker exec "$CT" "$@"; }
state(){ curl -s "http://localhost:$MOCK_PORT/__state"; }
setip(){ curl -s "http://localhost:$MOCK_PORT/__setip?ip=$1" >/dev/null; }
cleanup() { docker rm -f "$CT" >/dev/null 2>&1; [ -n "${MOCK_PID:-}" ] && kill "$MOCK_PID" 2>/dev/null; true; }
trap cleanup EXIT

echo "== przygotowanie =="
git -C "$REPO" diff --quiet && git -C "$REPO" diff --cached --quiet || echo "  UWAGA: niezacommitowane zmiany nie są testowane (kontener klonuje HEAD)"
docker build -q -f "$HERE/Dockerfile.systemd" -t "$IMG" "$HERE" >/dev/null || { echo "build obrazu nie powiódł się"; exit 2; }
node "$HERE/mock-porkbun.js" "$MOCK_PORT" >/dev/null 2>&1 & MOCK_PID=$!
sleep 1; curl -s "http://localhost:$MOCK_PORT/__reset" | grep -q reset || { echo "atrapa Porkbun na porcie $MOCK_PORT nie odpowiada na /__reset (zajęty port przez inny proces?)"; exit 2; }
docker rm -f "$CT" >/dev/null 2>&1
docker run -d --name "$CT" --privileged --cgroupns=host --add-host=host.docker.internal:host-gateway "$IMG" >/dev/null
sleep 6
docker cp "$REPO/." "$CT:/src"
# zajęty port 8443 (socat) – kreator ma to wykryć
dx bash -c 'DEBIAN_FRONTEND=noninteractive apt-get update -qq && apt-get install -y -qq socat git >/dev/null && (nohup socat TCP-LISTEN:8443,fork,reuseaddr - >/dev/null 2>&1 &) ; sleep 1'
dx git config --global --add safe.directory '*'
dx bash -c 'cd /src && git reset -q --hard HEAD'   # tylko zacommitowany stan

# Odpowiedzi wysyłane DOPIERO po pojawieniu się pytania (apt czyści bufor terminala, więc podanie z góry by zginęło).
feed() { local marker="$1" log="$2"; shift 2
  until grep -q "$marker" "$log" 2>/dev/null; do sleep 1; done
  for l in "$@"; do printf '%s\n' "$l"; sleep 2; done; }
: > /tmp/million-t1.log
API_ENV=(-e "PORKBUN_API_BASE=http://host.docker.internal:$MOCK_PORT/api/json/v3" -e SKIP_CERT_WAIT=1 -e REPO_URL=/src -e REPO_BRANCH=main)

echo "== 1. kreator: złe klucze, zajęty port 8443, domyślne wartości =="
# odpowiedzi: domena, subdomena, złe klucze, dobre klucze, port zajęty 8443 -> domyślny, login, hasło, potwierdzenie
feed "Domena główna" /tmp/million-t1.log '' '' badkey badsecret pk1_test sk1_test https 8443 '' '' '' '' \
  | docker exec -i "${API_ENV[@]}" "$CT" script -qec 'bash /src/install.sh' /dev/null > /tmp/million-t1.log 2>&1
RC=$?
chk "instalator zakończył się kodem 0 (rc=$RC)" test "$RC" -eq 0
grep -q "Porkbun odrzucił klucze" /tmp/million-t1.log && ok "złe klucze odrzucone w kreatorze" || bad "złe klucze nie zostały odrzucone"
grep -q "Port 8443 jest zajęty" /tmp/million-t1.log && ok "zajęty port wykryty" || bad "zajęty port nie wykryty"
grep -q "8444" /tmp/million-t1.log && ok "zaproponowany następny wolny port 8444" || bad "brak propozycji 8444"
chk "caddy słucha na 8444"            dx bash -c 'ss -H -ltnp "sport = :8444" | grep -q caddy-million'
chk "app tylko na 127.0.0.1:3000"     dx bash -c 'ss -H -ltn "sport = :3000" | grep -q "127.0.0.1:3000"'
chk "brak nasłuchu na porcie 80"      dx bash -c '! ss -H -ltn "sport = :80" | grep -q .'
for u in millionerzy caddy-million million-ddns.timer million-health.timer million-backup.timer; do chk "usługa $u aktywna" dx systemctl is-active --quiet "$u"; done
chk "plik hasła organizatora (0600)"  dx bash -c '[ "$(stat -c %a /root/million-admin.txt)" = 600 ]'
chk "klucze tylko w pliku 0600"       dx bash -c '[ "$(stat -c %a /etc/millionerzy/million.env)" = 600 ]'
chk "w app.env nie ma hasła"          dx bash -c '! grep -q ADMIN_PASSWORD /etc/millionerzy/app.env'

echo "== 2. DDNS =="
state | grep -q '"content":"203.0.113.7"' && ok "rekord A utworzony z IP 203.0.113.7" || bad "rekord A nie utworzony: $(state)"
dx million-ddns | grep -q "bez zmian" && ok "bez zmian gdy IP takie samo" || bad "ddns bez zmian nie działa"
setip 198.51.100.9; dx million-ddns >/dev/null
state | grep -q '"content":"198.51.100.9"' && ok "zmiana IP -> rekord zaktualizowany" || bad "rekord nie zaktualizowany"
dx bash -c "sed 's/sk1_test/sk1_zly/' /etc/millionerzy/million.env > /tmp/bad.env; MILLION_ENV=/tmp/bad.env million-ddns" >/dev/null 2>&1 && bad "złe klucze nie dały błędu" || ok "złe klucze -> błąd (kod != 0)"
dx bash -c 'for i in $(seq 1 40); do million-ddns >/dev/null & for f in /proc/[0-9]*/cmdline; do c=$(tr "\0" " " <"$f" 2>/dev/null); case "$c" in *sk1_"test"*) case "$c" in *"for f in"*) ;; *) echo LEAK;; esac;; esac; done; done; wait' 2>/dev/null | grep -q LEAK && bad "klucz widoczny w argumentach procesu" || ok "klucze nie są widoczne w argumentach procesów"

echo "== 3. gra =="
PW="$(dx sed -n 's/^Hasło:  //p' /root/million-admin.txt)"
H=(-H "Origin: https://million.kleszyk.xyz:8444" -H "Host: million.kleszyk.xyz:8444" -H "X-Forwarded-Proto: https" -H "Content-Type: application/json")
CODE="$(dx curl -s -o /dev/null -w '%{http_code}' "${H[@]}" -d "{\"login\":\"admin\",\"password\":\"$PW\"}" http://127.0.0.1:3000/api/login)"
[ "$CODE" = 200 ] && ok "logowanie organizatora (200)" || bad "logowanie: HTTP $CODE"
CODE="$(dx curl -s -o /dev/null -w '%{http_code}' "${H[@]}" -d '{"login":"admin","password":"zlezle12345"}' http://127.0.0.1:3000/api/login)"
[ "$CODE" = 401 ] && ok "złe hasło odrzucone (401)" || bad "złe hasło: HTTP $CODE"
chk "/health odpowiada" dx curl -fsS http://127.0.0.1:3000/health

echo "== 4. odporność =="
dx bash -c 'kill -9 $(systemctl show -p MainPID --value millionerzy)'; sleep 5
chk "po kill -9 gra wstaje sama" dx curl -fsS http://127.0.0.1:3000/health
dx bash -c 'kill -STOP $(systemctl show -p MainPID --value millionerzy); for i in 1 2 3; do million-health; done'; sleep 5
chk "zawieszona gra restartowana przez health-check" dx curl -fsS --max-time 5 http://127.0.0.1:3000/health
docker restart "$CT" >/dev/null; sleep 40
for u in millionerzy caddy-million million-ddns.timer; do chk "po restarcie kontenera: $u" dx systemctl is-active --quiet "$u"; done
chk "po restarcie kontenera: /health" dx curl -fsS http://127.0.0.1:3000/health

echo "== 5. ponowne uruchomienie (zachowuje ustawienia i hasło) =="
BEFORE="$(dx cat /root/million-admin.txt)"
: > /tmp/million-t2.log
feed "Zainstalować" /tmp/million-t2.log '' | docker exec -i "${API_ENV[@]}" "$CT" script -qec 'bash /src/install.sh' /dev/null > /tmp/million-t2.log 2>&1
chk "ponowny przebieg kończy się kodem 0" test $? -eq 0
[ "$BEFORE" = "$(dx cat /root/million-admin.txt)" ] && ok "hasło organizatora bez zmian" || bad "hasło organizatora zmienione"
chk "ten sam port 8444 po ponownym uruchomieniu" dx bash -c 'ss -H -ltnp "sport = :8444" | grep -q caddy-million'

echo "== 6. przełączenie na tryb HTTP (jak foto/mc, bez Caddy) =="
docker exec "${API_ENV[@]}" -e MODE=http -e HTTPS_PORT=8080 -e YES=1 "$CT" bash /src/install.sh > /tmp/million-t3.log 2>&1
chk "przełączenie na http kończy się kodem 0" test $? -eq 0
chk "caddy-million wyłączony"                dx bash -c '! systemctl is-active --quiet caddy-million'
chk "caddy-million nie startuje po restarcie" dx bash -c '! systemctl is-enabled --quiet caddy-million'
chk "gra słucha na 0.0.0.0:8080"              dx bash -c 'ss -H -ltnp "sport = :8080" | grep -q "0.0.0.0:8080.*node"'
chk "port 8444 (dawny caddy) zwolniony"       dx bash -c '! ss -H -ltn "sport = :8444" | grep -q .'
chk "/health po http na porcie publicznym"    dx curl -fsS http://127.0.0.1:8080/health
chk "PUBLIC_URL w app.env to http"            dx grep -q '^PUBLIC_URL=http://million.kleszyk.xyz:8080$' /etc/millionerzy/app.env
chk "SECURE_COOKIES=0 w trybie http"          dx grep -q '^SECURE_COOKIES=0$' /etc/millionerzy/app.env
HH=(-H "Origin: http://million.kleszyk.xyz:8080" -H "Host: million.kleszyk.xyz:8080" -H "Content-Type: application/json")
HDR="$(dx curl -s -i "${HH[@]}" -d "{\"login\":\"admin\",\"password\":\"$PW\"}" http://127.0.0.1:8080/api/login)"
echo "$HDR" | head -1 | grep -q " 200" && ok "logowanie po http (200)" || bad "logowanie po http: $(echo "$HDR" | head -1)"
echo "$HDR" | grep -i '^set-cookie' | grep -qi secure && bad "ciasteczko ma flagę Secure w trybie http" || ok "ciasteczko bez flagi Secure (działa po http)"
ST="$(dx million-status 2>&1)"; echo "$ST" | grep -q "Tryb:" && ok "million-status rozpoznaje tryb http" || bad "million-status nie rozpoznał trybu: $ST"
dx bash -c 'kill -9 $(systemctl show -p MainPID --value millionerzy)'; sleep 5
chk "tryb http: po kill -9 gra wstaje sama"   dx curl -fsS http://127.0.0.1:8080/health
echo "== 7. i z powrotem na HTTPS =="
docker exec "${API_ENV[@]}" -e MODE=https -e HTTPS_PORT=8443 -e YES=1 "$CT" bash /src/install.sh > /tmp/million-t4.log 2>&1
chk "powrót na https kończy się kodem 0"      test $? -eq 0
chk "caddy-million znów aktywny"              dx systemctl is-active --quiet caddy-million
chk "app znów tylko na 127.0.0.1"             dx bash -c 'ss -H -ltn | grep -q "127.0.0.1:" && ! ss -H -ltn "sport = :8080" | grep -q "0.0.0.0:8080"'
chk "Caddyfile ma dłuższe czekanie na propagację" dx grep -q 'propagation_timeout 10m' /etc/caddy-million/Caddyfile

echo
echo "WYNIK: $PASS ok, $FAIL błędów"
[ "$FAIL" -eq 0 ]
