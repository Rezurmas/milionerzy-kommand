#!/usr/bin/env bash
# Droga do Miliona – KROK 1: uruchom na HOŚCIE Proxmox (jako root), najlepiej jedną komendą:
#   bash <(curl -fsSL https://raw.githubusercontent.com/Rezurmas/milionerzy-kommand/main/deploy/proxmox-create-ct.sh)
# Tworzy kontener LXC z Debianem 13 (trixie), ustawia autostart i (opcjonalnie) watchdog na hoście.
#
# Zmienne (wszystkie opcjonalne), np.:  CTID=120 DISK_GB=8 CT_IP=192.168.1.50/24 CT_GW=192.168.1.1 bash proxmox-create-ct.sh
set -Eeuo pipefail
trap 'rc=$?; echo "BŁĄD: polecenie w linii $LINENO zakończyło się kodem $rc" >&2' ERR
die() { echo "BŁĄD: $*" >&2; exit 1; }

command -v pct >/dev/null || die "Nie widzę polecenia pct – uruchom ten skrypt na hoście Proxmox."
[ "$(id -u)" -eq 0 ] || die "Uruchom jako root."

CTID="${CTID:-$(pvesh get /cluster/nextid | tr -d '"')}"
CT_NAME="${CT_NAME:-millionerzy}"
BRIDGE="${BRIDGE:-vmbr0}"
CORES="${CORES:-1}"
MEMORY="${MEMORY:-1024}"
SWAP="${SWAP:-512}"
DISK_GB="${DISK_GB:-6}"
TEMPLATE_STORAGE="${TEMPLATE_STORAGE:-local}"
WATCHDOG="${WATCHDOG:-1}"          # 1 = co 5 min host sprawdza, czy kontener działa, i w razie czego go startuje
CT_IP="${CT_IP:-dhcp}"             # dhcp albo np. 192.168.1.50/24 (wtedy podaj też CT_GW)
CT_GW="${CT_GW:-}"

# Storage na dysk kontenera: najpierw local-lvm, potem pierwszy aktywny z obsługą rootdir.
if [ -z "${ROOTFS_STORAGE:-}" ]; then
  mapfile -t STORES < <(pvesm status --content rootdir | awk 'NR>1 && $3=="active" {print $1}')
  [ "${#STORES[@]}" -gt 0 ] || die "Brak aktywnego storage na dyski kontenerów (pvesm status --content rootdir)."
  ROOTFS_STORAGE="${STORES[0]}"
  for s in "${STORES[@]}"; do [ "$s" = "local-lvm" ] && ROOTFS_STORAGE="local-lvm"; done
fi

pct status "$CTID" >/dev/null 2>&1 && die "Kontener $CTID już istnieje. Podaj inny: CTID=… $0"

echo ">> Szablon Debian 13…"
pveam update >/dev/null
TEMPLATE="$(pveam available --section system | awk '$2 ~ /^debian-13-standard_/ {print $2}' | sort -V | tail -n1)"
[ -n "$TEMPLATE" ] || die "Nie znaleziono szablonu debian-13-standard (zaktualizuj Proxmox: apt update && apt full-upgrade)."
if ! pveam list "$TEMPLATE_STORAGE" | awk '{print $1}' | grep -q "/$TEMPLATE\$"; then
  pveam download "$TEMPLATE_STORAGE" "$TEMPLATE"
fi

NET="name=eth0,bridge=${BRIDGE},firewall=0"
if [ "$CT_IP" = "dhcp" ]; then
  NET="$NET,ip=dhcp"
else
  [ -n "$CT_GW" ] || die "Przy stałym adresie (CT_IP) podaj też bramę: CT_GW=…"
  NET="$NET,ip=${CT_IP},gw=${CT_GW}"
fi

echo ">> Tworzę kontener $CTID ($CT_NAME) na storage $ROOTFS_STORAGE…"
pct create "$CTID" "${TEMPLATE_STORAGE}:vztmpl/${TEMPLATE}" \
  --hostname "$CT_NAME" \
  --description "Droga do Miliona (gra) – Node.js + Caddy, HTTPS przez DNS-01 Porkbun" \
  --ostype debian \
  --cores "$CORES" --memory "$MEMORY" --swap "$SWAP" \
  --rootfs "${ROOTFS_STORAGE}:${DISK_GB}" \
  --net0 "$NET" \
  --unprivileged 1 --features nesting=1 \
  --onboot 1 --startup order=50,up=20

pct start "$CTID"

echo ">> Czekam na sieć w kontenerze…"
ok=0
for _ in $(seq 1 60); do
  if pct exec "$CTID" -- getent hosts deb.debian.org >/dev/null 2>&1; then ok=1; break; fi
  sleep 2
done
[ "$ok" -eq 1 ] || die "Kontener nie ma internetu/DNS (sprawdź bridge $BRIDGE, DHCP i DNS). Kontener $CTID zostawiam do diagnozy."

if [ "$WATCHDOG" = "1" ]; then
  cat > /etc/cron.d/millionerzy-watchdog <<CRON
# Co 5 minut: jeśli kontener $CTID nie działa, uruchom go. Wyłączenie: rm /etc/cron.d/millionerzy-watchdog
*/5 * * * * root /usr/sbin/pct status $CTID 2>/dev/null | grep -q running || /usr/sbin/pct start $CTID
CRON
  chmod 644 /etc/cron.d/millionerzy-watchdog
fi

# Wystarczą curl i git, żeby odpalić instalator jedną komendą (resztę instaluje on sam).
echo ">> Instaluję curl i git w kontenerze…"
pct exec "$CTID" -- bash -c 'apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends curl git ca-certificates >/dev/null'

IP="$(pct exec "$CTID" -- hostname -I 2>/dev/null | awk '{print $1}')"
cat <<MSG

============================================================
Kontener gotowy:  CTID=$CTID   nazwa=$CT_NAME   IP=${IP:-?}
============================================================
Ustaw na routerze STAŁY adres (rezerwację DHCP) dla ${IP:-tego IP}, bo na niego będzie przekierowany port.

KROK 2 – wejdź do kontenera i uruchom instalator jedną komendą:
  pct enter $CTID
  bash <(curl -fsSL https://raw.githubusercontent.com/Rezurmas/milionerzy-kommand/main/install.sh)
MSG
