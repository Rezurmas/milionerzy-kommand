# Instalacja na Proxmoxie jedną komendą

Efekt: gra działa pod `million.TWOJA-DOMENA:PORT` (domena, port i tryb wybierasz w kreatorze).

## Dwa tryby
| Tryb | Adres | Jak działa | Kiedy |
|---|---|---|---|
| `http` (domyślny w kreatorze) | `http://million.domena:8080` | gra słucha wprost na porcie, router przekierowuje port, **bez Caddy i bez certyfikatu** (tak jak strony `foto` i `mc`) | prosto i bez kombinowania; login organizatora idzie niezaszyfrowany, a projektor/tablet mogą się wygaszać (blokada ekranu wymaga HTTPS) |
| `https` | `https://million.domena:8443` | Caddy + certyfikat Let's Encrypt przez DNS-01 w Porkbun | bezpieczniej; wymaga, żeby wystawienie certyfikatu przez API Porkbun się udało |

Zmiana trybu w dowolnym momencie (zachowuje dane i hasło): `MODE=http bash <(curl -fsSL …/install.sh)` albo `MODE=https …`.
Rekord A w Porkbun sam podąża za Twoim publicznym IP, a całość wstaje po restarcie serwera, routera albo kontenera.

## Jak to działa
- Kontener LXC (Debian 13, nieuprzywilejowany) → Node.js 22 + gra (słucha tylko na `127.0.0.1`) + Caddy na jednym porcie HTTPS.
- Tryb `https`: certyfikat przez **DNS-01 w Porkbun** (Caddy z wtyczką `porkbun`), więc **porty 80 i 443 nie są potrzebne**. Wystarczy jeden wolny port TCP (domyślnie 8443). Tryb `http` nie używa Caddy w ogóle.
- **DDNS**: `million-ddns` co 5 minut pyta Porkbun, jakie jest Twoje publiczne IPv4, porównuje je z rekordem A w Porkbun i **zmienia rekord tylko wtedy, gdy się różnią**.
  Po restarcie routera (nowe IP od operatora) rekord poprawia się sam w ciągu 5 minut, a po starcie kontenera po około 20 sekundach.
- Pierwsza instalacja **nie nadpisze** istniejącego rekordu o tej nazwie z innym adresem (chroni np. `foto`/`mc`). Wymusisz to przez `FORCE_DNS=1`.

## Co przygotować (raz)
1. **Porkbun**: klucze API (`pk1_…` i `sk1_…`, Account → API Access) i włączony **API Access** dla domeny (Domain Management → Details → API ACCESS).
   Najlepiej klucz ograniczony do tej jednej domeny, z uprawnieniem tylko `dns`.
2. **Router**: po instalacji przekieruj **TCP wybrany port → IP kontenera** (to samo na zewnątrz i w środku). Ustaw rezerwację DHCP dla kontenera.

## Krok 1 – kontener (na hoście Proxmox, jako root)
```bash
bash <(curl -fsSL https://raw.githubusercontent.com/Rezurmas/milionerzy-kommand/main/deploy/proxmox-create-ct.sh)
```
Pobiera szablon Debian 13, bierze wolny CTID, tworzy kontener (1 vCPU, 1 GB RAM, 6 GB dysku, `onboot=1`), instaluje w nim `curl` i `git`
i dodaje watchdog hosta (co 5 minut startuje kontener, jeśli nie działa). Na końcu wypisze CTID i IP.

Opcje (zmienne przed poleceniem):
```bash
CTID=130 CT_IP=192.168.1.50/24 CT_GW=192.168.1.1 DISK_GB=8 bash <(curl -fsSL …/proxmox-create-ct.sh)
```
Inne: `ROOTFS_STORAGE`, `BRIDGE`, `MEMORY`, `CORES`, `WATCHDOG=0`.

Wolisz własny kontener? Wystarczy świeży Debian 13 z `apt update && apt install -y curl git`, a potem krok 2.

## Krok 2 – instalator (w kontenerze, jako root)
```bash
pct enter CTID
```
```bash
bash <(curl -fsSL https://raw.githubusercontent.com/Rezurmas/milionerzy-kommand/main/install.sh)
```
Kreator pyta (Enter = wartość w `[nawiasie]`):

| Pytanie | Domyślnie |
|---|---|
| Domena główna (zarządzana w Porkbun) | `kleszyk.xyz` |
| Subdomena gry | `million` |
| Tryb: `http` lub `https` | `http` |
| Porkbun API key / secret key (secret jest ukryty; od razu sprawdzane w Porkbun, przy błędzie pyta ponownie) | – |
| Port gry (sprawdza, czy wolny; to ten przekierujesz na routerze) | pierwszy wolny od `8080` (http) / `8443` (https) |
| Login i hasło organizatora (Enter przy haśle = losowe) | `admin` |

Na końcu pokazuje podsumowanie i pyta „Zainstalować? [T/n]”. Potem robi 8 kroków: pakiety → konfiguracja → pierwsza aktualizacja DNS → Node 22 → kod gry → Caddy → usługi systemd → sprawdzenie.
Wypisze adres, login i hasło (zapisane też w `/root/million-admin.txt`) oraz port do przekierowania.

Bez pytań (np. z automatu):
```bash
YES=1 DOMAIN_ROOT=kleszyk.xyz SUBDOMAIN=million HTTPS_PORT=8443 PORKBUN_API_KEY=pk1_… PORKBUN_API_SECRET_KEY=sk1_… bash <(curl -fsSL …/install.sh)
```
Ponowne uruchomienie jest bezpieczne: zachowuje ustawienia, klucze i bazę, a kod gry aktualizuje z GitHuba.

## Krok 3 – router i sprawdzenie
Przekieruj **TCP port → IP_KONTENERA:port**. Port 80 i UDP nie są potrzebne. Potem w kontenerze:
```bash
million-status
```
i w przeglądarce `https://million.TWOJA-DOMENA:PORT/admin`. Telefony uczniów: `/play`, projektor: `/screen`, tablet: `/seat`.
Pierwszy certyfikat potrafi trwać 1–3 minuty: `journalctl -u caddy-million -f`.

## Co jest automatyczne
| Sytuacja | Co się dzieje |
|---|---|
| Restart serwera Proxmox | kontener startuje (`onboot=1`), wstają `millionerzy` i `caddy-million`, DDNS po ~20 s |
| Restart routera / zmiana publicznego IP | w ≤5 min rekord A w Porkbun zostaje poprawiony |
| Kontener padł lub wyłączył się | watchdog hosta startuje go w ≤5 min (`/etc/cron.d/millionerzy-watchdog`) |
| Proces gry padł | systemd restartuje po 3 s |
| Gra się zawiesiła (brak odpowiedzi na `/health`) | `million-health` restartuje po ~3 min |
| Baza | kopia codziennie 03:15 w `/var/lib/millionerzy/data/backups`, 14 dni |

## Polecenia w kontenerze
```bash
million-status                       # podsumowanie
million-ddns                         # wymuś sprawdzenie i aktualizację DNS teraz
million-update                       # aktualizacja gry z GitHuba
million-passwd admin NoweHaslo12345  # zmiana hasła organizatora
journalctl -u millionerzy -f         # log gry
journalctl -u caddy-million -n 50    # log HTTPS / certyfikatu
journalctl -u million-ddns -n 20     # log aktualizacji IP
```

## Gdy coś nie działa
| Objaw | Co zrobić |
|---|---|
| „Porkbun odrzucił klucze” | zła para kluczy albo wyłączony API Access dla domeny |
| „rekord A … już istnieje i wskazuje inny adres” | zabezpieczenie przed nadpisaniem; sprawdź subdomenę, a jeśli to ten rekord: `FORCE_DNS=1 bash <(curl …/install.sh)` |
| Certyfikat się nie wystawia (`timed out waiting for record to fully propagate`) | przełącz na tryb http: `MODE=http bash <(curl …/install.sh)`; albo sprawdź w logu `journalctl -u caddy-million` |
| Strona nie otwiera się z zewnątrz | przekierowanie portu na routerze; `million-status`; czy dostawca nie stosuje CGNAT (IP z Porkbun ≠ IP na routerze) |
| `HTTPS lokal: … tlsv1 alert internal error` | certyfikat jeszcze niewystawiony: `journalctl -u caddy-million -n 50` (tylko tryb https) |
| Po wejściu na gołe IP strony routera „Rejected request from RFC1918 IP…” | to router, nie gra; wchodź przez nazwę i port, np. `http://million.domena:8080`, a z zewnątrz testuj z telefonu na danych komórkowych (brak NAT loopback) |
| Kontener zatrzymany celowo wstaje po ≤5 min | to watchdog hosta; na czas prac: `rm /etc/cron.d/millionerzy-watchdog` |

## Usunięcie
Na hoście Proxmox: `rm -f /etc/cron.d/millionerzy-watchdog && pct stop CTID && pct destroy CTID`. Rekord w Porkbun usuń ręcznie.

## Bezpieczeństwo
- Klucze Porkbun leżą tylko w kontenerze: `/etc/millionerzy/million.env` (chmod 600, root); nie trafiają do argumentów procesów ani do repo.
- Node.js jest pobierany z nodejs.org z weryfikacją SHA-256. Caddy z wtyczką Porkbun pochodzi z oficjalnego serwisu `caddyserver.com/api/download` (bez sumy kontrolnej).
  Ta binarka dostaje klucze DNS, więc to świadomie przyjęte zaufanie.
- Zawsze czytaj skrypt przed uruchomieniem z internetu: `curl -fsSL …/install.sh | less`.
- Gra słucha tylko na `127.0.0.1`; z zewnątrz widać wyłącznie Caddy na jednym porcie HTTPS.

## Testy instalatora
`deploy/test/test-install.sh` uruchamia instalator w Debianie trixie z systemd (Docker) przeciw atrapie API Porkbun
i sprawdza: kreator, DDNS (utworzenie / bez zmian / zmiana IP / zły klucz / ochrona istniejącego rekordu), logowanie, autostart.
