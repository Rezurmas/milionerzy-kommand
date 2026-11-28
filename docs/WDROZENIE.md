# Wdrożenie na serwer pod własną domeną

Efekt: gra działa pod adresem `https://milion.twojadomena.pl` z każdego telefonu i z każdej sieci (szkolnej, komórkowej), z kłódką HTTPS. Certyfikat pobiera i odnawia sam serwer Caddy.

## 1. Czego potrzebujesz
- **Serwer VPS** z Linuksem (Ubuntu 22.04/24.04 lub Debian 12) i publicznym adresem IPv4. Wystarczy 1 vCPU i 1 GB RAM.
- **Domena** (np. `twojadomena.pl`) z dostępem do panelu DNS u dostawcy. Grę najlepiej postawić na subdomenie, np. `milion.twojadomena.pl`.
- Otwarte porty **80** i **443** (TCP; 443 także UDP dla HTTP/3).

> Nazwa domeny nie powinna zawierać słowa „milionerzy” (zastrzeżona nazwa programu TV).

## 2. Podpięcie domeny (DNS)
1. Sprawdź adres IP serwera (w panelu dostawcy VPS albo na serwerze: `curl -4 ifconfig.me`).
2. Zaloguj się do panelu domeny i otwórz **Strefa DNS / Rekordy DNS / Zarządzanie DNS**. Nazwa zależy od dostawcy:
   - OVH: Web Cloud → Domeny → *twoja domena* → Strefa DNS → Dodaj rekord,
   - home.pl: Domeny → *twoja domena* → Zarządzaj strefą DNS,
   - nazwa.pl: Panel → Domeny → Ustawienia DNS → Rekordy,
   - Cloudflare: *domena* → DNS → Records → Add record (chmurka **szara**, „DNS only”, przynajmniej do pierwszego uruchomienia).
3. Dodaj rekord:

   | Typ | Nazwa (host) | Wartość | TTL |
   |---|---|---|---|
   | A | `milion` | adres IPv4 serwera, np. `203.0.113.10` | 3600 lub domyślny |
   | AAAA (opcjonalnie, tylko jeśli serwer ma IPv6) | `milion` | adres IPv6 serwera | domyślny |

   Żeby gra była pod samą domeną (`twojadomena.pl`), w polu „Nazwa” wpisz `@` albo zostaw je puste, a w `.env` ustaw `DOMAIN=twojadomena.pl`.
4. Poczekaj kilka minut (czasem do kilku godzin) i sprawdź na dowolnym komputerze:
   ```bash
   nslookup milion.twojadomena.pl
   ```
   Wynik musi pokazać adres serwera. Bez tego Caddy nie dostanie certyfikatu.

## 3. Przygotowanie serwera (jednorazowo)
Zaloguj się na serwer (`ssh root@203.0.113.10`) i zainstaluj Dockera:
```bash
curl -fsSL https://get.docker.com | sh
```
```bash
docker compose version
```
Jeśli działa zapora `ufw`, otwórz porty:
```bash
ufw allow 80/tcp && ufw allow 443/tcp && ufw allow 443/udp
```
U części dostawców (np. w chmurach) porty otwiera się też w panelu („Security group” / „Firewall”).

## 4. Instalacja gry
```bash
git clone https://github.com/joakto-bot/milionerzy-game.git /opt/droga-do-miliona
```
```bash
cd /opt/droga-do-miliona && cp .env.example .env
```
```bash
nano .env
```
Uzupełnij:
```ini
DOMAIN=milion.twojadomena.pl
ADMIN_LOGIN=admin
ADMIN_PASSWORD=dlugie-silne-haslo
```
Zapisz (Ctrl+O, Enter, Ctrl+X) i uruchom:
```bash
docker compose up -d --build
```
```bash
docker compose logs -f
```
Poczekaj na `Droga do Miliona działa: https://milion.twojadomena.pl` (Ctrl+C kończy podgląd logów, gra działa dalej).

Sprawdź w przeglądarce:
- `https://milion.twojadomena.pl/health` → `{"ok":true,...}` i kłódka,
- `https://milion.twojadomena.pl/admin` → logowanie organizatora.

Konto organizatora zakłada się samo z `ADMIN_LOGIN` / `ADMIN_PASSWORD` przy pierwszym starcie. Zmiana hasła lub drugie konto:
```bash
docker compose exec app node --disable-warning=ExperimentalWarning scripts/create-admin.js admin noweHaslo123
```

## 5. Własne logo i tło na serwerze
Katalog `public/assets` z repozytorium jest podłączony do kontenera. Skopiuj plik z komputera na serwer:
```bash
scp logo.png root@203.0.113.10:/opt/droga-do-miliona/public/assets/logo.png
```
i odśwież strony (Ctrl+F5). Wymiary logo: [README, rozdz. 3](../README.md#3-własne-logo-i-tło).

## 6. Aktualizacja
```bash
cd /opt/droga-do-miliona && git pull && docker compose up -d --build
```
Gry w toku są zapisywane w bazie i wznawiane po restarcie, ale lepiej nie aktualizować w trakcie lekcji.

## 7. Kopie zapasowe
Baza to jeden plik w wolumenie `app_data` (`/data/app.db` w kontenerze). Codzienna kopia (cron):
```bash
crontab -e
```
Dopisz linię:
```
15 3 * * * cd /opt/droga-do-miliona && ./scripts/backup.sh >> backup.log 2>&1
```
Kopie trafiają do `/data/backups/` (14 dni). Skopiowanie poza kontener:
```bash
docker compose cp app:/data/backups ./backups
```

## 8. Monitoring
Dodaj `https://milion.twojadomena.pl/health` do dowolnego darmowego monitora dostępności z powiadomieniem e-mail. Przed lekcją otwórz `/health` i `/play`.

## 9. Gdy domena nie działa
| Objaw | Przyczyna i rozwiązanie |
|---|---|
| `nslookup` nie zwraca adresu serwera | rekord A jeszcze się nie rozszedł albo ma literówkę w nazwie; sprawdź panel DNS |
| W logach Caddy `challenge failed` / brak certyfikatu | port 80 zamknięty w zaporze lub w panelu dostawcy; DNS wskazuje inny adres; w Cloudflare wyłącz proxy (szara chmurka) |
| Strona działa, ale QR prowadzi na `localhost` | w `.env` brakuje `DOMAIN`, popraw i uruchom `docker compose up -d` |
| Przeglądarka ostrzega o certyfikacie | poczekaj minutę po pierwszym starcie; sprawdź `docker compose logs caddy` |

## 10. Plan B: bez internetu w szkole
Na laptopie z Dockerem, w tej samej sieci co urządzenia:
```bash
LAN_IP=192.168.1.23 ADMIN_PASSWORD=mojehaslo123 docker compose -f compose.local.yml up -d --build
```
Adresy: `http://192.168.1.23:3000/admin`, `/screen`, `/seat`, `/play`. QR pokazuje adres z `LAN_IP`. Zestawy pytań trzeba przenieść ręcznie: eksport JSON na serwerze → import na laptopie.

Bez Dockera (Node 22.13+): patrz [README, sposób B](../README.md#b-laptop-w-sieci-szkolnej-bez-internetu).

## 11. Zmienne środowiskowe
| Zmienna | Domyślnie | Opis |
|---|---|---|
| `DOMAIN` | – | domena dla Caddy i `compose.yml` |
| `PUBLIC_URL` | `http://localhost:3000` | adres w QR i linkach (w `compose.yml` ustawiany z `DOMAIN`) |
| `PORT` | `3000` | port aplikacji |
| `DATA_DIR` | `./data` | katalog bazy i kopii |
| `ADMIN_LOGIN`, `ADMIN_PASSWORD` | – | konto zakładane przy starcie, jeśli nie istnieje |
| `SECURE_COOKIES` | wg `PUBLIC_URL` | ciasteczko tylko przez HTTPS |
| `TRUST_PROXY` | `0` (w `compose.yml`: `1`) | ufaj nagłówkom proxy (Caddy) przy ustalaniu IP klienta; bez proxy zostaw `0` |
| `SESSION_DAYS` | `14` | ważność logowania organizatora |
| `GAME_IDLE_HOURS` | `12` | po tylu godzinach bezczynności gra kończy się sama |
