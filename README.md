# Droga do Miliona

Klasowy teleturniej z drabinką do miliona, działający na serwerze pod własną domeną:

| Kto | Urządzenie | Adres |
|---|---|---|
| Organizator (przygotowuje pytania) | dowolny komputer | `/admin` |
| Prowadzący | **własny laptop** (nie widzi poprawnych odpowiedzi) | link prowadzącego z panelu organizatora |
| Sala | **komputer przy projektorze** | `/screen` |
| Gracz w gorącym fotelu | tablet | `/seat` |
| Uczniowie (eliminacje, publiczność, typowanie) | telefony | `/play` – QR z projektora |

Dokumentacja: [plan](docs/PLAN.md) · [etapy i podział pracy](docs/ETAPY.md) · [protokół](docs/PROTOKOL.md) · [styl](docs/STYL.md) · [wdrożenie](docs/DEPLOY.md).

## Uruchomienie lokalne
Wymaga Node.js 22.13+ (wbudowany SQLite). Na starszym Node 22 dodaj flagę: `node --experimental-sqlite server/index.js`.
```sh
npm ci
ADMIN_LOGIN=admin ADMIN_PASSWORD=haslo123 npm start
# http://localhost:3000/admin
```
Na serwer z domeną i HTTPS: [docs/DEPLOY.md](docs/DEPLOY.md) (`docker compose up -d`).

## Przebieg lekcji
1. **Organizator** loguje się w `/admin`, wybiera zestaw pytań (przykładowy jest od razu), ustawia drabinkę i tworzy grę. Dostaje PIN i **tajny link prowadzącego**.
2. Na **komputerze przy projektorze** otwiera się `/screen` → „Pełny ekran i dźwięk”, na **tablecie** `/seat`. Oba pokazują kod parowania.
3. **Prowadzący** otwiera swój link na laptopie i wpisuje oba kody („Połącz urządzenie”).
4. **Uczniowie** skanują QR z projektora i wpisują imię.
5. Prowadzący: **Start eliminacji** → zwycięzca siada przy tablecie → pytania krok po kroku (Spacja = następny krok). Poprawną odpowiedź serwer odkrywa dopiero po „Odkryj” – prowadzący dowiaduje się razem z salą.
6. Publiczność na telefonach typuje odpowiedzi (punkty i ranking typerów), głosuje przy kole „pytanie do publiczności”, a wybrany uczeń odbiera „telefon do przyjaciela”.

## Logo i tło
Tymczasowe logo: `public/assets/logo.svg` – podmień plik (najlepiej SVG z tekstem zamienionym na krzywe albo PNG). Tło: dodaj `public/assets/tlo.jpg` i ustaw w `public/shared/style.css`:
```css
--bg-image: linear-gradient(rgba(5,8,36,.55), rgba(5,8,36,.55)), url('/assets/tlo.jpg');
```
Szczegóły: [docs/STYL.md](docs/STYL.md), rozdz. 5.

## Testy
```sh
npm test                                   # zasady gry, filtr tajności, API, CSV, integracja Socket.IO
node test/e2e/full-game.js --port 3400     # pełna gra w przeglądarkach (Playwright), zrzuty w test-results/e2e
npm run sim -- --url http://localhost:3000 --pin 123456 --players 30   # obciążenie: 30 telefonów
```

## Nazwa i prawa
Mechanika teleturnieju z drabinką jest wolna, ale nazwa, logo, muzyka i wygląd programu „Milionerzy” / „Who Wants to Be a Millionaire?” są chronione – aplikacja ich nie używa. Font Barlow Semi Condensed: licencja SIL OFL (`public/assets/fonts/OFL.txt`). Dźwięki są syntezowane w przeglądarce.
