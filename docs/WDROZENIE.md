# Wdrożenie na serwer pod własną domeną

## 1. Czego potrzebujesz
- Serwer VPS z Linuksem (1 vCPU, 1 GB RAM wystarczy), z publicznym adresem IP.
- Domena lub subdomena, np. `milion.twojadomena.pl`.
- Na serwerze: Docker z wtyczką Compose (`docker compose version`).
- Otwarte porty **80** i **443** (TCP, a 443 także UDP).

## 2. DNS
U dostawcy domeny dodaj rekord:

| Typ | Nazwa | Wartość |
|---|---|---|
| A | `milion` | adres IPv4 serwera |
| AAAA (opcjonalnie) | `milion` | adres IPv6 serwera |

Sprawdź: `dig +short milion.twojadomena.pl` zwraca adres serwera. Bez tego Caddy nie dostanie certyfikatu.

## 3. Instalacja
```sh
git clone https://github.com/joakto-bot/milionerzy-game.git /opt/droga-do-miliona
cd /opt/droga-do-miliona
cp .env.example .env
nano .env            # DOMAIN, ADMIN_LOGIN, ADMIN_PASSWORD (silne hasło!)
docker compose up -d --build
docker compose logs -f   # poczekaj na "Droga do Miliona działa"
```
Otwórz `https://milion.twojadomena.pl/health` – powinno być `{"ok":true,...}` i zielona kłódka.

Konto organizatora zakłada się samo z `ADMIN_LOGIN` / `ADMIN_PASSWORD` przy pierwszym starcie. Zmiana hasła lub drugie konto:
```sh
docker compose exec app node --disable-warning=ExperimentalWarning scripts/create-admin.js <login> <nowe-hasło>
```

## 4. Aktualizacja
```sh
cd /opt/droga-do-miliona
git pull
docker compose up -d --build
```
Gry w toku są zapisywane w bazie i wznawiane po restarcie, ale lepiej nie aktualizować w trakcie lekcji.

## 5. Kopie zapasowe
Baza to jeden plik w wolumenie `app_data` (`/data/app.db` w kontenerze). Codzienna kopia:
```sh
crontab -e
# dopisz:
15 3 * * * cd /opt/droga-do-miliona && ./scripts/backup.sh >> backup.log 2>&1
```
Kopie trafiają do `/data/backups/` (14 dni). Skopiowanie poza serwer:
```sh
docker compose cp app:/data/backups ./backups
```

## 6. Monitoring
Dodaj adres `https://milion.twojadomena.pl/health` do dowolnego darmowego monitora dostępności z powiadomieniem e-mail. Przed lekcją: otwórz `/health` i `/play`.

## 7. Plan B – bez internetu w szkole
Na laptopie z Dockerem, w tej samej sieci co urządzenia:
```sh
LAN_IP=192.168.1.23 ADMIN_PASSWORD=haslo docker compose -f compose.local.yml up -d --build
```
Adresy: `http://192.168.1.23:3000/admin`, `/screen`, `/seat`, `/play`. QR pokazuje adres z `LAN_IP`. Zestawy pytań trzeba wtedy zaimportować lokalnie (eksport JSON z serwera → import na laptopie).

Bez Dockera (Node 22.13+; na 22.5–22.12 zamiast `npm start` użyj `node --experimental-sqlite server/index.js`):
```sh
npm ci --omit=dev
PUBLIC_URL=http://192.168.1.23:3000 ADMIN_LOGIN=admin ADMIN_PASSWORD=haslo npm start
```

## 8. Zmienne środowiskowe
| Zmienna | Domyślnie | Opis |
|---|---|---|
| `DOMAIN` | – | tylko dla Caddy i `compose.yml` |
| `PUBLIC_URL` | `http://localhost:3000` | adres w QR i linkach (w `compose.yml` ustawiany z `DOMAIN`) |
| `PORT` | `3000` | port aplikacji |
| `DATA_DIR` | `./data` | katalog bazy i kopii |
| `ADMIN_LOGIN`, `ADMIN_PASSWORD` | – | konto zakładane przy starcie, jeśli nie istnieje |
| `SECURE_COOKIES` | wg `PUBLIC_URL` | ciasteczko tylko przez HTTPS |
| `TRUST_PROXY` | `0` (w `compose.yml`: `1`) | ufaj nagłówkom proxy (Caddy) przy ustalaniu IP klienta do limitów prób; bez proxy zostaw `0` |
| `SESSION_DAYS` | `14` | ważność logowania organizatora |
| `GAME_IDLE_HOURS` | `12` | po tylu godzinach bezczynności gra kończy się sama |
