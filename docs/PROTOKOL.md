# Protokół – umowa między serwerem a ekranami

Źródło prawdy dla wszystkich części. Zmiana tutaj = zmiana w kodzie po obu stronach.

## 1. Moduły serwera i ich granice

| Plik | Autor | Odpowiada za |
|---|---|---|
| `server/config.js` | E0 | zmienne środowiskowe |
| `server/db.js` | E0 | SQLite: schemat i funkcje dostępu |
| `server/ratelimit.js` | E0 | prosty limiter w pamięci |
| `server/index.js` | E0 | Express, statyczne pliki, `/health`, podpięcie `api.js` i `realtime.js` |
| `server/game.js` | Silnik | czysta maszyna stanów jednej gry |
| `server/fff.js` | Silnik | eliminacje |
| `server/filter.js` | Silnik | stan widziany przez rolę |
| `server/games.js` | Silnik | menedżer gier (`ctx.games`) |
| `server/realtime.js` | Silnik | Socket.IO |
| `server/auth.js`, `server/api.js`, `server/setformat.js`, `server/csv.js` | Organizator | konta, sesje, REST, walidacja i CSV |

`server/index.js` tworzy obiekt `ctx = { config, db, games }` i woła:
```js
ctx.games = require('./games').createManager(ctx);   // Silnik
require('./api')(app, ctx);                           // Organizator
require('./realtime')(io, ctx);                       // Silnik
```

### Interfejs `ctx.games` (implementuje Silnik, używa Organizator)
```js
games.create({ ownerId, setId, ladder, settings }) // → { id, pin, hostToken }  (rzuca Error z .code = 'SET_TOO_SMALL' | 'SET_NOT_FOUND' | 'SET_LOCKED')
games.end(gameId)                                   // kończy grę, zdejmuje blokadę zestawu, zapisuje historię
games.regenerateHostToken(gameId)                   // → nowy hostToken (stary przestaje działać)
games.summary(gameId)                               // → { id, pin, status, phase, players, rounds:[...], createdAt } | null
```
Gra trzyma **kopię** zestawu z chwili utworzenia (edycja zestawu nie zmienia gry na żywo). Na czas gry `question_sets.locked_by_game_id = gameId`; `end()` zdejmuje blokadę. Po restarcie serwera menedżer wczytuje gry ze `status = 'live'`.

## 2. Format zestawu pytań

Zestaw w bazie (`question_sets.data_json`) i w imporcie/eksporcie JSON:
```jsonc
{
  "name": "Biologia – klasa 7b",
  "questions": [
    { "id": "q1", "level": 1, "text": "Treść pytania",
      "answers": { "A": "…", "B": "…", "C": "…", "D": "…" },
      "correct": "B",
      "fiftyRemove": ["A", "D"],   // opcjonalnie; 2 błędne litery; brak = losowo
      "note": "Ciekawostka",       // opcjonalnie; widzi prowadzący po odkryciu
      "image": null }              // opcjonalnie; URL obrazka
  ],
  "fff": [
    { "id": "f1", "type": "order", "text": "Ułóż od najmniejszego:",
      "answers": { "A": "…", "B": "…", "C": "…", "D": "…" },
      "order": ["A", "B", "C", "D"] },
    { "id": "f2", "type": "single", "text": "…", "answers": { … }, "correct": "C" }
  ]
}
```
- `level` 1–12 (trudność). Gra losuje na każdy szczebel pytanie o tym poziomie, nieużyte w tej grze; gdy brak – najbliższy poziom. Gra wymaga ≥ 12 pytań i ≥ 1 pytania eliminacyjnego.
- `id` nadaje serwer, jeśli brak.

**CSV** (separator `;` lub `,` – wykrywany, UTF-8, z nagłówkiem):
`typ;poziom;pytanie;A;B;C;D;poprawna;usun5050;notatka`
- `typ` = `pytanie` | `kolejnosc` | `eliminacja` (`eliminacja` = jedna poprawna),
- `poprawna` = litera (`B`) albo kolejność (`ACBD`) dla `kolejnosc`,
- `usun5050` = dwie litery (`AD`) lub puste.

## 3. Ustawienia gry
```jsonc
{
  "ladder": [ { "amount": 500, "safe": false }, { "amount": 1000, "safe": true }, … ],   // domyślnie 12 szczebli z PLAN.md
  "settings": {
    "currency": "zł",
    "lifelines": ["fifty", "audience", "phone"],
    "fffSeconds": 20,
    "audienceSeconds": 20,
    "phoneSeconds": 30,
    "audienceLive": true,        // słupki rosną na żywo na projektorze
    "revealDelayMs": 2500,       // suspens między „Odkryj” a pokazaniem wyniku
    "sounds": true
  }
}
```

## 4. Socket.IO – połączenie

Każde zdarzenie od klienta ma potwierdzenie (ack): `{ ok: true, … }` albo `{ ok: false, error: 'KOD', message: 'Opis po polsku' }`.

### 4.1 Dołączenie – `join`
| Rola | Dane | Odpowiedź |
|---|---|---|
| `play` | `{ role:'play', pin, name, token? }` | `{ ok, token, playerId, gameId }` |
| `screen` / `seat` | `{ role, token? }` | sparowane: `{ ok, token, gameId }`; niesparowane: `{ ok, token, pairCode }` |
| `host` | `{ role:'host', hostToken }` | `{ ok, gameId }` |

- `token` zapisany w `localStorage` pozwala wrócić po odświeżeniu na to samo miejsce (gracz, projektor, tablet).
- `play`: imię 1–20 znaków; duplikat dostaje dopisek „ (2)”. Gdy dołączanie zablokowane → `LOCKED` (wznowienie tokenem działa). Złe PIN-y → `BAD_PIN`; limit 10 prób/min z IP → `RATE_LIMIT`.
- `screen`/`seat` bez gry dostają **kod parowania** (6 znaków z `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`, ważny 30 min) i stan `{ phase:'PAIRING', pairCode }`. Prowadzący wpisuje kod (`host:action pair`). Nowe urządzenie tej samej roli zastępuje stare (stare dostaje `kicked`).

### 4.2 Czas
- `time:ping { t }` → ack `{ t, server }`. `client.js` liczy przesunięcie zegara (mediana z ostatnich 5) i daje `Milion.now()` = czas serwera.
- Serwer co 3 s wysyła do telefonów `rtt:ping` (z ack). Na tej podstawie liczy RTT (mediana z ostatnich 7) do eliminacji. `client.js` odpowiada automatycznie.
- **Wszystkie liczniki** w stanie to `deadline` w ms czasu serwera. Klient wyświetla `deadline - Milion.now()`.

### 4.3 Zdarzenia serwera
| Zdarzenie | Dane | Kto |
|---|---|---|
| `state` | pełny stan dla roli (rozdz. 5) | każdy, po każdej zmianie |
| `fx` | `{ type, at, ...dane }` – jednorazowy efekt do animacji/dźwięku | każdy w grze |
| `kicked` | `{ message }` | urządzenie wyrzucone / zastąpione |

Typy `fx`: `joined {name}`, `fffStart`, `fffAnswer {count}`, `fffResults`, `winner {name}`, `questionShown`, `answerShown {letter}`, `selected {letter}`, `locked {letter}`, `revealing`, `reveal {ok, correct}`, `fifty {removed}`, `audienceStart`, `audienceClosed`, `phoneStart {friendName}`, `phoneAnswered`, `walkAway {amount}`, `gameOver {amount}`, `win {amount}`, `lifelineRequest {type}`, `proposal {letter}`.

### 4.4 Akcje klientów
| Zdarzenie | Dane | Kto |
|---|---|---|
| `host:action` | `{ type, ... }` (tabela 4.5) | host |
| `seat:propose` | `{ letter }` – propozycja odpowiedzi (można zmieniać do blokady) | seat |
| `seat:lifeline` | `{ type: 'fifty'\|'audience'\|'phone' }` – prośba o koło | seat |
| `play:fff` | `{ answer }` – `['B','A','D','C']` dla `order`, `'C'` dla `single`; jedna odpowiedź na pytanie | play |
| `play:vote` | `{ letter }` – można zmienić do końca głosowania | play (nie gracz w fotelu) |
| `play:phone` | `{ letter, confidence }` (0–100) | play – tylko wybrany przyjaciel |

### 4.5 Akcje prowadzącego (`host:action`)
| `type` | Dane | Dozwolone w fazie | Skutek |
|---|---|---|---|
| `pair` | `{ code }` | każda | przypisuje projektor/tablet do gry |
| `unpair` | `{ role }` | każda | odłącza urządzenie |
| `lockJoin` | `{ locked }` | każda | blokuje/odblokowuje dołączanie |
| `kick` | `{ playerId }` | każda (nie gracz w fotelu) | usuwa uczestnika |
| `rename` | `{ playerId, name }` | każda | zmienia imię |
| `startFff` | – | `LOBBY`, `FFF_RESULTS`, `GAME_OVER`, `WIN` | nowe pytanie eliminacyjne → `FFF_QUESTION` |
| `closeFff` | – | `FFF_QUESTION` | koniec przed czasem → `FFF_RESULTS` |
| `confirmWinner` | `{ playerId? }` | `FFF_RESULTS` | bez `playerId` = automatyczny zwycięzca → `INTRO_PLAYER` |
| `assignPlayer` | `{ playerId }` | `LOBBY`, `FFF_RESULTS`, `GAME_OVER`, `WIN` | ręczny wybór gracza bez eliminacji → `INTRO_PLAYER` |
| `startRound` | – | `INTRO_PLAYER` | → `Q_READY` (szczebel 1) |
| `showQuestion` | – | `Q_READY` | → `Q_SHOWN` |
| `showAnswer` | – | `Q_SHOWN`, `Q_ANSWERS` (gdy < 4) | pokazuje kolejną odpowiedź (A→D) → `Q_ANSWERS` |
| `showAllAnswers` | – | `Q_SHOWN`, `Q_ANSWERS` | pokazuje wszystkie |
| `select` | `{ letter }` | `Q_ANSWERS` (4 pokazane), `Q_SELECTED` | zaznacza → `Q_SELECTED` |
| `acceptProposal` | – | jak `select` | zaznacza propozycję z tabletu |
| `lock` | – | `Q_SELECTED` | ostateczna odpowiedź → `Q_LOCKED` |
| `reveal` | – | `Q_LOCKED` | `fx revealing`, po `revealDelayMs` → `Q_REVEAL` + `fx reveal` |
| `next` | – | `Q_REVEAL` | dobrze i < 12 → `Q_READY` (+1); dobrze i 12 → `WIN`; źle → `GAME_OVER` |
| `walkAway` | – | `Q_READY`…`Q_SELECTED` | → `GAME_OVER` (zabiera bieżącą kwotę) |
| `replaceQuestion` | – | `Q_READY`…`Q_SELECTED` | inne pytanie z tego poziomu, stan pytania od nowa (`Q_READY`) |
| `undo` | – | `Q_SELECTED`, `Q_LOCKED` | cofa ostatnie `select`/`lock` |
| `fifty` | – | `Q_ANSWERS` (4 pokazane), `Q_SELECTED` | usuwa 2 błędne |
| `audienceStart` | – | jak `fifty` | głosowanie, `deadline` = teraz + `audienceSeconds` |
| `audienceClose` | – | podczas głosowania | koniec przed czasem |
| `phoneStart` | `{ friendId? }` | jak `fifty` | bez `friendId` = sam licznik (rozmowa na żywo) |
| `phoneEnd` | – | podczas telefonu | koniec przed czasem |
| `denyRequest` | – | gdy jest prośba z tabletu | odrzuca prośbę o koło |
| `toLobby` | – | `GAME_OVER`, `WIN`, `FFF_RESULTS` | → `LOBBY` |
| `endGame` | – | każda | → `ENDED` (wszystkim) |

Zaznaczenie i blokada czyszczą prośbę o koło. Zaznaczenie odpowiedzi usuniętej przez 50:50 → `INVALID`. Koło można użyć raz w grze gracza. Podczas głosowania/telefonu nie można blokować odpowiedzi.

## 5. Stan widziany przez role

Fazy: `PAIRING` (tylko niesparowane urządzenie), `LOBBY`, `FFF_QUESTION`, `FFF_RESULTS`, `INTRO_PLAYER`, `Q_READY`, `Q_SHOWN`, `Q_ANSWERS`, `Q_SELECTED`, `Q_LOCKED`, `Q_REVEAL`, `GAME_OVER`, `WIN`, `ENDED`.

```jsonc
{
  "role": "host",                  // rola odbiorcy
  "serverNow": 1764240000000,
  "phase": "Q_ANSWERS",
  "revealing": false,              // true między „Odkryj” a wynikiem (suspens)
  "game": {
    "id": "g_…", "pin": "482193", "joinUrl": "https://…/play?pin=482193",
    "qr": "data:image/svg+xml;base64,…",   // QR do joinUrl – tylko host i screen, tylko w LOBBY
    "currency": "zł",
    "ladder": [ { "amount": 500, "safe": false }, … ],
    "lifelines": ["fifty", "audience", "phone"],
    "settings": { … },               // rozdz. 3
    "joinLocked": false
  },
  "devices": { "screen": true, "seat": true },          // host
  "players": [ { "id": "p1", "name": "Ola K.", "connected": true, "played": false } ],
                                    // host: pełna lista; screen: lista (imiona) w LOBBY/FFF; seat/play: brak
  "playerCount": 31,                // wszyscy
  "me": { "id": "p7", "name": "Kuba", "isHotSeat": false, "isFriend": false, "played": false },   // tylko play

  "fff": {                          // od FFF_QUESTION do INTRO_PLAYER; inaczej null
    "type": "order",
    "text": "Ułóż od najmniejszego:",
    "answers": { "A": "…", "B": "…", "C": "…", "D": "…" },
    "deadline": 1764240020000,      // tylko w FFF_QUESTION
    "answeredCount": 12,
    "eligibleCount": 30,
    "myAnswer": ["A","B","C","D"],  // tylko play; null gdy nie odpowiedział
    "correct": ["A","B","C","D"],   // dopiero w FFF_RESULTS ('C' dla single)
    "results": [ { "playerId": "p3", "name": "Zuzia", "timeMs": 4820, "ok": true } ],   // dopiero w FFF_RESULTS, posortowane: poprawne wg czasu, potem błędne
    "winnerId": "p3",               // proponowany zwycięzca (FFF_RESULTS); null gdy brak poprawnych
    "tie": false                    // remis ≤ 100 ms – prowadzący wybiera
  },

  "round": {                        // od INTRO_PLAYER do GAME_OVER/WIN; inaczej null
    "player": { "id": "p3", "name": "Zuzia" },
    "level": 7,                     // bieżący szczebel 1–12
    "question": {                   // host: od Q_READY; pozostali: od Q_SHOWN; null gdy brak
      "text": "…",
      "image": null,
      "answers": { "A": "…", "B": "…", "C": null, "D": null },   // host: zawsze wszystkie; reszta: tylko pokazane (null = jeszcze nie)
      "shownCount": 2,              // ile odpowiedzi pokazano (0–4)
      "removed": [],                // litery usunięte przez 50:50
      "proposal": "B",              // propozycja z tabletu (host, seat)
      "selected": null,             // zaznaczona przez prowadzącego
      "locked": false
    },
    "result": null,                 // od Q_REVEAL / GAME_OVER / WIN: { "ok": true, "correct": "B", "note": "…" (tylko host) }
    "lifelines": { "fifty": "available", "audience": "used", "phone": "available" },   // available | active | used | disabled
    "request": null,                // prośba z tabletu: 'fifty' | 'audience' | 'phone' (host, seat)
    "audience": {                   // null gdy nie było
      "status": "voting",           // voting | closed
      "deadline": 1764240040000,
      "voted": 14, "eligible": 30,
      "percent": { "A": 10, "B": 60, "C": 20, "D": 10 },   // host/screen/seat: na żywo gdy audienceLive, inaczej po zamknięciu; play: po zamknięciu
      "myVote": "B"                 // tylko play
    },
    "phone": {                      // null gdy nie było
      "status": "ringing",          // ringing | answered | done
      "friend": { "id": "p9", "name": "Kuba" },   // null = rozmowa na żywo bez telefonu
      "deadline": 1764240050000,
      "answer": { "letter": "B", "confidence": 80 }   // po odpowiedzi: host, seat, screen; play: tylko przyjaciel
    },
    "winnings": { "current": 20000, "ifWrong": 1000, "playingFor": 40000 },
    "final": null                   // GAME_OVER/WIN: { "amount": 20000, "reason": "wrong" | "walkAway" | "win" }
  },

  "history": [ { "name": "Ola K.", "amount": 40000, "reason": "walkAway" } ]   // zakończone rundy w tej grze
}
```

### 5.1 Tajność – twarde reguły filtra
1. `correct`, `fiftyRemove`, `note` pytania **nie opuszczają serwera przed `Q_REVEAL`** – również do `host`. Wyjątek: po `walkAway` (`GAME_OVER` z `reason: 'walkAway'`) `result.correct` jest wysyłane wszystkim.
2. Usunięte przez 50:50 litery (`removed`) pojawiają się dopiero po użyciu koła.
3. Kolejność / poprawna odpowiedź eliminacji (`fff.correct`) i wyniki innych dopiero w `FFF_RESULTS`.
4. Pytania kolejnych szczebli nie są wysyłane nikomu.
5. Filtr buduje obiekt **od zera z listy dozwolonych pól** – nie kopiuje stanu wewnętrznego i nie usuwa pól.

## 6. REST organizatora (`/api`, JSON, sesja w ciasteczku `sid`, `HttpOnly; SameSite=Lax; Secure` za HTTPS)

| Metoda i ścieżka | Opis |
|---|---|
| `POST /api/login {login, password}` | ustawia `sid`; limit 5 prób/min z IP |
| `POST /api/logout` | |
| `GET /api/me` | `{ login }` albo 401 |
| `GET /api/sets` | `[ { id, name, questionCount, fffCount, locked, updatedAt } ]` |
| `POST /api/sets {name}` | nowy pusty zestaw |
| `GET /api/sets/:id` | pełny zestaw z odpowiedziami; **423 `SET_LOCKED`** gdy trwa gra na nim |
| `PUT /api/sets/:id` | zapis całego zestawu (format z rozdz. 2); 423 gdy zablokowany; 400 z listą błędów walidacji |
| `DELETE /api/sets/:id` | 423 gdy zablokowany |
| `POST /api/sets/:id/duplicate` | kopia |
| `POST /api/sets/import` | body: `{ name, format: 'json'\|'csv', content }` → `{ id, questionCount, fffCount }` (bez treści – „import na ślepo”) |
| `GET /api/sets/:id/export?format=json\|csv` | plik do pobrania; 423 gdy zablokowany |
| `POST /api/games {setId, ladder?, settings?}` | `{ id, pin, hostUrl, joinUrl }`; `hostUrl` = `${PUBLIC_URL}/host?t=<hostToken>` |
| `GET /api/games` | lista gier właściciela: `{ id, pin, setName, status, createdAt, rounds }` |
| `GET /api/games/:id` | `games.summary()` |
| `POST /api/games/:id/host-link` | nowy link prowadzącego |
| `POST /api/games/:id/end` | kończy grę |
| `GET /api/qr?data=…` | SVG z kodem QR (tylko zalogowany organizator) |
| `GET /health` | `{ ok: true, games: n }` (publiczne) |

## 7. Front – wspólne pliki (E0)
- `public/shared/style.css` – tokeny i komponenty (`STYL.md`).
- `public/shared/client.js` – `window.Milion`:
  ```js
  const conn = Milion.connect({
    role: 'play',
    joinPayload: () => ({ pin, name }),   // token dokleja client.js
    onState: (state) => {},
    onFx: (fx) => {},
    onStatus: (status) => {},             // 'connecting' | 'online' | 'offline'
    onJoin: (ack) => {},                  // wynik join (np. pairCode, błąd)
    onKicked: (msg) => {}
  });
  conn.action('select', { letter: 'B' })   // = emit('host:action', {type:'select', letter:'B'}) → Promise<ack>
  conn.emit('play:vote', { letter: 'B' })  // → Promise<ack>
  conn.rejoin()                            // ponowne join (np. po wpisaniu PIN)
  Milion.now()                             // czas serwera w ms
  Milion.store.get(key) / set(key, v) / del(key)   // localStorage z try/catch
  Milion.fmt.money(20000, 'zł')            // "20 000 zł"
  Milion.qs('pin')                         // parametr z adresu
  ```
- `/socket.io/socket.io.js` – klient Socket.IO serwowany przez serwer.

Adresy stron: `/play`, `/screen`, `/seat`, `/host?t=…`, `/admin`. `/` przekierowuje na `/play`.

## 8. Doprecyzowania po implementacji silnika (E1) – obowiązują ekrany

- `fx lifelineRequest` ma pole **`lifeline`** (nie `type`, bo `type` to typ efektu). `proposal` i `lifelineRequest` dostają tylko host i tablet.
- `fx answerShown` przy `showAllAnswers`: jeden efekt `{ letter: 'D', letters: [nowo pokazane] }`.
- `fx winner { name, playerId }` przy wejściu w `INTRO_PLAYER` (po `confirmWinner` i `assignPlayer`).
- **Telefon:** `ringing` → `answered` (odpowiedź przyjaciela; licznik stoi, koło `used`) → `done` przy następnej akcji pytania (`select`, `acceptProposal`, `lock`, `fifty`, `audienceStart`, `phoneStart`) albo `phoneEnd`. `ringing` → `done` po `deadline` albo `phoneEnd`. Koło `active` tylko w `ringing`. `answer` widoczne także w `done`. Przyjaciel musi być połączony (`NOT_CONNECTED`).
- **Publiczność:** `eligible` = połączeni gracze poza fotelem + ci, co już zagłosowali. Zamyka się sama po `deadline` albo gdy wszyscy połączeni zagłosowali. Nie da się głosować na literę usuniętą przez 50:50.
- Koła się nie nakładają: podczas głosowania/dzwonienia inne koło lub `lock` → `LIFELINE_ACTIVE`.
- **Rezygnacja:** `round.result = { ok: null, correct, note? }` (`note` tylko host).
- Tablet: `seat:propose` dopiero gdy pokazane są 4 odpowiedzi; `seat:lifeline` w `Q_SHOWN`, `Q_ANSWERS`, `Q_SELECTED`.
- **Eliminacje:** przed zamknięciem brak klucza `fff.correct`, `results: null`, `winnerId: null`, `tie: false`. `correct` i `results` widoczne w `FFF_RESULTS` i `INTRO_PLAYER`. Wykluczeni (już grali / rozłączeni) nie występują w `results`. Odpowiedź przyjmowana do `fffSeconds` (skorygowany czas), licznik zamyka 500 ms później.
- Dołączanie `play`: nieznany token + imię → nowy uczestnik; token wyrzuconego → `BAD_TOKEN` „Prowadzący usunął Cię z gry.”; zakończona gra → `BAD_PIN`; max 300 → `FULL`. Limit liczy tylko nieudane próby.
- `devices.screen/seat` = sparowane **i** połączone. `players` dla projektora: `{ id, name, connected }` w `LOBBY` i fazach eliminacji. `playerCount` liczy też rozłączonych. W `ENDED` `round` i `fff` = `null`.
- Ack: `time:ping` → `{ ok, t, server }`; `pair` → `{ ok, role }`.

## 9. Znaczniki do testów automatycznych (`data-testid`) – obowiązkowe

| Ekran | `data-testid` |
|---|---|
| `/screen` | `pair-code` (sam tekst kodu), `start-show` (przycisk „Pełny ekran i dźwięk”), `scene` (kontener sceny z atrybutem `data-phase` = bieżąca faza) |
| `/seat` | `pair-code`, `seat-answer-A`…`D`, `seat-lifeline-fifty` / `-audience` / `-phone`, `scene` z `data-phase` |
| `/host` | `pair-input`, `pair-btn`, `act-<type>` na przycisku każdej akcji z tabeli 4.5 (np. `act-showQuestion`, `act-select-B`, `act-lock`, `act-reveal`, `act-next`), `scene` z `data-phase` |
| `/play` | `pin-input`, `name-input`, `join-btn`, `fff-A`…`D`, `fff-send`, `vote-A`…`D`, `phone-A`…`D`, `phone-confidence`, `phone-send`, `scene` z `data-phase` |
