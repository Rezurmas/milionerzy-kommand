# Klasowy teleturniej „drabinka do miliona” – rozpoznanie i plan

Dokument ma dwie części:
1. **Rozpoznanie** – co już istnieje w sieci i w jakim stopniu spełnia wymagania.
2. **Plan** – architektura, role i ekrany, przebieg gry, model danych, interfejs i etapy budowy.

> **Wersja 2 – zmiany względem wersji 1**
> - Aplikacja działa **na serwerze w internecie pod własną domeną** (HTTPS), a nie na laptopie w sieci lokalnej. QR zawiera adres domeny zamiast IP.
> - **Laptop prowadzącego i projektor to osobne urządzenia.** Projektor ma własny komputer z przeglądarką. Laptop prowadzącego nie jest podłączony do projektora.
> - **Prowadzący nie widzi poprawnej odpowiedzi.** Serwer nie wysyła jej do panelu prowadzącego aż do odkrycia. Prowadzący poznaje wynik w tej samej chwili co gracz i sala.
> - Rozdzielone role **organizatora** (przygotowuje pytania i widzi odpowiedzi) i **prowadzącego** (prowadzi grę, odpowiedzi nie widzi).

---

## 0. Wymagania

| # | Wymaganie |
|---|-----------|
| W1 | Menu organizatora: tworzę grę, dodaję i edytuję pytania, ustawiam drabinkę kwot |
| W2 | Po utworzeniu gry wyświetla się **kod QR + adres gry w domenie** (np. `https://milion.twojadomena.pl`), przez który wchodzą uczestnicy |
| W3 | **Runda eliminacyjna** (kto najszybciej i poprawnie odpowie, ten wchodzi do gry) |
| W4 | Pozostali uczestnicy zostają na stronie jako **publiczność** |
| W5 | **Tablet gracza** – pytanie pojawia się dopiero, gdy prowadzący je zatwierdzi |
| W6 | **Laptop prowadzącego** (osobne urządzenie) – pytanie, odpowiedzi, menu, koła: **50:50, pytanie do publiczności, telefon do przyjaciela**. **Bez poprawnej odpowiedzi** – prowadzący widzi ją dopiero po odkryciu |
| W7 | Gracz widzi pytania, prowadzący zaznacza odpowiedź / ostateczną odpowiedź |
| W8 | Drabinka do **1 000 000** z **kwotami gwarantowanymi** |
| W9 | Osobny widok **projektora** na **osobnym urządzeniu** (komputer przy projektorze) z animacjami pytań, drabinki i kół ratunkowych |
| W10 | Aplikacja **postawiona na serwerze pod własną domeną**, dostępna przez HTTPS |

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
| Komercyjne (TriviaMaker Presenter/Buzz, Kahoot, Trivia Anywhere) | Dwa ekrany (pilot prowadzącego + prezentacja), dołączanie z telefonu przez QR | Inny format, brak drabinki i kół ratunkowych, płatne lub wymagają konta | zamknięte |

### 1.2 W jakim stopniu spełniają wymagania

| Wymaganie | rutledge | Unity/Mirror | Nacho114 | prabapro |
|---|:-:|:-:|:-:|:-:|
| W1 edytor pytań w menu | ✗ | ✗ | ~ (plik) | ✓ (upload JSON) |
| W2 QR z adresem gry | ✗ (kod pokoju) | ✗ | ✓ | ✗ |
| W3 runda eliminacyjna | ✓ | ✓ | ✗ | ✗ |
| W4 publiczność na telefonach | ✓ | ✓ | ✓ | ✗ |
| W5 osobny tablet gracza | ✓ | ✓ | ✗ | ~ |
| W6 panel prowadzącego + 3 koła | ✓ | ✓ | ~ (klawiatura) | ✓ |
| W7 prowadzący zaznacza / zatwierdza | ~ | ? | ✓ | ✓ |
| W8 drabinka + kwoty gwarantowane | ✓ (stałe) | ✓ | ✓ | ✓ |
| W9 osobny widok projektora z animacją | ✗ | ✓ | ✓ | ✗ |
| W10 własny serwer + domena | ✓ (Node) | ✗ (aplikacja Unity) | ~ (statyczna strona + Cloudflare) | ✗ (Firebase) |
| Po polsku | ✗ | ✗ | ✗ | ✗ |
| Można legalnie przerobić | ✗ | ✗ | ? | ✗ |

Wymagania „prowadzący nie widzi poprawnej odpowiedzi” nie da się ocenić bez uruchomienia tych projektów. W teleturnieju TV prowadzący zwykle ją widzi, więc gotowe projekty raczej działają odwrotnie.

**Wniosek:** nie znalazłem gotowego projektu, który spełnia wszystkie wymagania. Najbliżej koncepcyjnie są *Millionaire With Friends* (logika gry i koła z udziałem prawdziwych ludzi) oraz projekt Unity (te same 4 role co u Ciebie), ale oba nie mają licencji, nie mają edytora pytań i nie są po polsku. Dlatego budujemy własną aplikację. Z tych projektów bierzemy **pomysły** (np. publiczność = inni uczniowie, telefon = wybrany uczeń), a nie kod.

> **Zastrzeżenie:** „Milionerzy” / „Who Wants to Be a Millionaire?” to zastrzeżony format (Sony / TVN). Mechanika (drabinka, koła, kwoty gwarantowane) jest wolna do użycia, ale **nie kopiujemy nazwy, logo, muzyki ani dokładnego wyglądu programu**. Aplikacja dostaje własną nazwę roboczą (np. **„Droga do Miliona”**), własną grafikę i darmowe dźwięki (CC0). Z tego samego powodu domena nie powinna zawierać słowa „milionerzy”.

---

## 2. Architektura

```
                           ┌──────────────────────────────────────────────┐
                           │  SERWER (VPS) – https://milion.twojadomena.pl │
                           │  Caddy (HTTPS, certyfikat Let's Encrypt)      │
                           │      └─► Node.js + Express + Socket.IO :3000  │
                           │          SQLite: data/app.db                  │
                           └──────────────────────┬───────────────────────┘
                                         internet (HTTPS / WSS)
      ┌───────────────┬──────────────────┬────────┴─────────┬───────────────────┐
      ▼               ▼                  ▼                  ▼                   ▼
   /admin           /host             /screen             /seat               /play
   ORGANIZATOR      LAPTOP            KOMPUTER PRZY       TABLET GRACZA       TELEFONY UCZNIÓW
   pytania, drabin- PROWADZĄCEGO      PROJEKTORZE         gorący fotel        (Wi-Fi szkoły
   ka, tworzenie    sterowanie grą,   pełny ekran,        pytanie, koła,      lub LTE)
   gry (z dowolne-  BEZ poprawnej     animacje            drabinka            eliminacje →
   go miejsca,      odpowiedzi                                                publiczność,
   przed lekcją)                                                              telefon do przyj.
```

- **Jeden serwer w internecie pod własną domeną.** Każde urządzenie łączy się z nim przez przeglądarkę – nie trzeba nic instalować w szkole, a urządzenia nie muszą być w tej samej sieci.
- **Cztery osobne urządzenia w sali:** laptop prowadzącego, komputer podłączony do projektora, tablet gracza, telefony uczniów. Laptop prowadzącego **nie jest** podłączony do projektora, więc sala nigdy nie zobaczy panelu sterowania.
- **Serwer jest jedynym źródłem prawdy** (stan gry, poprawna odpowiedź, czasy w eliminacjach). Klienci tylko wyświetlają stan i wysyłają akcje. To serwer porównuje zablokowaną odpowiedź z poprawną (patrz 2.4).
- **Komunikacja w czasie rzeczywistym:** Socket.IO (WebSocket przez WSS, automatyczne przejście na long-polling, gdy sieć szkolna blokuje WebSockety, ponowne łączenie). Gdy dowolne urządzenie się rozłączy, po powrocie dostaje aktualny stan.
- **Frontend:** zwykły HTML + CSS + JavaScript, bez kroku budowania, serwowany przez ten sam serwer. Animacje w CSS (transitions/keyframes).
- **Kod QR** generowany na serwerze (pakiet `qrcode`) z adresem `https://milion.twojadomena.pl/play?pin=482193`, więc uczeń nie musi wpisywać ani adresu, ani PIN-u.
- **Dane:** SQLite (jeden plik, `better-sqlite3`) – konta, zestawy pytań, gry, historia. Stan gry na żywo w pamięci serwera, zapisywany do bazy po każdej zmianie (wznowienie po restarcie serwera).

### 2.1 Serwer i domena

| Element | Wybór | Uwagi |
|---|---|---|
| Serwer | Najmniejszy VPS z Linuksem (1 vCPU, 1 GB RAM) u dowolnego dostawcy, najlepiej z centrum danych w Polsce lub w Niemczech | Klasa 30–40 urządzeń to bardzo mały ruch. Bliskie centrum danych = mniejsze opóźnienia w eliminacjach |
| Domena | Subdomena własnej domeny, np. `milion.twojadomena.pl` | W DNS rekord **A** (i ewentualnie **AAAA**) na adres IP serwera |
| HTTPS | **Caddy** jako reverse proxy – sam pobiera i odnawia certyfikat Let's Encrypt, sam przepuszcza WebSockety | HTTPS jest konieczny: hasła, tokeny i przeglądarki mobilne (pełny ekran, `localStorage`) |
| Uruchomienie | **Docker Compose**: kontener `app` (Node) + kontener `caddy` | `docker compose up -d`, aktualizacja: `git pull && docker compose up -d --build` |
| Kopie zapasowe | Codziennie `sqlite3 app.db ".backup"` do katalogu kopii (cron), opcjonalnie wysyłka poza serwer | Zestawy pytań to praca nauczyciela – nie mogą zginąć |
| Monitoring | Endpoint `/health` + darmowy monitor dostępności (powiadomienie e-mailem) | Sprawdzenie przed lekcją, że serwer działa |

Przykładowy `Caddyfile`:
```
milion.twojadomena.pl {
    encode gzip
    reverse_proxy app:3000
}
```

Alternatywa bez własnego VPS: platforma typu Fly.io / Railway z podpiętą własną domeną. Warunek: **jedna instancja** aplikacji (stan gry jest w pamięci) i **bez usypiania** w czasie bezczynności. Plan B na awarię internetu w szkole: ten sam obraz Dockera da się uruchomić na laptopie w sieci lokalnej (`docker compose -f compose.local.yml up`), wtedy QR pokazuje IP laptopa.

### 2.2 Sieć w szkole

| Sytuacja | Rozwiązanie |
|---|---|
| Szkolne Wi-Fi z dostępem do internetu | Wszystkie urządzenia łączą się z domeną. Izolacja klientów w Wi-Fi nie przeszkadza, bo urządzenia nie rozmawiają ze sobą, tylko z serwerem |
| Uczniowie bez dostępu do szkolnego Wi-Fi | Telefony na danych komórkowych (LTE) – ruch jest mały (kilkadziesiąt kB na grę) |
| Szkolny filtr blokuje nieznane domeny lub WebSockety | Poprosić administratora o dopisanie domeny do listy dozwolonych; Socket.IO sam przejdzie na long-polling |
| Komputer przy projektorze | Dowolny komputer z aktualną przeglądarką (szkolny PC, mini-PC, drugi laptop). Musi mieć internet |

### 2.3 Dostęp do ról

Serwer jest publiczny, więc żaden widok nie może się opierać na „wejściu z localhost”.

| Widok | Kto | Jak się wchodzi |
|---|---|---|
| `/admin` | **Organizator** (np. nauczyciel przygotowujący pytania) | Login + hasło (hash `argon2`/`bcrypt`), sesja w ciasteczku `HttpOnly; Secure`. Tylko tu widać poprawne odpowiedzi |
| `/host` | **Prowadzący** | **Link prowadzącego** z jednorazowym tajnym tokenem, wygenerowany przez organizatora przy tworzeniu gry (można też pokazać jako QR do zeskanowania laptopem/telefonem). Prowadzący nie ma dostępu do edytora pytań |
| `/screen` | Komputer przy projektorze | Urządzenie otwiera `/screen` i pokazuje **kod parowania** (6 znaków). Prowadzący wpisuje go w panelu: „Połącz urządzenie → Projektor” |
| `/seat` | Tablet gracza | Tak samo jak projektor: `/seat` → kod parowania → prowadzący przypisuje „Tablet gracza” |
| `/play` | Uczniowie | QR z adresem i **PIN-em gry** (6 cyfr) + imię (nick) |

- Każde urządzenie dostaje token w `localStorage`, więc po odświeżeniu strony wraca na swoje miejsce (uczeń nie traci miejsca w grze).
- **Ochrona przed obcymi z internetu:** PIN 6-cyfrowy, ograniczenie prób dołączenia (rate limit na IP), prowadzący może zamknąć lobby („Zablokuj dołączanie”) i wyrzucić uczestnika. Gra wygasa po zakończeniu lub po 12 h bezczynności.
- Tokeny parowania i link prowadzącego są ważne tylko dla jednej gry.

### 2.4 Poprawna odpowiedź – kto i kiedy ją dostaje

Zasada: **poprawna odpowiedź nie opuszcza serwera, dopóki prowadzący nie kliknie „Odkryj”** – również do panelu prowadzącego. Nie wystarczy jej ukryć w CSS, bo dałoby się ją podejrzeć w narzędziach przeglądarki.

| Dane | /admin (edytor) | /host | /screen | /seat | /play |
|---|:-:|:-:|:-:|:-:|:-:|
| Treść pytania i odpowiedzi A–D | ✓ | ✓ od `Q_READY` (podgląd przed pokazaniem) | po „Pokaż” | po „Pokaż” | po „Pokaż” |
| Poprawna odpowiedź (`correct`) | ✓ (poza grą na żywo) | **dopiero w `Q_REVEAL`** | w `Q_REVEAL` | w `Q_REVEAL` | w `Q_REVEAL` |
| Które odpowiedzi usuwa 50:50 (`fiftyRemove`) | ✓ | dopiero po użyciu koła | jw. | jw. | jw. |
| Kolejność w eliminacjach (`order`) | ✓ | po zamknięciu eliminacji | jw. | jw. | jw. |
| Notatka / ciekawostka (`note`) | ✓ | w `Q_REVEAL` | – | – | – |

Konsekwencje dla gry:
- **„Odkryj”**: serwer porównuje zablokowaną odpowiedź z `correct` i rozsyła wynik (dobrze / źle + poprawna litera) do wszystkich naraz. Prowadzący reaguje razem z salą.
- **50:50** liczy serwer; nikt wcześniej nie wie, które dwie odpowiedzi znikną.
- **Eliminacje** ocenia serwer; prowadzący widzi tylko tabelę czasów i to, czy odpowiedź była poprawna, już po zamknięciu rundy.
- **„Cofnij”** cofa ostatnie zaznaczenie albo blokadę odpowiedzi – działa do kliknięcia „Odkryj”. Po odkryciu wyniku nie da się go zmienić (korekta wyniku hasłem organizatora – na później).
- **Zestaw w użyciu jest zablokowany w edytorze** na czas gry na żywo: organizator nie widzi w nim poprawnych odpowiedzi i nie może go edytować, dopóki gra trwa. To ważne, gdy organizator i prowadzący to ta sama osoba.
- Nadal nie da się ukryć odpowiedzi przed kimś, kto **sam pisał pytania**. Jeśli prowadzący ma nie znać odpowiedzi, pytania przygotowuje inna osoba albo prowadzący importuje gotowy zestaw (CSV/JSON) bez jego przeglądania – import nie pokazuje treści.

---

## 3. Role i ekrany – co kto widzi

### 3.1 Organizator – `/admin` (przed grą, z dowolnego komputera)
- **Zestawy pytań:** lista, dodaj / edytuj / usuń / duplikuj; import i eksport **JSON** i **CSV** (do przygotowania w Excelu / Arkuszach). Import „na ślepo” – bez wyświetlania treści.
- **Edytor pytania:** treść, odpowiedzi A–D, poprawna, poziom trudności (1–12), opcjonalnie obrazek (upload na serwer), przypisane „dwie błędne do 50:50” (albo losowo).
- **Pytania eliminacyjne:** osobna lista (typ „ułóż w kolejności” albo „pierwsza poprawna odpowiedź”).
- **Drabinka:** liczba szczebli (domyślnie 12), kwoty, które szczeble są **gwarantowane**, waluta / jednostka (zł, pkt).
- **Ustawienia gry:** włączone koła, czas głosowania publiczności, czas telefonu (30 s), limit czasu na pytanie (opcjonalnie), dźwięki tak/nie.
- **Utwórz grę** → serwer nadaje PIN i pokazuje **link prowadzącego** (i jego QR) do przekazania prowadzącemu.
- **Historia gier:** wyniki, użyte koła, zwycięzcy.

### 3.2 Lobby (projektor + laptop prowadzącego)
- Projektor: duży **QR**, adres `milion.twojadomena.pl`, **PIN gry** i lista dołączonych imion pojawiająca się na żywo.
- Panel prowadzącego: lista uczestników (wyrzuć / zmień nick), **„Połącz urządzenie”** (wpisanie kodu z projektora i z tabletu), status urządzeń (połączony / nie), „Zablokuj dołączanie”, przycisk **„Start eliminacji”**.

### 3.3 Prowadzący – `/host` (własny laptop, w trakcie gry)
- Aktualne pytanie i odpowiedzi A–D **bez oznaczenia poprawnej** (podgląd, zanim pokaże je sali, żeby mógł je przeczytać na głos).
- Przyciski sterujące krok po kroku: **Pokaż pytanie → Pokaż odpowiedzi (po kolei) → Zaznacz A/B/C/D → Ostateczna odpowiedź (zablokuj) → Odkryj → Następne pytanie**.
- Odpowiedź wskazaną na tablecie widać jako „propozycję gracza”. Prowadzący ją akceptuje albo zaznacza sam (gracz może odpowiadać ustnie).
- Po **Odkryj** panel pokazuje wynik (dobrze / źle), poprawną literę i notatkę / ciekawostkę do przeczytania.
- Koła ratunkowe: **50:50**, **Publiczność** (start/stop głosowania, pokaż wynik), **Telefon** (wybór ucznia z listy, start 30 s).
- **Gracz rezygnuje** (zabiera bieżącą kwotę), **Wymień pytanie** (awaryjnie, np. literówka lub obraźliwa treść – serwer losuje inne z tego samego poziomu), **Cofnij** (zaznaczenie lub blokadę, do odkrycia).
- Podgląd drabinki, kwoty gwarantowanej i tego, „co gracz zabierze teraz / po błędzie”.
- Mini-podgląd tego, co jest teraz na projektorze i na tablecie (te same dane co tam, więc też bez poprawnej odpowiedzi).

### 3.4 Tablet gracza – `/seat`
- Pytanie i odpowiedzi **pojawiają się dopiero po zatwierdzeniu przez prowadzącego**.
- Gracz dotyka odpowiedzi → **propozycja** (pomarańczowa ramka) widoczna u prowadzącego. Blokadę i odkrycie robi prowadzący.
- Ikony kół (dostępne / zużyte); gracz może **poprosić** o koło, a prowadzący zatwierdza.
- Drabinka z bieżącym szczeblem i kwotami gwarantowanymi, wynik publiczności (wykres), licznik telefonu.

### 3.5 Uczestnicy / publiczność – `/play` (telefony)
1. **Dołączenie:** skan QR (PIN wpisany automatycznie) + imię → „Czekaj na start”.
2. **Eliminacje:** pytanie z 4 odpowiedziami do **ułożenia w kolejności** (dotknij w kolejności A→D) lub jedna odpowiedź → „Wyślij”. Serwer mierzy czas.
3. **Po eliminacjach:** zwycięzca widzi „Siadasz na gorącym fotelu – podejdź do tabletu”, pozostali przechodzą w **tryb publiczności**:
   - widzą bieżące pytanie (bez poprawnej odpowiedzi) i drabinkę,
   - przy kole **„Pytanie do publiczności”** dostają przyciski A–D i licznik czasu,
   - wybrany uczeń przy kole **„Telefon do przyjaciela”** dostaje na swoim telefonie ekran „Dzwoni do Ciebie [imię]!” z pytaniem, 30 s, wyborem odpowiedzi i suwakiem pewności (%).
4. Po zakończeniu gry gracza: **kolejna runda eliminacyjna** wśród pozostałych (dotychczasowy gracz wypada z puli).

### 3.6 Projektor – `/screen` (osobny komputer przy projektorze)
- Pełny ekran (F11 / przycisk), proporcje 16:9, czytelność z końca sali. Po sparowaniu ekran nie wymaga obsługi – wszystkim steruje prowadzący ze swojego laptopa.
- Blokada wygaszacza ekranu (Wake Lock API) i automatyczne ponowne łączenie.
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
            │                                ▼  │                                  serwer porównuje z correct ────────┤
            │                     LIFELINE_5050 / LIFELINE_AUDIENCE / LIFELINE_PHONE                  ┌──dobrze──────┤
            │                                                                                         ▼              │źle
            │                                                                             (ostatnie? WIN)            ▼
            │                                                                             Q_READY (następne)     GAME_OVER
            │                                       rezygnacja ─────────────────────────────────────────────────► (kwota)
            └──────────────────── nowa eliminacja z pozostałymi ◄──────────────────────────── GAME_OVER / WIN
```

Pole `correct` jest dołączane do stanu wysyłanego klientom (w tym `/host`) dopiero w `Q_REVEAL`.

**Zasady wypłaty:**
- Dobra odpowiedź → gracz przechodzi na kolejny szczebel.
- Zła odpowiedź → gracz zabiera **ostatnią osiągniętą kwotę gwarantowaną** (albo 0).
- Rezygnacja przed zablokowaniem odpowiedzi → gracz zabiera **bieżącą kwotę**.
- Domyślna drabinka (12 szczebli, edytowalna):
  `500 · 1 000★ · 2 000 · 5 000 · 10 000 · 20 000 · 40 000★ · 75 000 · 125 000 · 250 000 · 500 000 · 1 000 000` (★ = gwarantowana)

**Eliminacje – uczciwy pomiar czasu przez internet:**
- Serwer wysyła pytanie do wszystkich naraz i zapisuje `t0`. Czas każdego ucznia = czas odbioru odpowiedzi − `t0` − połowa jego ping (RTT).
- Przez internet opóźnienia są większe i bardziej zmienne niż w sieci lokalnej (Wi-Fi vs LTE), dlatego RTT jest mierzony **co kilka sekund przez całe lobby**, a do korekty bierzemy **medianę**.
- Dodatkowo telefon wysyła swój zmierzony czas od wyświetlenia pytania do kliknięcia; serwer używa go tylko do sprawdzenia, czy nie odbiega od czasu serwerowego bardziej niż o RTT (ochrona przed oszustwem).
- Wygrywa najszybsza **w pełni poprawna** odpowiedź. Remis do 100 ms rozstrzyga prowadzący (losowanie lub dogrywka), a jeśli nikt nie odpowie dobrze, prowadzący puszcza kolejne pytanie eliminacyjne.
- Projektor pokazuje listę z czasami i animację „kto pierwszy”.

**Koła ratunkowe:**
- **50:50** – serwer usuwa 2 błędne (przypisane w pytaniu albo losowe) i rozsyła to do wszystkich, także do prowadzącego.
- **Publiczność** – głosują wszyscy podłączeni uczniowie poza graczem, jeden głos na urządzenie (token), czas np. 20 s; wynik w procentach na projektorze, tablecie i u prowadzącego (z opcją „pokaż dopiero po zamknięciu”).
- **Telefon do przyjaciela** – gracz wskazuje ucznia, prowadzący zatwierdza; uczeń ma 30 s i wysyła odpowiedź + pewność. Wariant bez telefonu: sam licznik 30 s na projektorze (rozmowa na żywo w klasie).

---

## 5. Model danych (SQLite na serwerze)

```
users        (id, login, password_hash, role = 'organizer', created_at)
question_sets(id, owner_id, name, locked_by_game_id NULL, updated_at)
questions    (id, set_id, level, text, a, b, c, d, correct, fifty_remove, note, image)
fff_questions(id, set_id, type = 'order' | 'single', text, a, b, c, d, answer)
games        (id, set_id, owner_id, pin, host_token_hash, ladder_json, settings_json,
              status, state_json, created_at, ended_at)
devices      (token_hash, game_id, role = 'screen' | 'seat' | 'play', name, last_seen)
rounds       (id, game_id, player_name, questions_json, lifelines_used, won_amount)
```

Format importu / eksportu zestawu (JSON, ten sam co w wersji 1):
```jsonc
{
  "name": "Biologia – klasa 7b",
  "questions": [
    { "level": 1, "text": "Która organella jest „elektrownią” komórki?",
      "answers": { "A": "Jądro", "B": "Mitochondrium", "C": "Rybosom", "D": "Lizosom" },
      "correct": "B", "fiftyRemove": ["A", "D"], "note": "ATP", "image": null }
  ],
  "fff": [
    { "type": "order", "text": "Ułóż od najmniejszego:",
      "answers": { "A": "Atom", "B": "Komórka", "C": "Tkanka", "D": "Narząd" },
      "order": ["A", "B", "C", "D"] }
  ]
}
```

Ustawienia gry (`settings_json`): `{ "lifelines": ["fifty","audience","phone"], "audienceSeconds": 20, "phoneSeconds": 30, "currency": "zł", "sounds": true }`.

**REST (tylko organizator, sesja w ciasteczku):** `POST /api/login`, `GET/POST/PUT/DELETE /api/sets…`, `POST /api/sets/:id/import`, `GET /api/sets/:id/export`, `POST /api/games` (zwraca PIN i link prowadzącego), `GET /api/games/:id/history`.

**Zdarzenia Socket.IO (skrót):**

| Kierunek | Zdarzenie | Kto |
|---|---|---|
| klient → serwer | `join {role, pin \| hostToken \| pairCode, name, token}` | wszyscy |
| klient → serwer | `pair:assign {code, role}` | /host (przypisanie projektora i tabletu) |
| klient → serwer | `fff:answer {order}` | /play |
| klient → serwer | `seat:propose {letter}` · `seat:requestLifeline {type}` | /seat |
| klient → serwer | `audience:vote {letter}` · `phone:answer {letter, confidence}` | /play |
| klient → serwer | `host:action {type, ...}` (show, showAnswers, select, lock, reveal, lifeline, walkAway, replace, undo, next) | /host |
| serwer → klient | `state {...}` – **pełny stan przefiltrowany pod rolę**; `correct`, `fiftyRemove`, `order` i `note` usuwane dla **wszystkich ról, łącznie z /host**, aż do odpowiedniego momentu (tabela w 2.4) | wszyscy |
| serwer → klient | `audience:tally {A,B,C,D}` · `fff:results [...]` · `timer {...}` · `ping` | wszyscy |

Wysyłanie całego stanu (zamiast małych zmian) upraszcza odzyskiwanie połączenia: każdy klient zawsze rysuje to, co dostał. Filtr (`server/filter.js`) działa na zasadzie **listy dozwolonych pól** dla roli i stanu – nowe pole nie wycieknie przypadkiem.

---

## 6. Interfejs – szkice

**Panel prowadzącego (laptop) – przed odkryciem:**
```
┌──────────────────────────────────────────────────────────────────────────────┐
│ Droga do Miliona · Gra 482193 · Gracz: Ola K.  [Projektor ●] [Tablet ●] [32 ●]│
├───────────────────────────────────────────────────────────┬──────────────────┤
│ Pytanie 7 / 12 · za 40 000 zł ★                           │ 12  1 000 000    │
│ Która organella jest „elektrownią” komórki?               │ 11    500 000    │
│                                                           │ ...              │
│  A: Jądro            B: Mitochondrium                     │ ▶7     40 000 ★  │
│  C: Rybosom          D: Lizosom                           │  6     20 000    │
│                                                           │ ...              │
│ Poprawna odpowiedź: 🔒 ukryta do odkrycia                 │  2      1 000 ★  │
│ Propozycja z tabletu: B                                   │  1        500    │
│                                                           ├──────────────────┤
│ [Pokaż pytanie] [Pokaż odp.] [Zaznacz: A B C D]           │ Teraz: 20 000    │
│ [OSTATECZNA ODPOWIEDŹ] [ODKRYJ] [Następne ▶]              │ Po błędzie: 1 000│
│ Koła: [50:50] [Publiczność ▶ 20 s] [Telefon ▼ wybierz ucznia]                │
│ [Gracz rezygnuje] [Wymień pytanie] [↶ Cofnij]                                │
└──────────────────────────────────────────────────────────────────────────────┘
```
Po **Odkryj** w miejscu kłódki pojawia się: „✓ Dobrze – B: Mitochondrium · Ciekawostka: ATP”.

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

**Projektor (osobny komputer):** po lewej (≈70%) pytanie i 4 odpowiedzi z animacjami wjazdu i podświetleń, po prawej (≈30%) drabinka, nad nią ikony kół, a w trakcie kół nakładka z wykresem publiczności albo zegarem telefonu. Przed sparowaniem: duży kod parowania i napis „Wpisz ten kod w panelu prowadzącego”.

---

## 7. Struktura repozytorium

```
milionerzy-game/
├── package.json            # npm start → node server/index.js
├── Dockerfile              # obraz aplikacji (Node LTS, bez kroku budowania frontu)
├── compose.yml             # app + caddy, wolumeny: data/, caddy_data
├── compose.local.yml       # plan B: sama aplikacja na laptopie w sieci lokalnej
├── Caddyfile               # domena → reverse_proxy app:3000
├── .env.example            # DOMAIN, SESSION_SECRET, ADMIN_LOGIN (bez prawdziwych haseł)
├── server/
│   ├── index.js            # Express + Socket.IO, /health
│   ├── game.js             # maszyna stanów, zasady, drabinka, koła, ocena odpowiedzi
│   ├── fff.js              # eliminacje + korekta ping (mediana RTT)
│   ├── db.js               # SQLite (better-sqlite3), migracje
│   ├── api.js              # REST dla organizatora (zestawy, import/eksport, gry)
│   ├── filter.js           # stan przefiltrowany pod rolę (lista dozwolonych pól)
│   └── auth.js             # hasło organizatora, link prowadzącego, kody parowania, PIN, rate limit
├── public/
│   ├── admin/   host/   screen/   seat/   play/    # po jednym index.html + .js
│   ├── shared/             # socket-client.js, ladder.js, style.css, sounds/
│   └── assets/             # własne grafiki, dźwięki CC0
├── data/                   # app.db, uploads/ (gitignore), przykładowy zestaw JSON w repo
├── scripts/
│   ├── backup.sh           # kopia bazy (cron)
│   └── create-admin.js     # założenie konta organizatora
├── test/                   # testy zasad gry, test filtra, symulacja 30 klientów
└── docs/techniczne/PLAN.md, docs/DEPLOY.md
```

---

## 8. Etapy budowy

| Etap | Zakres | Efekt do sprawdzenia |
|---|---|---|
| **M0** serwer | VPS, rekord DNS dla subdomeny, Docker Compose, Caddy z HTTPS, `/health`, kopie zapasowe | `https://milion.twojadomena.pl/health` odpowiada z zielonym certyfikatem |
| **M1** szkielet | Konto organizatora, tworzenie gry, PIN, link prowadzącego, parowanie projektora i tabletu kodem, QR z domeną, lobby na projektorze, dołączanie telefonów | 30 telefonów (Wi-Fi i LTE) widać w lobby na osobnym komputerze z projektorem |
| **M2** gra główna | Maszyna stanów, panel prowadzącego **bez poprawnej odpowiedzi**, ocena na serwerze, tablet, drabinka, kwoty gwarantowane, rezygnacja | Pełna gra jednej osoby od 500 do 1 000 000; w narzędziach przeglądarki na `/host` nie ma pola `correct` przed odkryciem |
| **M3** koła | 50:50, głosowanie publiczności, telefon do wybranego ucznia | Wykres z prawdziwych głosów |
| **M4** eliminacje | Pytanie „ułóż w kolejności”, pomiar czasu z korektą RTT, tabela wyników, kolejne rundy | Zwycięzca automatycznie trafia na tablet |
| **M5** edytor | Menu organizatora, zestawy pytań, import/eksport CSV/JSON, ustawienia drabinki, blokada zestawu w trakcie gry | Przygotowanie gry bez edycji plików |
| **M6** oprawa | Animacje projektora, dźwięki, pełny ekran, Wake Lock, tryb ciemnej sali, odzyskiwanie po rozłączeniu | Próba generalna w klasie |
| **M7** (opcja) | Kilku organizatorów (każdy swoje zestawy), historia gier / ranking klasy, plan B lokalny | – |

Wdrożenie na serwer jest na początku (M0), żeby od pierwszego etapu testować w prawdziwych warunkach: przez internet, z osobnymi urządzeniami.

**Testy:**
- testy jednostkowe zasad (wypłaty, kwoty gwarantowane, 50:50, rezygnacja, ocena odpowiedzi),
- **test filtra stanu**: dla każdej roli i każdego stanu gry sprawdza, że `correct`, `fiftyRemove`, `order` i `note` nie pojawiają się przed czasem (w tym dla `/host`),
- skrypt symulujący 30 telefonów, tablet i projektor (Socket.IO client) uruchamiany na serwerze docelowym, żeby sprawdzić eliminacje i głosowanie pod obciążeniem przez internet.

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
