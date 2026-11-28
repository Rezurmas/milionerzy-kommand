# Etapy budowy, trudność i podział na agentów

Dokument uzupełnia `docs/techniczne/PLAN.md` (co budujemy) o **jak i w jakiej kolejności**. Umowa między częściami systemu jest w `docs/techniczne/PROTOKOL.md`, styl w `docs/techniczne/STYL.md`.

## Ocena trudności

| Obszar | Trudność | Dlaczego |
|---|:-:|---|
| Maszyna stanów gry, wypłaty, koła | ●●●○ | Dużo przejść i przypadków brzegowych (rezygnacja, cofnij, wymiana pytania, ostatnie pytanie) |
| Filtr stanu (ukrycie poprawnej odpowiedzi) | ●●●● | Błąd = wyciek odpowiedzi do prowadzącego lub sali. Wymaga testu każdej roli w każdej fazie |
| Eliminacje z pomiarem czasu | ●●●○ | Korekta RTT przez internet, remisy, rozłączenia w trakcie |
| Synchronizacja czasu (liczniki, suspens) | ●●○○ | Zegary urządzeń się różnią – liczniki liczone od czasu serwera |
| Parowanie urządzeń, tokeny, wznowienie | ●●○○ | Odświeżenie strony nie może zgubić miejsca w grze |
| REST organizatora, konta, import CSV | ●●○○ | Typowe CRUD + walidacja, polskie CSV ze średnikiem |
| Projektor: animacje, dźwięk, klimat | ●●●○ | Najwięcej pracy wizualnej; musi „robić show” i być czytelny z końca sali |
| Panel prowadzącego | ●●○○ | Dużo przycisków, ale prosta logika – stan przychodzi z serwera |
| Tablet, telefony | ●●○○ | Proste ekrany, ważna ergonomia dotyku i odporność na rozłączenia |
| Wdrożenie (Docker, Caddy, HTTPS) | ●○○○ | Standardowy zestaw |

## Etapy

### E0 – Fundament (koordynator)
**Cel:** wspólna baza, na której agenci pracują równolegle bez konfliktów.
**Wymagania:**
- `package.json` z kompletem zależności (agenci nie dodają paczek sami),
- `server/config.js`, `server/db.js` (SQLite, schemat, funkcje dostępu), `server/ratelimit.js`, `server/index.js` (Express + Socket.IO + statyczne pliki + `/health`),
- `docs/techniczne/PROTOKOL.md` – dokładny kształt stanu, zdarzeń i akcji,
- `docs/techniczne/STYL.md` + `public/shared/style.css` – tokeny i komponenty z makiet,
- `public/shared/client.js` – połączenie, tokeny, synchronizacja czasu,
- przykładowy zestaw pytań, miejsca na logo i tło.

### E1 – Silnik gry (agent **Silnik**, ●●●●)
**Cel:** cała logika gry na serwerze i komunikacja w czasie rzeczywistym.
**Wymagania:**
- `server/game.js` – czysta maszyna stanów (bez sieci, z wstrzykiwanym zegarem i timerami),
- `server/filter.js` – stan dla roli na zasadzie listy dozwolonych pól,
- `server/fff.js` – eliminacje z korektą RTT (mediana),
- `server/games.js` – menedżer gier (tworzenie, PIN, token prowadzącego, zapis do bazy, wznowienie po restarcie, blokada zestawu),
- `server/realtime.js` – Socket.IO: dołączanie, parowanie, akcje, rozsyłanie stanu,
- testy: zasady wypłat, wszystkie przejścia, **test filtra dla każdej roli i fazy**, test integracyjny z prawdziwymi klientami Socket.IO, skrypt symulacji 30 telefonów.

### E2 – Organizator (agent **Organizator**, ●●○○) – równolegle z E1
**Cel:** przygotowanie gry bez edycji plików.
**Wymagania:**
- `server/auth.js` (hasła scrypt, sesje w ciasteczku, konto z env), `server/api.js` (REST z `PROTOKOL.md`), `server/setformat.js` (walidacja), `server/csv.js`,
- `public/admin/` – logowanie, lista zestawów, edytor pytań i eliminacji, import/eksport, drabinka i ustawienia, tworzenie gry z linkiem i QR dla prowadzącego, historia gier,
- testy API.

### E3 – Wdrożenie (koordynator) – równolegle z E1/E2
**Cel:** `docker compose up -d` stawia aplikację pod domeną z HTTPS.
**Wymagania:** `Dockerfile`, `compose.yml`, `compose.local.yml`, `Caddyfile`, `.env.example`, `scripts/backup.sh`, `docs/DEPLOY.md`.

### E4 – Ekrany gry (3 agentów równolegle, po E1)
| Agent | Zakres | Trudność |
|---|---|:-:|
| **Projektor** | `public/screen/` + `public/shared/sfx.js` (dźwięki syntezowane WebAudio): wszystkie sceny, animacje wjazdu, suspens przy blokadzie, odkrycie, drabinka, koła, wykres na żywo, konfetti, pełny ekran, Wake Lock | ●●●○ |
| **Prowadzący + Tablet** | `public/host/`, `public/seat/`: sterowanie krok po kroku, parowanie urządzeń, lobby, koła, podgląd wypłat; tablet z propozycją odpowiedzi i prośbą o koło | ●●○○ |
| **Telefony** | `public/play/`: dołączenie z QR, eliminacje „ułóż w kolejności”, publiczność, głosowanie, telefon do przyjaciela, ekran zwycięzcy, wznowienie po odświeżeniu | ●●○○ |

**Wymagania wspólne:** tylko `style.css` + `client.js` z E0, żadnych bibliotek zewnętrznych, styl z `STYL.md`, polskie teksty, działa na telefonie 360 px i na projektorze 1920×1080.

### E5 – Integracja (koordynator)
**Cel:** jedna pełna gra od lobby do miliona na prawdziwych przeglądarkach.
**Wymagania:** Playwright: projektor + prowadzący + tablet + kilka telefonów, zrzuty ekranu każdej sceny, symulacja 30 telefonów, sprawdzenie, że `/host` nie dostaje `correct` przed odkryciem.

### E6 – Recenzje (4 recenzentów równolegle, tylko czytają i testują)
| Recenzent | Ocenia |
|---|---|
| **Jakość i błędy** | poprawność logiki, wycieki odpowiedzi, wyścigi, bezpieczeństwo, obsługa błędów |
| **Design i klimat** | zgodność z makietami i `STYL.md`, czytelność z końca sali, postarzony „telewizyjny” klimat, spójność ekranów |
| **Interaktywność, animacje, czasy** | płynność, długości animacji, zgodność liczników między urządzeniami, suspens, reakcja na dotyk, rozłączenia |
| **Rozrywka** | co robi publiczność i uczestnicy w każdej chwili, tempo gry, emocje, martwe momenty |

### E7 – Poprawki (agenci z E1–E4)
Koordynator zbiera uwagi, odrzuca nietrafione, a resztę zleca autorom danych części. Po poprawkach ponownie E5.

## Zasady pracy agentów
- Każdy agent zmienia **tylko swoje pliki**. Potrzebę zmiany cudzego pliku lub `package.json` zgłasza w raporcie.
- Agenci nie robią commitów – robi je koordynator po każdym etapie.
- Umowa (`PROTOKOL.md`) jest źródłem prawdy. Odstępstwo trzeba zgłosić, a nie po cichu wprowadzić.
- Logo i tło dojdą później: kod używa `public/assets/logo.svg` i zmiennej CSS `--bg-image`.

## Stan (28.11.2026)
Wszystkie etapy E0–E8 zakończone. `npm test`: 159/159; pełna gra w przeglądarkach (`test/e2e/full-game.js`) bez błędów i bez wycieku odpowiedzi; 30 telefonów bez błędów (ack ≈ 1–4 ms).

| Recenzja | Przed poprawkami | Po poprawkach (recenzja kontrolna) |
|---|:-:|:-:|
| Jakość i błędy | 8 | 9 |
| Design i klimat | 7–8 | 9 |
| Interaktywność, animacje, czasy | 7 | 9 |
| Rozrywka | 5–8 | 8 |

### E8 – Poprawki po pierwszych próbach (28.11.2026)
- tablet: „Gwarantowane” zamiast „Po błędzie”, bez podpisów „Poproś” pod kołami i bez zachęty „Dotknij odpowiedzi…”,
- projektor: logo w tle pustego pola nad pytaniem (pod nakładkami kół),
- prowadzący: pasek 5 kroków pytania, wyraźniejsza podpowiedź „co teraz”, numerowane kroki w lobby, **zmiana zestawu pytań między graczami** (`listSets`, `changeSet`),
- telefon: usunięty trening refleksu,
- logo z jednego adresu `/assets/logo` (PNG, WebP albo SVG), dokumentacja uporządkowana: `README.md`, `docs/WDROZENIE.md`, `docs/INSTRUKCJA.md`, `docs/techniczne/`.

**Świadomie na później:** tryb drużyn, reakcje emoji na projektorze, zegar namysłu, pewność typu (×1/×2/×3), eliminacje „poza konkursem”, tryb „losowo spośród poprawnych”, akceptacja imion przed pokazaniem na projektorze, korekta wyniku hasłem organizatora. Logo i tło – do podmiany (`docs/techniczne/STYL.md`, rozdz. 5).
