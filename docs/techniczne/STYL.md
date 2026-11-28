# Styl „Droga do Miliona”

Makiety: tablica Design „Droga do Miliona – ekrany” (projektor, lobby, publiczność, tablet, panel prowadzącego, 3 ekrany telefonu, karta stylu). Kod stylu: `public/shared/style.css`.

## 1. Inspiracja i co z niej bierzemy

Punkt wyjścia to klasyczny telewizyjny teleturniej z drabinką kwot. Jego cechy:
- **Ciemny granat i punktowe światło studia** w tle.
- **Wydłużone pola** pytania i odpowiedzi z **chromowaną, srebrną ramką z połyskiem** i granatowym gradientem w środku.
- **Pozioma metalowa linia** biegnie przez wszystkie pola od krawędzi do krawędzi ekranu.
- Pytanie na środku, pod nim **odpowiedzi 2×2**.
- **Litera „A:” w kolorze złotym**, tekst **biały, pogrubiony, z cieniem**.
- **Zaznaczona** odpowiedź robi się **pomarańczowa**, **poprawna** – **zielona**.

**Nasza wersja** (nie kopiujemy wyglądu programu): zostają kolory, szyna i układ 2×2, ale
- pola mają **ścięte dwa narożniki** (lewy górny i prawy dolny) zamiast sześciokąta ze szpiczastymi końcami,
- szyna jest **złota**, nie srebrna,
- własne logo i nazwa, własny font (Barlow Semi Condensed, licencja OFL, hostowany lokalnie),
- **lekkie postarzenie**: chromowany połysk na ramce, jaśniejszy pas w górnej połowie pola, cień pod tekstem, poświata szyny. Ma to przypominać telewizję z przełomu wieków, ale **minimalnie** – bez szumu, bez przesadnych odblasków.

## 2. Kolory (tokeny w `style.css`)

| Rola | Token | Wartość |
|---|---|---|
| Tło | `--c-ground` | `#050824` |
| Światło punktowe | `--c-spot` | `#22359A` |
| Pole – góra / dół gradientu | `--c-panel` / `--c-navy` | `#1A2F8C` / `#0B1650` |
| Ramka pola (chrom) | `--c-frame` | `#8FA6E0` |
| Złoto (litery, kwoty, napisy) | `--c-gold` | `#F2B544` |
| Szyna | `--c-rail` / `--c-gold-soft` | `#C9A85A` / `#E9D29A` |
| Zaznaczona / ostateczna | `--g-locked` | `#FFB547 → #E8890C`, tekst `#2A1600` |
| Poprawna | `--g-ok` | `#2BA84E → #15702F`, tekst biały, ikona ✓ |
| Błędna | `--g-bad` | `#B3262A → #7A1418`, tekst biały, ikona ✗ |
| Usunięta / zużyte | `--c-gone` | `#0A0F33` |

Pomarańcz (jasny) i zieleń (ciemna) różnią się też jasnością, a poprawna/błędna mają ikonę – rozróżnią je też osoby z zaburzeniami widzenia barw.

## 3. Typografia
- Jeden font: **Barlow Semi Condensed** 500 / 600 / 700.
- Projektor (1920×1080): pytanie 44–52 px, odpowiedzi 36–40 px, kwota bieżąca 88+ px, drabinka 28–30 px. Czytelne z końca sali.
- Tablet: pytanie 34 px, odpowiedzi 30 px. Telefon: pytanie 21–24 px, odpowiedzi 22–24 px.
- Napisy pomocnicze: wersaliki z rozstrzeleniem (`letter-spacing: .12–.3em`), kolor `--c-muted`.
- Kwoty: spacja twarda co 3 cyfry (`Milion.fmt.money`), cyfry tabelaryczne.

## 4. Komponenty (`style.css`)
| Klasa | Użycie |
|---|---|
| `.lz > .lz-in` | pole ze ściętymi narożnikami; `.lz` = ramka, `.lz-in` = wnętrze |
| `.lz--proposal` `.lz--selected` `.lz--locked` `.lz--correct` `.lz--wrong` `.lz--gone` `.lz--dim` `.lz--gold` | stany pola |
| `.lz--flash` (z `.lz--correct`) | miganie poprawnej po odkryciu |
| `.lz-letter`, `.lz-text` | „A:” i treść odpowiedzi |
| `.rail-row` | wiersz ze złotą szyną za polami |
| `.answers > .answers-row > .lz` | siatka odpowiedzi 2×2 |
| `.ladder > .ladder-step(.is-safe .is-passed .is-current .is-won)` | drabinka (od dołu do góry: `column-reverse`) |
| `.lifelines > .lifeline.lz(.is-used .is-active .is-requested)` | koła ratunkowe |
| `.btn(.btn--primary .btn--ok .btn--danger .btn--ghost .btn--sm)` | przyciski paneli |
| `.card`, `.label`, `.money`, `.dot.is-on` | panele prowadzącego i organizatora |
| `.anim-fade` `.anim-rise` `.anim-left` `.anim-right` `.anim-pop` | proste wejścia |

## 5. Logo i tło
- **Logo:** wszystkie ekrany wczytują `/assets/logo`. Serwer zwraca pierwszy istniejący plik z `public/assets/logo.png`, `logo.webp`, `logo.svg` (teraz tymczasowe `logo.svg`). Własne logo = wrzucenie `logo.png` obok, bez zmian w kodzie.
- **Logo w tle projektora:** w pustym polu nad pytaniem (1254 × 384 px sceny 1920×1080, x 60–1314, y 176–560) logo ma najwyżej 1100 × 340 px i przezroczystość 18 %. Nakładki kół (publiczność, głos sali, telefon), obrazek pytania i karty końca rundy gaszą je. Przy długim pytaniu pole maleje do 220 px. Plik źródłowy: poziome 2200 × 680 px albo kwadratowe 680 × 680 px, PNG z przezroczystym tłem (albo SVG).
- **Tło:** w `style.css` jest zmienna `--bg-image: none`. Po dodaniu pliku `public/assets/tlo.jpg` ustaw w `:root`:
  `--bg-image: linear-gradient(rgba(5,8,36,.55), rgba(5,8,36,.55)), url('/assets/tlo.jpg');`
  Granatowa warstwa 55% przyciemnia zdjęcie tak, że napisy bez pola (imię gracza, podpisy) zachowują kontrast ≥ 4,5:1. Jaśniejsze zdjęcie = mocniejsza warstwa (do .7). Gradient sceny zostaje pod spodem jako zapas.
- **Logo – proporcje:** ekrany ograniczają logo wysokością i szerokością (`max-height` / `max-width`), więc pasuje logo poziome i kwadratowe. Najlepiej SVG z tekstem zamienionym na krzywe albo PNG z przezroczystym tłem (2200 × 680 px dla logo poziomego). Napis w SVG wczytanym przez `<img>` nie widzi fontów strony.
- Ekrany nie mogą zakładać konkretnego wyglądu tła – tekst musi być czytelny na ciemnym, zróżnicowanym obrazie (dlatego pola mają pełne wypełnienie, a nie przezroczyste).

## 6. Ruch – czasy animacji (wspólne dla wszystkich ekranów)

| Moment | Czas | Jak |
|---|---|---|
| Wjazd pytania | 600 ms | pole wysuwa się od dołu + szyna „rozjeżdża się” od środka |
| Kolejna odpowiedź | 350 ms | A i C z lewej, B i D z prawej |
| Zaznaczenie | 180 ms | zmiana na pomarańcz, krótki rozbłysk |
| Ostateczna odpowiedź | pulsowanie 1,1 s w pętli (w suspensie przyspiesza do 0,55 s) | aż do wyniku |
| Suspens po „Odkryj” | `revealDelayMs` (domyślnie 2,5 s) × 0,6 / 1 / 1,6 zależnie od szczebla (`suspenseByLevel`); koniec = `revealAt` z serwera | narastający dźwięk, przyciemnienie reszty |
| Odkrycie poprawnej | 4 mignięcia po 320 ms | zielone pole, potem przesunięcie drabinki (900 ms) |
| Odkrycie błędnej | 600 ms | czerwone pole zaznaczonej + zielone poprawnej |
| 50:50 | 500 ms | dwie odpowiedzi gasną (fade + lekkie zmniejszenie) |
| Wykres publiczności | słupki rosną płynnie (transition 400 ms przy każdej zmianie) | |
| Liczniki | odświeżanie co 100–250 ms z `Milion.now()` | zawsze z `deadline` serwera, nigdy z lokalnego `setInterval` liczącego w dół |
| Wygrana | konfetti 4–6 s | złote i granatowe |

- Wszystkie urządzenia pokazują ten sam moment w tym samym czasie: o kolejności decyduje stan z serwera, a nie animacja.
- Animacja nie może blokować kolejnego stanu – jeśli prowadzący kliknie szybciej, ekran przechodzi od razu do nowego stanu.
- `prefers-reduced-motion` wyłącza ruch (reguła w `style.css`).

### Spójne oznaczenia
- Szczebel gwarantowany: **★ zaraz po numerze** szczebla i pogrubiona biała kwota – na projektorze, tablecie i u prowadzącego.
- Poprawna / błędna: kolor **i** ikona ✓ / ✗ (projektor – własne elementy, pozostałe ekrany – klasa `.lz--mark`).
- Słupki publiczności i „głosu sali”: poziome, proporcjonalne do procentów (bez skalowania do maksimum), najwyższy złoty po zamknięciu.

## 7. Dźwięk
- Gra dźwięk **tylko projektor** (głośniki w sali). Telefony i tablet są ciche (najwyżej wibracja na telefonie przy telefonie do przyjaciela).
- Dźwięki syntezowane w przeglądarce (WebAudio, `public/shared/sfx.js`) – bez nagrań z programu TV i bez plików o niejasnej licencji.
- Charakter: niskie, „telewizyjne” tło napięcia przy pytaniu (narastające na wyższych szczeblach), krótki akord przy zaznaczeniu, wybrzmiewający akord przy blokadzie, werbel przy suspensie, jasny akord przy poprawnej, niski „spadający” przy błędnej, tykanie przy liczniku, fanfara przy wygranej.
- Przeglądarka wymaga kliknięcia przed dźwiękiem: projektor ma przycisk „Pełny ekran i dźwięk”.

## 8. Zasady dla ekranów
- **Projektor** to scena: duże elementy, mało tekstu pomocniczego, zawsze widać drabinkę i koła (poza lobby i eliminacjami).
- **Panel prowadzącego** to narzędzie: gęsty, ale czytelny; najważniejszy przycisk następnego kroku zawsze w tym samym miejscu i podświetlony (`.btn--primary`).
- **Tablet i telefon**: duże pola dotyku (min. 56 px wysokości odpowiedzi), brak przewijania w trakcie pytania, jasna informacja „co teraz” na dole.
- Teksty po polsku, zwracamy się do ucznia na „Ty”.
