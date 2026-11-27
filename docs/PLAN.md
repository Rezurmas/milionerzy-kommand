# Klasowy teleturniej „drabinka do miliona” – rozpoznanie i plan

Dokument ma dwie części:
1. **Rozpoznanie** – co już istnieje w sieci i w jakim stopniu spełnia wymagania.
2. **Plan** – architektura, role i ekrany, przebieg gry, model danych, interfejs i etapy budowy.

---

## 0. Wymagania (spisane z polecenia)

| # | Wymaganie |
|---|-----------|
| W1 | Menu organizatora: tworzę grę, dodaję i edytuję pytania, ustawiam drabinkę kwot |
| W2 | Po utworzeniu gry wyświetla się **kod QR + adres IP**, przez który wchodzą uczestnicy |
| W3 | **Runda eliminacyjna** (kto najszybciej i poprawnie odpowie, ten wchodzi do gry) |
| W4 | Pozostali uczestnicy zostają na stronie jako **publiczność** |
| W5 | **Tablet gracza** – pytanie pojawia się dopiero, gdy prowadzący je zatwierdzi |
| W6 | **Laptop prowadzącego** – pytanie, poprawna odpowiedź, menu, koła: **50:50, pytanie do publiczności, telefon do przyjaciela** |
| W7 | Gracz widzi pytania, prowadzący zaznacza odpowiedź / ostateczną odpowiedź |
| W8 | Drabinka do **1 000 000** z **kwotami gwarantowanymi** |
| W9 | Osobny widok **projektora** z animacjami pytań, drabinki i kół ratunkowych |

---

## 1. Rozpoznanie – co istnieje

Szukałem w Google i w wyszukiwarce repozytoriów GitHub (hasła PL i EN: milionerzy, millionaire multiplayer, host/audience, fastest finger, socket.io, projector).

### 1.1 Najbliżsi kandydaci

| Projekt | Co ma | Czego brakuje | Licencja |
|---|---|---|---|
| **michael-rutledge/millionaire** („Millionaire With Friends”), JS/Node | Pokoje z kodem, **runda eliminacyjna** (ustawianie 4 odpowiedzi w kolejności), rola **prowadzącego**, gracz w gorącym fotelu, **50:50, publiczność (głosują inni gracze), telefon (wybrany gracz)** | Gra przez internet z przyjaciółmi, a nie klasa; **brak widoku projektora**, **brak edytora pytań w UI** (pytania generowane skryptem), brak QR, brak kwot gwarantowanych do ustawienia, po angielsku, licencjonowane fonty poza repo | **brak licencji** – kodu nie wolno legalnie kopiować |
| **Muhammad-Talha-Ali/…Unity-Multiplayer-Mirror-**, Unity | **4 role: ekran główny, prowadzący, gracz, publiczność**, runda eliminacyjna 4 graczy, do 100 osób publiczności | Unity (aplikacja do zbudowania i zainstalowania, nie strona www), brak QR/przeglądarki na telefonach, brak edytora pytań, README marketingowe, brak instrukcji uruchomienia | brak licencji |
| **Nacho114/phd-defence-quiz-template**, HTML/JS | Widok na **projektor** z animacjami i drabinką, sterowanie z klawiatury, opcjonalne **głosowanie publiczności z telefonów przez QR** | Jeden ekran (brak osobnego tabletu i panelu prowadzącego), **brak rundy eliminacyjnej**, pytania edytowane w pliku `config.js`, głosowanie wymaga Cloudflare i internetu | niejasna (NOASSERTION) |
| **prabapro/wwbam-quiz-host-panel**, React + Firebase | Panel prowadzącego, kamienie milowe, koła ratunkowe, wiele drużyn | Format drużynowy, wymaga projektu Firebase i konta, brak rundy eliminacyjnej, brak QR dla publiczności | brak licencji |
| **MaxTheComputerer/multi-millionaire**, .NET 6 + MongoDB | Gra webowa z prowadzącym i graczem | Brak dokumentacji funkcji; wymaga .NET i MongoDB | brak licencji |
| **danielhagemann/CustomGameLobby**, Node | Lobby w sieci lokalnej (IP:5000), pytania z pliku JSON | Zwykły quiz wielokrotnego wyboru, bez drabinki, kół i ról | brak licencji |
| **alexbfree/fastest-finger-first**, PHP/MySQL | Sama runda eliminacyjna | Tylko ten jeden element, odpytywanie HTTP | – |
| Polskie repo „Milionerzy” (np. Hubciosz, nluczak, klimos, Scratch, itch.io) | Gra dla jednej osoby przy jednym komputerze | Brak trybu wieloekranowego, brak prowadzącego i publiczności | różne |
| Komercyjne (TriviaMaker Presenter/Buzz, Kahoot, Trivia Anywhere) | Dwa ekrany (pilot prowadzącego + prezentacja), dołączanie z telefonu przez QR | Inny format, brak drabinki i kół ratunkowych, płatne lub wymagają konta i internetu | zamknięte |

### 1.2 W jakim stopniu spełniają wymagania

| Wymaganie | rutledge | Unity/Mirror | Nacho114 | prabapro |
|---|:-:|:-:|:-:|:-:|
| W1 edytor pytań w menu | ✗ | ✗ | ~ (plik) | ✓ (upload JSON) |
| W2 QR + IP w sieci lokalnej | ✗ (kod pokoju) | ✗ | ~ (QR, ale przez internet) | ✗ |
| W3 runda eliminacyjna | ✓ | ✓ | ✗ | ✗ |
| W4 publiczność na telefonach | ✓ | ✓ | ✓ | ✗ |
| W5 osobny tablet gracza | ✓ | ✓ | ✗ | ~ |
| W6 panel prowadzącego + 3 koła | ✓ | ✓ | ~ (klawiatura) | ✓ |
| W7 prowadzący zaznacza / zatwierdza | ~ | ? | ✓ | ✓ |
| W8 drabinka + kwoty gwarantowane | ✓ (stałe) | ✓ | ✓ | ✓ |
| W9 osobny widok projektora z animacją | ✗ | ✓ | ✓ | ✗ |
| Po polsku | ✗ | ✗ | ✗ | ✗ |
| Działa bez internetu na laptopie | ✓ | ✓ | ✓ (bez głosowania) | ✗ |
| Można legalnie przerobić | ✗ | ✗ | ? | ✗ |

**Wniosek:** nie znalazłem gotowego projektu, który spełnia wszystkie 9 wymagań. Najbliżej koncepcyjnie są *Millionaire With Friends* (logika gry i koła z udziałem prawdziwych ludzi) oraz projekt Unity (te same 4 role co u Ciebie), ale oba nie mają licencji, nie mają edytora pytań, nie są po polsku i nie mają dołączania przez QR w sieci szkolnej. Dlatego budujemy własną aplikację. Z tych projektów bierzemy **pomysły** (np. publiczność = inni uczniowie, telefon = wybrany uczeń), a nie kod.

> **Zastrzeżenie:** „Milionerzy” / „Who Wants to Be a Millionaire?” to zastrzeżony format (Sony / TVN). Mechanika (drabinka, koła, kwoty gwarantowane) jest wolna do użycia, ale **nie kopiujemy nazwy, logo, muzyki ani dokładnego wyglądu programu**. Aplikacja dostaje własną nazwę roboczą (np. **„Droga do Miliona”**), własną grafikę i darmowe dźwięki (CC0).

---

## 2. Architektura

```
                     ┌──────────────────────────────────────────┐
                     │  LAPTOP PROWADZĄCEGO (serwer + panel)    │
                     │  Node.js + Express + Socket.IO           │
                     │  http://192.168.x.x:3000                 │
                     │  dane: ./data/*.json                     │
                     └───────────────┬──────────────────────────┘
                     Wi-Fi (sieć szkolna / hotspot / router)
     ┌────────────────┬──────────────┼───────────────┬──────────────────┐
     ▼                ▼              ▼               ▼                  ▼
 /admin           /host          /screen         /seat              /play
 menu, pytania,   panel w trak-  projektor       tablet gracza      telefony uczniów
 tworzenie gry    cie gry        (pełny ekran)   w gorącym fotelu   (eliminacje →
 (ten sam laptop) (ten sam       animacje        (pytanie, koła,    publiczność,
                  laptop)                        drabinka)          telefon do przyj.)
```

- **Jeden serwer na laptopie** – całość działa w sieci lokalnej, **bez internetu i bez kont w chmurze**.
- **Serwer jest jedynym źródłem prawdy** (stan gry, poprawna odpowiedź, czasy w eliminacjach). Klienci tylko wyświetlają stan i wysyłają akcje, więc poprawna odpowiedź **nie trafia do telefonów ani tabletu**, dopóki prowadzący jej nie odkryje.
- **Komunikacja w czasie rzeczywistym:** Socket.IO (WebSocket z automatycznym ponownym łączeniem). Gdy tablet albo projektor się rozłączy, po powrocie dostaje aktualny stan.
- **Frontend:** zwykły HTML + CSS + JavaScript, bez kroku budowania. Animacje w CSS (transitions/keyframes).
- **Kod QR** generowany lokalnie (pakiet `qrcode`), więc działa bez internetu.
- **Uruchomienie:** `npm start`. Konsola i ekran `/admin` pokazują wszystkie adresy IP laptopa. Później opcjonalnie paczka `.exe` dla Windows.

### 2.1 Sieć w szkole (ważne w praktyce)

| Sytuacja | Rozwiązanie |
|---|---|
| Szkolne Wi-Fi pozwala urządzeniom „widzieć się” | Wszyscy w tej samej sieci, uczniowie skanują QR z adresem `http://IP:3000/play` |
| Szkolne Wi-Fi ma izolację klientów (częste) | **Hotspot z laptopa** (Windows: „Mobilny punkt dostępu”) albo z telefonu, albo tani router; QR zawiera wtedy IP hotspotu |
| Za dużo telefonów dla hotspotu (zwykle limit 8–10) | Router lub drugi tryb: wdrożenie serwera online (Render/Fly.io), adres w QR zamiast IP |

Ekran `/admin` ma przełącznik interfejsu sieciowego, bo QR musi pokazywać właściwe IP (laptop może mieć kilka adresów).

### 2.2 Dostęp do ról (żeby uczeń nie wszedł do panelu prowadzącego)

| Widok | Jak się wchodzi |
|---|---|
| `/admin`, `/host` | Tylko z laptopa (`localhost`) **albo** z hasłem organizatora |
| `/screen` (projektor) | Kod parowania (6 cyfr) z panelu, albo otwarte na laptopie na drugim monitorze/projektorze |
| `/seat` (tablet) | Kod parowania (6 cyfr) z panelu albo osobny QR „Tablet gracza” |
| `/play` (uczniowie) | QR / IP + **PIN gry** (4 cyfry) + imię (nick) |

Każde urządzenie dostaje token w `localStorage`, więc po odświeżeniu strony wraca na swoje miejsce (uczeń nie traci miejsca w grze).

---

## 3. Role i ekrany – co kto widzi

### 3.1 Organizator – `/admin` (menu przed grą)
- **Zestawy pytań:** lista, dodaj / edytuj / usuń / duplikuj; import i eksport **JSON** i **CSV** (do przygotowania w Excelu / Arkuszach).
- **Edytor pytania:** treść, odpowiedzi A–D, poprawna, poziom trudności (1–12), opcjonalnie obrazek, przypisane „dwie błędne do 50:50” (albo losowo).
- **Pytania eliminacyjne:** osobna lista (typ „ułóż w kolejności” albo „pierwsza poprawna odpowiedź”).
- **Drabinka:** liczba szczebli (domyślnie 12), kwoty, które szczeble są **gwarantowane**, waluta / jednostka (zł, pkt).
- **Ustawienia gry:** włączone koła, czas głosowania publiczności, czas telefonu (30 s), limit czasu na pytanie (opcjonalnie), dźwięki tak/nie.
- **Utwórz grę** → przejście do lobby.

### 3.2 Lobby (na laptopie i na projektorze)
- Projektor: duży **QR**, adres `http://192.168.1.23:3000/play`, **PIN gry** i lista dołączonych imion pojawiająca się na żywo.
- Panel: lista uczestników (wyrzuć / zmień nick), status tabletu i projektora (połączony / nie), przycisk **„Start eliminacji”**.

### 3.3 Prowadzący – `/host` (laptop, w trakcie gry)
- Aktualne pytanie **z oznaczoną poprawną odpowiedzią** (widzi tylko prowadzący) i notatka/ciekawostka.
- Przyciski sterujące krok po kroku: **Pokaż pytanie → Pokaż odpowiedzi (po kolei) → Zaznacz A/B/C/D → Ostateczna odpowiedź (zablokuj) → Odkryj → Następne pytanie**.
- Odpowiedź wskazaną na tablecie widać jako „propozycję gracza”. Prowadzący ją akceptuje albo zaznacza sam (gracz może odpowiadać ustnie).
- Koła ratunkowe: **50:50**, **Publiczność** (start/stop głosowania, pokaż wynik), **Telefon** (wybór ucznia z listy, start 30 s).
- **Gracz rezygnuje** (zabiera bieżącą kwotę), **Wymień pytanie** (awaryjnie, np. błąd w pytaniu), **Cofnij ostatnią akcję**.
- Podgląd drabinki, kwoty gwarantowanej i tego, „co gracz zabierze teraz / po błędzie”.
- Mini-podgląd tego, co jest na projektorze i na tablecie.

### 3.4 Tablet gracza – `/seat`
- Pytanie i odpowiedzi **pojawiają się dopiero po zatwierdzeniu przez prowadzącego**.
- Gracz dotyka odpowiedzi → **propozycja** (pomarańczowa ramka) widoczna u prowadzącego. Blokadę i odkrycie robi prowadzący.
- Ikony kół (dostępne / zużyte); gracz może **poprosić** o koło, a prowadzący zatwierdza.
- Drabinka z bieżącym szczeblem i kwotami gwarantowanymi, wynik publiczności (wykres), licznik telefonu.

### 3.5 Uczestnicy / publiczność – `/play` (telefony)
1. **Dołączenie:** PIN + imię → „Czekaj na start”.
2. **Eliminacje:** pytanie z 4 odpowiedziami do **ułożenia w kolejności** (dotknij w kolejności A→D) lub jedna odpowiedź → „Wyślij”. Serwer mierzy czas.
3. **Po eliminacjach:** zwycięzca widzi „Siadasz na gorącym fotelu – podejdź do tabletu”, pozostali przechodzą w **tryb publiczności**:
   - widzą bieżące pytanie (bez poprawnej odpowiedzi) i drabinkę,
   - przy kole **„Pytanie do publiczności”** dostają przyciski A–D i licznik czasu,
   - wybrany uczeń przy kole **„Telefon do przyjaciela”** dostaje na swoim telefonie ekran „Dzwoni do Ciebie [imię]!” z pytaniem, 30 s, wyborem odpowiedzi i suwakiem pewności (%).
4. Po zakończeniu gry gracza: **kolejna runda eliminacyjna** wśród pozostałych (dotychczasowy gracz wypada z puli).

### 3.6 Projektor – `/screen`
- Pełny ekran (F11 / przycisk), proporcje 16:9, czytelność z końca sali.
- **Sceny:** lobby z QR → eliminacje (licznik, potem tabela czasów z animacją) → przedstawienie gracza → pytanie (wjazd pytania, kolejne odpowiedzi) → zaznaczona odpowiedź (pulsowanie) → odkrycie (zielona / czerwona) → przesunięcie na drabince → koła (50:50 znikające odpowiedzi, wykres słupkowy publiczności rosnący na żywo, licznik telefonu) → koniec gry (wygrana kwota, konfetti).
- Drabinka z boku: bieżący szczebel podświetlony, kwoty gwarantowane wyróżnione.
- Własna stylistyka (granat / złoto / światło punktowe), **nie kopia wyglądu programu TV**.

---

## 4. Przebieg gry (maszyna stanów na serwerze)

```
SETUP ──utwórz grę──► LOBBY ──start──► FFF_QUESTION ──czas minął / wszyscy──► FFF_RESULTS
                                                                                   │ prowadzący zatwierdza zwycięzcę
                                                                                   ▼
            ┌──────────────────────────────────────────────────────────────► INTRO_PLAYER
            │                                                                      │
            │   ┌──────────────────────────────────────────────────────────────────┘
            │   ▼
            │ Q_READY ─pokaż─► Q_SHOWN ─odpowiedzi─► Q_ANSWERS ─zaznacz─► Q_SELECTED ─ostateczna─► Q_LOCKED ─odkryj─► Q_REVEAL
            │                                │  ▲                                                                     │
            │                                ▼  │                                                     ┌──dobrze──────┤
            │                     LIFELINE_5050 / LIFELINE_AUDIENCE / LIFELINE_PHONE                  ▼              │źle
            │                                                                             (ostatnie? WIN)            ▼
            │                                                                             Q_READY (następne)     GAME_OVER
            │                                       rezygnacja ─────────────────────────────────────────────────► (kwota)
            └──────────────────── nowa eliminacja z pozostałymi ◄──────────────────────────── GAME_OVER / WIN
```

**Zasady wypłaty:**
- Dobra odpowiedź → gracz przechodzi na kolejny szczebel.
- Zła odpowiedź → gracz zabiera **ostatnią osiągniętą kwotę gwarantowaną** (albo 0).
- Rezygnacja przed zablokowaniem odpowiedzi → gracz zabiera **bieżącą kwotę**.
- Domyślna drabinka (12 szczebli, edytowalna):
  `500 · 1 000★ · 2 000 · 5 000 · 10 000 · 20 000 · 40 000★ · 75 000 · 125 000 · 250 000 · 500 000 · 1 000 000` (★ = gwarantowana)

**Eliminacje – uczciwy pomiar czasu:**
- Serwer wysyła pytanie do wszystkich naraz i zapisuje `t0`. Czas każdego ucznia = czas odbioru odpowiedzi − `t0` − połowa jego zmierzonego ping (RTT mierzony w lobby).
- Wygrywa najszybsza **w pełni poprawna** odpowiedź. Remis do 50 ms rozstrzyga prowadzący, a jeśli nikt nie odpowie dobrze, prowadzący puszcza kolejne pytanie eliminacyjne.
- Projektor pokazuje listę z czasami i animację „kto pierwszy”.

**Koła ratunkowe:**
- **50:50** – serwer usuwa 2 błędne (przypisane w pytaniu albo losowe) i rozsyła to do tabletu, projektora i telefonów.
- **Publiczność** – głosują wszyscy podłączeni uczniowie poza graczem, jeden głos na urządzenie, czas np. 20 s; wynik w procentach na projektorze i tablecie (z opcją „pokaż dopiero po zamknięciu”).
- **Telefon do przyjaciela** – gracz wskazuje ucznia, prowadzący zatwierdza; uczeń ma 30 s i wysyła odpowiedź + pewność. Wariant offline: sam licznik 30 s na projektorze (rozmowa na żywo w klasie).

---

## 5. Model danych (pliki JSON w `data/`)

```jsonc
// data/sets/biologia-7b.json
{
  "id": "biologia-7b",
  "name": "Biologia – klasa 7b",
  "questions": [
    { "id": "q1", "level": 1, "text": "Która organella jest „elektrownią” komórki?",
      "answers": { "A": "Jądro", "B": "Mitochondrium", "C": "Rybosom", "D": "Lizosom" },
      "correct": "B", "fiftyRemove": ["A", "D"], "note": "ATP", "image": null }
  ],
  "fff": [
    { "id": "f1", "type": "order", "text": "Ułóż od najmniejszego:",
      "answers": { "A": "Atom", "B": "Komórka", "C": "Tkanka", "D": "Narząd" },
      "order": ["A", "B", "C", "D"] }
  ]
}

// data/games/<id>.json – utworzona gra
{
  "id": "g_2026_11_27_1", "pin": "4821", "setId": "biologia-7b",
  "ladder": [ { "amount": 500 }, { "amount": 1000, "safe": true }, "..." ],
  "lifelines": ["fifty", "audience", "phone"],
  "settings": { "audienceSeconds": 20, "phoneSeconds": 30, "currency": "zł", "sounds": true },
  "history": [ /* rundy: gracz, pytania, użyte koła, wygrana */ ]
}
```

Stan gry na żywo jest trzymany w pamięci serwera i zapisywany do pliku po każdej zmianie, więc po restarcie laptopa da się wznowić grę.

**Zdarzenia Socket.IO (skrót):**

| Kierunek | Zdarzenie | Kto |
|---|---|---|
| klient → serwer | `join {role, pin, name, token}` | wszyscy |
| klient → serwer | `fff:answer {order}` | /play |
| klient → serwer | `seat:propose {letter}` · `seat:requestLifeline {type}` | /seat |
| klient → serwer | `audience:vote {letter}` · `phone:answer {letter, confidence}` | /play |
| klient → serwer | `host:action {type, ...}` (show, reveal, select, lock, lifeline, walkAway, next, undo) | /host |
| serwer → klient | `state {...}` – **pełny stan przefiltrowany pod rolę** (np. bez `correct` dla /seat, /play, /screen przed odkryciem) | wszyscy |
| serwer → klient | `audience:tally {A,B,C,D}` · `fff:results [...]` · `timer {...}` | wszyscy |

Wysyłanie całego stanu (zamiast małych zmian) upraszcza odzyskiwanie połączenia: każdy klient zawsze rysuje to, co dostał.

---

## 6. Interfejs – szkice

**Panel prowadzącego (laptop):**
```
┌──────────────────────────────────────────────────────────────────────────────┐
│ Droga do Miliona · Gra 4821 · Gracz: Ola K.   [Projektor ●] [Tablet ●] [32 ●]│
├───────────────────────────────────────────────────────────┬──────────────────┤
│ Pytanie 7 / 12 · za 40 000 zł ★                           │ 12  1 000 000    │
│ Która organella jest „elektrownią” komórki?               │ 11    500 000    │
│                                                           │ ...              │
│  A: Jądro          ✓ B: Mitochondrium                     │ ▶7     40 000 ★  │
│  C: Rybosom          D: Lizosom                           │  6     20 000    │
│                                                           │ ...              │
│ Propozycja z tabletu: B                                   │  2      1 000 ★  │
│                                                           │  1        500    │
│ [Pokaż pytanie] [Pokaż odp.] [Zaznacz: A B C D]           ├──────────────────┤
│ [OSTATECZNA ODPOWIEDŹ] [ODKRYJ] [Następne ▶]              │ Teraz: 20 000    │
│                                                           │ Po błędzie: 1 000│
│ Koła: [50:50] [Publiczność ▶ 20 s] [Telefon ▼ wybierz ucznia] │              │
│ [Gracz rezygnuje] [Wymień pytanie] [↶ Cofnij]             │                  │
└───────────────────────────────────────────────────────────┴──────────────────┘
```

**Tablet gracza:**
```
┌──────────────────────────────────────────┐
│  (50:50)  (👥)  (📞)          40 000 zł   │
│                                          │
│   Która organella jest „elektrownią”     │
│              komórki?                    │
│                                          │
│  ┌ A: Jądro ─────┐  ┌ B: Mitochondrium ┐ │
│  └───────────────┘  └──────────────────┘ │
│  ┌ C: Rybosom ───┐  ┌ D: Lizosom ──────┐ │
│  └───────────────┘  └──────────────────┘ │
│          [ drabinka ▸ ]                  │
└──────────────────────────────────────────┘
```

**Telefon ucznia (publiczność / głosowanie):**
```
┌──────────────────────┐
│ Głosowanie: 14 s     │
│ Która organella…     │
│ [   A: Jądro       ] │
│ [   B: Mitochondr. ] │
│ [   C: Rybosom     ] │
│ [   D: Lizosom     ] │
│ Twój głos: B ✓       │
└──────────────────────┘
```

**Projektor:** po lewej (≈70%) pytanie i 4 odpowiedzi z animacjami wjazdu i podświetleń, po prawej (≈30%) drabinka, nad nią ikony kół, a w trakcie kół nakładka z wykresem publiczności albo zegarem telefonu.

---

## 7. Struktura repozytorium

```
milionerzy-game/
├── package.json            # npm start → node server/index.js
├── server/
│   ├── index.js            # Express + Socket.IO, wypisanie adresów IP
│   ├── game.js             # maszyna stanów, zasady, drabinka, koła
│   ├── fff.js              # eliminacje + korekta ping
│   ├── store.js            # zapis/odczyt data/*.json
│   ├── filter.js           # stan przefiltrowany pod rolę (ukrywanie poprawnej odp.)
│   └── auth.js             # PIN gry, kody parowania, hasło organizatora
├── public/
│   ├── admin/   host/   screen/   seat/   play/    # po jednym index.html + .js
│   ├── shared/             # socket-client.js, ladder.js, style.css, sounds/
│   └── assets/             # własne grafiki, dźwięki CC0
├── data/
│   ├── sets/               # zestawy pytań (przykładowy zestaw w repo)
│   └── games/              # utworzone gry (gitignore)
├── test/                   # testy zasad gry i symulacja 30 klientów
└── docs/PLAN.md
```

---

## 8. Etapy budowy

| Etap | Zakres | Efekt do sprawdzenia |
|---|---|---|
| **M1** szkielet | Serwer, role, PIN, QR + IP, lobby na projektorze, dołączanie telefonów | 30 telefonów widać w lobby |
| **M2** gra główna | Maszyna stanów, panel prowadzącego, tablet, drabinka, kwoty gwarantowane, rezygnacja | Pełna gra jednej osoby od 500 do 1 000 000 |
| **M3** koła | 50:50, głosowanie publiczności, telefon do wybranego ucznia | Wykres z prawdziwych głosów |
| **M4** eliminacje | Pytanie „ułóż w kolejności”, pomiar czasu, tabela wyników, kolejne rundy | Zwycięzca automatycznie trafia na tablet |
| **M5** edytor | Menu organizatora, zestawy pytań, import/eksport CSV/JSON, ustawienia drabinki | Przygotowanie gry bez edycji plików |
| **M6** oprawa | Animacje projektora, dźwięki, pełny ekran, tryb ciemnej sali, odzyskiwanie po rozłączeniu | Próba generalna w klasie |
| **M7** (opcja) | Paczka `.exe`, wdrożenie online, historia gier / ranking klasy | – |

**Testy:** testy jednostkowe zasad (wypłaty, kwoty gwarantowane, 50:50, rezygnacja) oraz skrypt symulujący 30 telefonów i tablet (Socket.IO client), żeby sprawdzić eliminacje i głosowanie pod obciążeniem.

---

## 9. Źródła rozpoznania

- https://github.com/michael-rutledge/millionaire
- https://github.com/Muhammad-Talha-Ali/Who-wants-to-be-a-Millionaire-Unity-Multiplayer-Mirror-
- https://github.com/Nacho114/phd-defence-quiz-template
- https://github.com/prabapro/wwbam-quiz-host-panel
- https://github.com/MaxTheComputerer/multi-millionaire
- https://github.com/danielhagemann/CustomGameLobby
- https://github.com/alexbfree/fastest-finger-first
- https://github.com/Hubciosz/Milionerzy, https://github.com/nluczak/milionerzy, https://github.com/klimos/milion
- https://kacpra-gra.itch.io/milionerzy
- https://triviamaker.com/game-modes/presenter/, https://triviaanywhere.com
