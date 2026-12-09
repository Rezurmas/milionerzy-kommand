# Droga do Miliona

> **Instalacja na Proxmoxie jedną komendą** (kontener LXC, Debian 13, HTTPS przez Porkbun, automatyczna aktualizacja IP w DNS):
> w kontenerze, jako root, po `apt update && apt install -y curl git`:
> ```bash
> bash <(curl -fsSL https://raw.githubusercontent.com/Rezurmas/milionerzy-kommand/main/install.sh)
> ```
> Kreator zapyta o domenę, klucze API Porkbun, port i hasło organizatora. Szczegóły: **[docs/INSTALACJA-PROXMOX.md](docs/INSTALACJA-PROXMOX.md)**.
>
> *Kod gry pochodzi z repozytorium [joakto-bot/milionerzy-game](https://github.com/joakto-bot/milionerzy-game) (historia commitów zachowana). Dodane tu: `install.sh`, `deploy/`, `docs/INSTALACJA-PROXMOX.md`.*

Klasowy teleturniej z drabinką do miliona, kołami ratunkowymi i kwotami gwarantowanymi. Działa w przeglądarce: nie trzeba niczego instalować na telefonach ani tabletach.

| Kto | Urządzenie | Adres |
|---|---|---|
| Organizator (przygotowuje pytania, tworzy grę) | dowolny komputer | `/admin` |
| Prowadzący | własny laptop (nie widzi poprawnych odpowiedzi) | tajny link prowadzącego z `/admin` |
| Sala | komputer podłączony do projektora | `/screen` |
| Gracz na gorącym fotelu | tablet | `/seat` |
| Uczniowie (eliminacje, publiczność, typowanie) | telefony | `/play` albo kod QR z projektora |

Dokumentacja:
- **[Instrukcja prowadzenia lekcji](docs/INSTRUKCJA.md)**: przebieg gry krok po kroku, panel prowadzącego, zmiana zestawu między graczami.
- **[Wdrożenie na serwer z własną domeną](docs/WDROZENIE.md)**: VPS, DNS, HTTPS, kopie zapasowe, plan B bez internetu.
- Dla programistów: [plan](docs/techniczne/PLAN.md) · [protokół](docs/techniczne/PROTOKOL.md) · [styl](docs/techniczne/STYL.md) · [etapy](docs/techniczne/ETAPY.md).

---

## 1. Trzy sposoby uruchomienia

| Sposób | Kiedy | Czego potrzeba |
|---|---|---|
| **A. Na własnym komputerze** | próba, przygotowanie pytań | Node.js 22.13+ |
| **B. Laptop w sieci szkolnej** | lekcja bez serwera w internecie | Node.js albo Docker, wszystkie urządzenia w tej samej sieci Wi-Fi |
| **C. Serwer z domeną** | stały adres, HTTPS, działa z każdej sieci | VPS z Dockerem i domena ([docs/WDROZENIE.md](docs/WDROZENIE.md)) |

### A. Na własnym komputerze (najszybciej)
1. Zainstaluj **Node.js 22 LTS** (wersja 22.13 lub nowsza) ze strony nodejs.org. Sprawdź w terminalu:
   ```bash
   node -v
   ```
2. Pobierz projekt i zainstaluj zależności:
   ```bash
   git clone https://github.com/joakto-bot/milionerzy-game.git
   ```
   ```bash
   cd milionerzy-game
   ```
   ```bash
   npm ci
   ```
3. Uruchom (login i hasło organizatora wybierasz sam):
   - Linux / macOS:
     ```bash
     ADMIN_LOGIN=admin ADMIN_PASSWORD=mojehaslo123 npm start
     ```
   - Windows (PowerShell):
     ```powershell
     $env:ADMIN_LOGIN="admin"; $env:ADMIN_PASSWORD="mojehaslo123"; npm start
     ```
4. Otwórz `http://localhost:3000/admin` i zaloguj się. Przykładowy zestaw pytań jest od razu na liście.

Konto organizatora zakłada się przy pierwszym starcie. Później wystarczy samo `npm start`.

### B. Laptop w sieci szkolnej (bez internetu)
1. Sprawdź adres IP laptopa w sieci Wi-Fi:
   - Windows: `ipconfig` → „Adres IPv4”, np. `192.168.1.23`,
   - macOS: Ustawienia systemowe → Wi-Fi → Szczegóły → Adres IP,
   - Linux: `hostname -I`.
2. Uruchom serwer z tym adresem, żeby kod QR prowadził uczniów we właściwe miejsce:
   - Linux / macOS:
     ```bash
     PUBLIC_URL=http://192.168.1.23:3000 ADMIN_LOGIN=admin ADMIN_PASSWORD=mojehaslo123 npm start
     ```
   - Windows (PowerShell):
     ```powershell
     $env:PUBLIC_URL="http://192.168.1.23:3000"; $env:ADMIN_LOGIN="admin"; $env:ADMIN_PASSWORD="mojehaslo123"; npm start
     ```
   - albo Dockerem:
     ```bash
     LAN_IP=192.168.1.23 ADMIN_PASSWORD=mojehaslo123 docker compose -f compose.local.yml up -d --build
     ```
3. Przy pierwszym uruchomieniu Windows zapyta o zaporę: zezwól na dostęp w **sieci prywatnej**.
4. Na projektorze, tablecie i telefonach używaj adresu `http://192.168.1.23:3000/...`.

> Sieci szkolne często blokują ruch między urządzeniami (tzw. izolacja klientów). Jeśli telefony nie łączą się z laptopem, włącz hotspot w telefonie lub własny router i podłącz do niego wszystkie urządzenia.

### C. Serwer z własną domeną
Skrót (pełna instrukcja z DNS-em: [docs/WDROZENIE.md](docs/WDROZENIE.md)):
1. U dostawcy domeny dodaj rekord **A**: `milion` → adres IP serwera.
2. Na serwerze:
   ```bash
   git clone https://github.com/joakto-bot/milionerzy-game.git /opt/droga-do-miliona
   ```
   ```bash
   cd /opt/droga-do-miliona && cp .env.example .env && nano .env
   ```
   W `.env` wpisz `DOMAIN=milion.twojadomena.pl` i silne `ADMIN_PASSWORD`.
   ```bash
   docker compose up -d --build
   ```
3. Po minucie otwórz `https://milion.twojadomena.pl/admin`. Certyfikat HTTPS Caddy pobiera sam.

---

## 2. Lekcja w pięciu krokach
1. **Organizator** w `/admin` wybiera zestaw pytań, ustawia drabinkę i klika „Utwórz grę”. Dostaje PIN i **link prowadzącego**.
2. Na komputerze przy projektorze otwórz `/screen` i kliknij **„Pełny ekran i dźwięk”**. Na tablecie otwórz `/seat`. Oba pokażą kod parowania.
3. **Prowadzący** otwiera swój link na laptopie i wpisuje oba kody w polu **„1 Połącz urządzenie”**.
4. **Uczniowie** skanują kod QR z projektora i wpisują imię.
5. Prowadzący klika **„Start eliminacji”**, a potem prowadzi pytania przyciskiem podświetlonym na pomarańczowo (albo spacją). Po każdym graczu może **zmienić zestaw pytań** dla następnego.

Szczegóły i porady: [docs/INSTRUKCJA.md](docs/INSTRUKCJA.md).

---

## 3. Własne logo i tło
- **Logo:** wrzuć plik `public/assets/logo.png` (PNG ma pierwszeństwo przed tymczasowym `logo.svg`; działa też `logo.webp`). Wszystkie ekrany biorą je z jednego adresu `/assets/logo`.
- **Wymiary:** logo poziome **2200 × 680 px**, logo kwadratowe **680 × 680 px**, przezroczyste tło, bez ramki. Na projektorze logo stoi w tle pustego pola nad pytaniem (pole 1254 × 384 px sceny 1920×1080, logo do 1100 × 340 px, przezroczystość 18 %). Nakładki kół ratunkowych pojawiają się nad nim.
- **Tło:** dodaj `public/assets/tlo.jpg` (1920 × 1080 px) i w `public/shared/style.css` ustaw:
  ```css
  --bg-image: linear-gradient(rgba(5,8,36,.55), rgba(5,8,36,.55)), url('/assets/tlo.jpg');
  ```
- Na serwerze z Dockerem katalog `public/assets` jest podłączony do kontenera, więc wystarczy skopiować plik i odświeżyć strony. Nie trzeba przebudowywać obrazu.

---

## 4. Zestawy pytań
- W `/admin` → **Zestawy pytań**: nowy zestaw w edytorze, import pliku JSON albo CSV, eksport, „Duplikuj”.
- Zestaw musi mieć co najmniej **12 pytań** (po jednym na szczebel) i **1 pytanie eliminacyjne**. Więcej pytań na szczebel pozwala wymieniać pytania i grać kilka rund bez powtórek.
- CSV (separator `;` lub `,`): `typ;poziom;pytanie;A;B;C;D;poprawna;usun5050;notatka`. Szablon można pobrać w panelu.
- Zestaw używany w trwającej grze jest zablokowany do edycji. Prowadzący może w trakcie gry przełączyć się na inny zestaw organizatora (między graczami).

---

## 5. Gdy coś nie działa
| Objaw | Rozwiązanie |
|---|---|
| `node: bad option` / błąd SQLite przy starcie | zainstaluj Node 22.13+; na 22.5–22.12 uruchom `node --experimental-sqlite server/index.js` |
| Telefony nie otwierają strony z QR | `PUBLIC_URL` musi zawierać adres IP laptopa (nie `localhost`); sprawdź zaporę i izolację klientów w Wi-Fi |
| Projektor bez dźwięku | kliknij „Pełny ekran i dźwięk” (przeglądarka wymaga kliknięcia przed odtworzeniem dźwięku) |
| Nie mogę się zalogować przez `http://` w sieci lokalnej | nie ustawiaj `SECURE_COOKIES=1` bez HTTPS |
| Zapomniane hasło organizatora | `npm run create-admin -- admin noweHaslo123` (w Dockerze: patrz [docs/WDROZENIE.md](docs/WDROZENIE.md)) |
| „Ten zestaw jest używany w trwającej grze” | zakończ starą grę w `/admin` → Gry |

---

## 6. Struktura projektu
```
server/            serwer Node.js: Express, Socket.IO, SQLite (silnik gry, API organizatora)
public/
  admin/           panel organizatora (/admin)
  host/            panel prowadzącego (/host?t=…)
  screen/          projektor (/screen)
  seat/            tablet gracza (/seat)
  play/            telefony uczniów (/play)
  shared/          wspólny styl, klient Socket.IO, dźwięki
  assets/          logo, fonty (tu wrzucasz własne logo i tło)
data/sets/         przykładowy zestaw pytań (dodawany każdemu nowemu kontu organizatora)
scripts/           zakładanie konta organizatora, kopie zapasowe
test/              testy jednostkowe i integracyjne, e2e/ – pełna gra w przeglądarkach
docs/              instrukcja, wdrożenie, techniczne/ – plan, protokół, styl
Dockerfile, compose.yml, compose.local.yml, Caddyfile   wdrożenie
```

## 7. Testy
```bash
npm test
```
```bash
npm run e2e
```
```bash
npm run sim -- --url http://localhost:3000 --pin 123456 --players 30
```
`npm test` sprawdza zasady gry, filtr tajności, API, CSV i Socket.IO. `npm run e2e` rozgrywa pełną grę w przeglądarkach (Playwright) i zapisuje zrzuty w `test-results/e2e`. `sim` symuluje 30 telefonów.

## 8. Nazwa i prawa
Mechanika teleturnieju z drabinką jest wolna, ale nazwa, logo, muzyka i wygląd programu „Milionerzy” / „Who Wants to Be a Millionaire?” są chronione i aplikacja ich nie używa. Font Barlow Semi Condensed: licencja SIL OFL (`public/assets/fonts/OFL.txt`). Dźwięki są syntezowane w przeglądarce.
