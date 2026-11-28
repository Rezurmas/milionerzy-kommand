/* Telefon ucznia – /play (docs/PROTOKOL.md, docs/PLAN.md 3.5).
   Dołączenie, lobby, eliminacje, publiczność z typowaniem, głosowanie, telefon do przyjaciela.
   Tekst wyłącznie przez textContent. */
(function () {
  'use strict';
  const M = window.Milion;
  const $ = (id) => document.getElementById(id);
  const LETTERS = ['A', 'B', 'C', 'D'];
  const Q_PHASES = ['Q_READY', 'Q_SHOWN', 'Q_ANSWERS', 'Q_SELECTED', 'Q_LOCKED', 'Q_REVEAL'];

  // ---------- Pamięć lokalna ----------
  const K_PIN = 'play:pin';
  const K_NAME = 'play:name';
  const K_PIN_AT = 'play:pinAt';
  const K_REFLEX = 'play:reflex';
  const RESUME_MAX_MS = 12 * 3600 * 1000;   // bez ?pin w adresie nie wracamy do gry sprzed > 12 h
  const qsPin = (M.qs('pin') || '').replace(/\D/g, '').slice(0, 6);
  const savedPin = M.store.get(K_PIN);
  const savedAt = Number(M.store.get(K_PIN_AT)) || 0;
  const savedToken = M.store.get('token:play');
  const savedFresh = qsPin ? qsPin === String(savedPin) : Date.now() - savedAt < RESUME_MAX_MS;

  // ---------- Stan strony ----------
  let S = null;                 // ostatni stan z serwera
  let status = 'connecting';
  let everOnline = false;
  let joinIntent = !!(savedToken && savedPin && savedFresh);
  let joinBusy = false;
  let joinManualNext = false;    // następne dołączenie po powrocie sieci pochodzi z formularza
  let retryTimer = null;
  let joinPin = joinIntent ? String(savedPin) : (qsPin || '');
  let joinName = M.store.get(K_NAME) || '';
  let joinErr = '';
  let currentView = null;

  const ui = {
    fffKey: null, picks: [], fffSending: false, fffErr: '', fffSent: null,
    voteKey: null, voteSending: null, voteErr: '', voteLocal: null,
    phoneKey: null, phonePick: null, phoneConf: 50, phoneSending: false, phoneErr: '', phoneSent: null,
    tipKey: null, tipSending: null, tipErr: '', tipLocal: null,
  };
  const seen = { fffStartKey: null, voteKey: null, ringKey: null, winKey: null };
  const lastTap = {};           // ochrona przed podwójnym dotknięciem: klucz → czas

  // ---------- Pomocnicze ----------
  function setText(el, t) { if (el.textContent !== t) el.textContent = t; }
  function show(el, on) { el.classList.toggle('hidden', !on); }
  function buzz(pattern) {
    try {
      if (!navigator.vibrate) return;
      // Bez wcześniejszego dotknięcia przeglądarka i tak zablokuje (i zgłosi ostrzeżenie).
      if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
      navigator.vibrate(pattern);
    } catch (e) { /* brak wibracji */ }
  }
  function money(n) { return M.fmt.money(n, (S && S.game && S.game.currency) || 'zł'); }
  function secs(ms) { return (ms / 1000).toFixed(2).replace('.', ',') + ' s'; }
  function left(deadline) { return Math.max(0, deadline - M.now()); }
  function errText(ack, fallback) {
    if (!ack) return fallback || 'Coś poszło nie tak.';
    if (ack.error === 'OFFLINE') return 'Brak połączenia. Spróbuj ponownie.';
    if (ack.error === 'TIMEOUT') return 'Serwer nie odpowiada (słaby zasięg?). Spróbuj ponownie.';
    return ack.message || fallback || 'Coś poszło nie tak.';
  }
  // Połączony = 'online' albo 'weak' (słabe połączenie, ale gniazdo działa)
  function isUp() { return status === 'online' || status === 'weak'; }
  // Drugie dotknięcie tego samego pola w ciągu 300 ms – ignorujemy
  function doubleTap(key) {
    const t = performance.now();
    const dbl = lastTap[key] != null && t - lastTap[key] < 300;
    lastTap[key] = t;
    return dbl;
  }
  function joinErrText(ack) {
    switch (ack && ack.error) {
      case 'BAD_PIN': return 'Nie ma trwającej gry o tym PIN-ie. Sprawdź PIN na ekranie.';
      case 'LOCKED': return 'Dołączanie jest teraz zablokowane przez prowadzącego.';
      case 'RATE_LIMIT': return (ack.message || 'Za dużo prób dołączenia.') + ' Spróbuj ponownie za chwilę.';
      case 'FULL': return 'Gra jest już pełna – nie ma miejsca dla kolejnych uczestników.';
      case 'BAD_NAME': return ack.message || 'Wybierz inne imię.';
      case 'ALREADY_JOINED': return 'Ten telefon już jest w grze. Odśwież stronę, żeby do niej wrócić.';
      case 'BAD_TOKEN': return ack.message || 'Nie udało się wrócić do gry. Dołącz ponownie.';
      default: return errText(ack, 'Nie udało się dołączyć.');
    }
  }

  // ---------- Połączenie ----------
  const conn = M.connect({
    role: 'play',
    autoJoin: false,                       // dołączamy sami: z tokenem od razu, bez – po kliknięciu
    joinPayload: () => ({ pin: joinPin, name: joinName }),
    onState(st) {
      if (!st || st.phase === 'PAIRING') return;
      S = st;
      render();
    },
    onFx: onFx,
    onStatus(s) {
      const wasUp = isUp();
      status = s;
      if (s === 'online' || s === 'weak') {
        everOnline = true;
        // 'weak' po 'online' to ten sam połączony socket – nie dołączamy drugi raz
        if (joinIntent && !wasUp) doJoin(joinManualNext);
      } else if (s === 'offline') {
        joinBusy = false;
      }
      renderConn();
      if (currentView === 'join') renderJoin();
    },
    onKicked(msg) {
      joinIntent = false;
      S = null;
      joinErr = (msg && msg.message) || 'Prowadzący usunął Cię z gry.';
      render();
    },
  });

  function doJoin(manual) {
    if (joinBusy) return;
    clearTimeout(retryTimer);
    retryTimer = null;
    joinBusy = true;
    const joinManual = manual;
    if (currentView === 'join') renderJoin();
    conn.rejoin().then((ack) => {
      joinBusy = false;
      joinManualNext = false;
      if (ack && ack.ok) {
        joinIntent = true;
        joinErr = '';
        M.store.set(K_PIN, joinPin);
        M.store.set(K_PIN_AT, Date.now());
        if (joinName) M.store.set(K_NAME, joinName);
        render();
        return;
      }
      const code = ack && ack.error;
      // Słaby zasięg przy wznawianiu – próbujemy dalej sami.
      if ((code === 'TIMEOUT' || code === 'OFFLINE' || code === 'NO_RESPONSE') && !joinManual && joinIntent) {
        retryTimer = setTimeout(() => { retryTimer = null; if (joinIntent && isUp()) doJoin(false); }, 2500);
        render();
        return;
      }
      if (code === 'TIMEOUT' || code === 'OFFLINE' || code === 'NO_RESPONSE') {
        joinErr = errText(ack);
        joinIntent = false;
        render();
        return;
      }
      // Gra zakończona albo token nieważny – zapominamy wznowienie.
      if (code === 'BAD_PIN' && !joinManual) {
        conn.forgetToken();
        joinErr = 'Ta gra już się zakończyła. Jeśli trwa nowa – wpisz jej PIN.';
      } else {
        joinErr = joinErrText(ack);
      }
      joinIntent = false;
      S = null;
      render();
    });
  }

  // ---------- Formularz dołączenia ----------
  const pinIn = $('pin');
  const nameIn = $('name');
  pinIn.value = joinPin;
  nameIn.value = joinName;
  pinIn.addEventListener('input', () => {
    const v = pinIn.value.replace(/\D/g, '').slice(0, 6);
    if (v !== pinIn.value) pinIn.value = v;
  });
  $('join-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const pin = pinIn.value.replace(/\D/g, '');
    const name = nameIn.value.trim().replace(/\s+/g, ' ');
    if (pin.length !== 6) { joinErr = 'PIN ma 6 cyfr – przepisz go z ekranu.'; renderJoin(); pinIn.focus(); return; }
    if (!name) { joinErr = 'Wpisz swoje imię.'; renderJoin(); nameIn.focus(); return; }
    joinPin = pin;
    joinName = name.slice(0, 20);
    M.store.set(K_NAME, joinName);
    joinErr = '';
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    if (!isUp()) {
      // Połączymy się, gdy wróci sieć.
      joinIntent = true;
      joinManualNext = true;
      renderJoin();
      if (conn.socket && !conn.socket.connected) conn.socket.connect();
      return;
    }
    doJoin(true);
  });

  function renderJoin() {
    const waiting = joinBusy || (joinIntent && !isUp());
    const btn = $('join-btn');
    btn.disabled = waiting;
    setText(btn, joinBusy ? 'Dołączanie…' : waiting ? 'Czekam na połączenie…' : 'Dołącz');
    setText($('join-err'), joinErr);
  }

  // ---------- Widoki ----------
  const VIEWS = ['join', 'load', 'wait', 'fff', 'fffres', 'big', 'q', 'vote', 'phone', 'final', 'ended'];
  function setView(name, phase) {
    const scene = $('scene');
    if (scene.dataset.phase !== phase) scene.dataset.phase = phase;
    if (currentView !== name) {
      VIEWS.forEach((v) => show($('v-' + v), v === name));
      if (currentView === 'wait') stopLobbyFun();
      currentView = name;
      if (name === 'wait') startLobbyFun();
    }
  }

  function render() {
    renderConn();
    if (!S || !S.me) {
      if (joinIntent && (joinBusy || !isUp() || retryTimer)) {
        setText($('load-text'), isUp() ? 'Wracam do gry…' : 'Łączę z grą…');
        setView('load', 'JOIN');
        return;
      }
      setView('join', 'JOIN');
      renderJoin();
      return;
    }
    const st = S;
    const me = st.me;
    const ph = st.phase;
    const r = st.round;

    if (ph === 'ENDED') return renderEnded();
    if (ph === 'LOBBY') return renderLobby();
    if (ph === 'FFF_QUESTION') return renderFff();
    if (ph === 'FFF_RESULTS') return renderFffResults();
    if (ph === 'INTRO_PLAYER') {
      if (me.isHotSeat) return renderWinner('INTRO_PLAYER');
      return renderBig(ph, {
        ico: 'seat', kicker: 'Na gorącym fotelu', title: r ? r.player.name : '',
        text: 'Trzymaj kciuki! Typuj odpowiedzi, zanim gracz wybierze – zbierasz punkty w rankingu typerów.',
        sub: 'Patrz na ekran',
      });
    }
    if (ph === 'GAME_OVER' || ph === 'WIN') return renderFinal();
    if (Q_PHASES.includes(ph) && r) {
      if (me.isHotSeat) return renderHotSeat();
      const ph2 = r.phone;
      if (me.isFriend && ph2 && (ph2.status === 'ringing' || (ph2.status === 'answered' && ui.phoneKey === phoneKeyOf(ph2)))) return renderPhone();
      if (r.audience && r.audience.status === 'voting' && r.question) return renderVote();
      if (!r.question) {
        const step = st.game.ladder[r.level - 1];
        return renderBig(ph, {
          ico: 'q', kicker: 'Pytanie ' + r.level + ' z ' + st.game.ladder.length,
          title: step ? 'za ' + money(step.amount) : '',
          text: 'Gra: ' + r.player.name, sub: 'Patrz na ekran – pytanie za chwilę.', tips: true,
        });
      }
      return renderQuestion();
    }
    // Nieznana faza – bezpieczny ekran
    return renderBig(ph, { ico: 'eye', kicker: '', title: 'Patrz na ekran', text: '', sub: '' });
  }

  function renderConn() {
    const el = $('conn');
    const weak = status === 'weak';
    const off = !isUp();
    show(el, weak || (off && (everOnline || status === 'offline')));
    el.classList.toggle('p-conn--weak', weak);
    setText(el, weak ? 'Słabe połączenie…' : status === 'offline' || everOnline ? 'Brak połączenia – łączę ponownie…' : 'Łączę z serwerem…');
  }
  // Przeglądarka wróciła do sieci, a gniazdo przetrwało – nie czekamy na kolejny ping
  window.addEventListener('online', () => {
    if (conn.socket && conn.socket.connected && !isUp()) { status = 'online'; render(); }
  });

  // ---------- Lobby ----------
  function renderLobby() {
    setView('wait', 'LOBBY');
    setText($('wait-name'), S.me.name);
    setText($('wait-count'), String(S.playerCount || 0));
    setText($('wait-tips'), tipStatText());
  }

  const HINTS = [
    'Eliminacje: dotykaj odpowiedzi po kolei i wyślij. Wygrywa najszybszy z dobrą kolejnością.',
    'Zwycięzca eliminacji siada na gorącym fotelu i gra na tablecie o milion.',
    'Typuj odpowiedź, zanim gracz zaznaczy swoją – za trafienie dostajesz punkty, a najlepsi typerzy trafią na ekran.',
    'Przy kole „Pytanie do publiczności” Twój głos naprawdę pomaga graczowi.',
    'Gracz może do Ciebie „zadzwonić” – wtedy telefon zawibruje i pokaże pytanie.',
    'Nie zamykaj tej strony. Gdy stracisz zasięg, wrócisz do gry sam.',
  ];
  let hintIdx = 0;
  let hintTimer = null;
  function setHint() {
    const p = $('hint-text');
    p.style.animation = 'none';
    void p.offsetWidth;          // restart animacji wejścia
    p.style.animation = '';
    p.textContent = HINTS[hintIdx % HINTS.length];
  }
  function startLobbyFun() {
    setHint();
    clearInterval(hintTimer);
    hintTimer = setInterval(() => { hintIdx++; setHint(); }, 7000);
    reflexReset();
  }
  function stopLobbyFun() {
    clearInterval(hintTimer);
    hintTimer = null;
    clearTimeout(reflex.timer);
  }

  // Trening refleksu: dotknij, gdy pole zrobi się złote
  const reflex = { state: 'idle', timer: null, t0: 0 };
  const reflexBtn = $('reflex-btn');
  function reflexBest() {
    const b = M.store.get(K_REFLEX);
    setText($('reflex-best'), typeof b === 'number' ? 'Twój najlepszy czas: ' + b + ' ms' : '');
  }
  function reflexReset() {
    clearTimeout(reflex.timer);
    reflex.state = 'idle';
    reflexBtn.className = 'p-reflex-btn';
    reflexBtn.textContent = 'Dotknij, żeby zacząć';
    reflexBest();
  }
  reflexBtn.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    if (reflex.state === 'wait') {
      clearTimeout(reflex.timer);
      reflex.state = 'done';
      reflexBtn.className = 'p-reflex-btn is-early';
      reflexBtn.textContent = 'Za wcześnie! Dotknij, żeby spróbować znowu';
      return;
    }
    if (reflex.state === 'go') {
      const ms = Math.round(performance.now() - reflex.t0);
      reflex.state = 'done';
      reflexBtn.className = 'p-reflex-btn';
      reflexBtn.textContent = ms + ' ms – dotknij, żeby spróbować znowu';
      const b = M.store.get(K_REFLEX);
      if (typeof b !== 'number' || ms < b) M.store.set(K_REFLEX, ms);
      reflexBest();
      return;
    }
    reflex.state = 'wait';
    reflexBtn.className = 'p-reflex-btn is-wait';
    reflexBtn.textContent = 'Czekaj na złoty kolor…';
    reflex.timer = setTimeout(() => {
      reflex.state = 'go';
      reflex.t0 = performance.now();
      reflexBtn.className = 'p-reflex-btn is-go';
      reflexBtn.textContent = 'TERAZ!';
    }, 1200 + Math.random() * 2500);
  });

  // ---------- Eliminacje ----------
  function fffKeyOf(f) { return f.text + '|' + f.deadline; }

  function renderFff() {
    const f = S.fff;
    if (!f) return renderBig('FFF_QUESTION', { ico: 'eye', title: 'Eliminacje', text: 'Patrz na ekran.' });
    const key = fffKeyOf(f);
    if (ui.fffKey !== key) {
      ui.fffKey = key; ui.picks = []; ui.fffSending = false; ui.fffErr = ''; ui.fffSent = null;
    }
    setView('fff', 'FFF_QUESTION');
    const v = $('v-fff');
    const isOrder = f.type === 'order';
    const sent = f.myAnswer || ui.fffSent;
    const watching = S.me.played;
    const expired = left(f.deadline) <= 0;
    const locked = !!sent || watching || expired || ui.fffSending;

    setText($('fff-text'), f.text);
    setText($('fff-instr'), watching ? 'Tym razem oglądasz – już grałeś na fotelu.' :
      sent ? 'Wysłano – czekaj na wyniki' :
      expired ? 'Czas minął' :
      isOrder ? 'Dotykaj odpowiedzi w dobrej kolejności' : 'Wybierz jedną odpowiedź');
    $('fff-instr').classList.toggle('is-sent', !!sent && !watching);

    // Sloty kolejności
    const showSlots = isOrder && !watching;
    show($('fff-slots'), showSlots);
    const shownPicks = sent ? (Array.isArray(sent) ? sent : [sent]) : ui.picks;
    $('fff-slots').querySelectorAll('.p-slot').forEach((el, i) => {
      const l = shownPicks[i] || '';
      setText(el.querySelector('b'), l);
      el.classList.toggle('is-filled', !!l);
      el.classList.toggle('is-next', !locked && i === ui.picks.length);
      el.disabled = locked || !l;
    });

    // Odpowiedzi
    $('fff-answers').querySelectorAll('.p-ans').forEach((b) => {
      const l = b.dataset.letter;
      setText(b.querySelector('.lz-text'), f.answers[l] || '');
      const idx = shownPicks.indexOf(l);
      if (isOrder) {
        b.classList.toggle('is-picked', idx >= 0);
        setText(b.querySelector('.p-badge'), idx >= 0 ? String(idx + 1) : '');
        b.classList.remove('lz--selected');
      } else {
        b.classList.remove('is-picked');
        b.classList.toggle('lz--selected', idx >= 0);
      }
      b.disabled = locked;
      b.setAttribute('aria-pressed', idx >= 0 ? 'true' : 'false');
    });

    // Przyciski i status
    const need = isOrder ? 4 : 1;
    show($('fff-actions'), !sent && !watching && !expired);
    show($('fff-clear'), isOrder);
    $('fff-actions').classList.toggle('p-actions--one', !isOrder);
    $('fff-clear').disabled = ui.fffSending || ui.picks.length === 0;
    const sendBtn = $('fff-send');
    sendBtn.disabled = ui.fffSending || ui.picks.length !== need;
    setText(sendBtn, ui.fffSending ? 'Wysyłanie…' : ui.fffErr ? 'Wyślij ponownie' : 'Wyślij');
    const stEl = $('fff-status');
    let msg = '';
    if (ui.fffErr) msg = ui.fffErr;
    else if (sent) msg = 'Odpowiedziało: ' + f.answeredCount + ' z ' + f.eligibleCount;
    else if (!watching && !expired && isOrder) msg = ui.picks.length < 4 ? 'Wybrano ' + ui.picks.length + ' z 4' : 'Gotowe – wyślij!';
    else if (watching) msg = 'Odpowiedziało: ' + f.answeredCount + ' z ' + f.eligibleCount;
    setText(stEl, msg);
    stEl.className = 'p-status' + (ui.fffErr ? ' is-err' : sent ? ' is-ok' : '');

    tickNow();
    fit(v);
  }

  function fffPick(l) {
    const f = S && S.fff;
    if (!f || S.phase !== 'FFF_QUESTION') return;
    if (f.myAnswer || ui.fffSent || ui.fffSending || S.me.played || left(f.deadline) <= 0) return;
    ui.fffErr = '';
    if (f.type === 'order') {
      const i = ui.picks.indexOf(l);
      if (i >= 0) ui.picks.splice(i, 1);       // ponowne dotknięcie usuwa z kolejności
      else if (ui.picks.length < 4) ui.picks.push(l);
    } else {
      ui.picks = ui.picks[0] === l ? [] : [l];
    }
    renderFff();
  }
  $('fff-answers').addEventListener('click', (e) => {
    const b = e.target.closest('.p-ans');
    if (b && !b.disabled && !doubleTap('fff' + b.dataset.letter)) fffPick(b.dataset.letter);
  });
  $('fff-slots').addEventListener('click', (e) => {
    const b = e.target.closest('.p-slot');
    if (!b || b.disabled) return;
    const i = Number(b.dataset.slot);
    if (ui.picks[i]) { ui.picks.splice(i, 1); ui.fffErr = ''; renderFff(); }
  });
  $('fff-clear').addEventListener('click', () => { ui.picks = []; ui.fffErr = ''; renderFff(); });
  $('fff-send').addEventListener('click', () => {
    const f = S && S.fff;
    if (!f || ui.fffSending) return;
    const need = f.type === 'order' ? 4 : 1;
    if (ui.picks.length !== need) return;
    const answer = f.type === 'order' ? ui.picks.slice() : ui.picks[0];
    const key = ui.fffKey;
    ui.fffSending = true; ui.fffErr = '';
    renderFff();
    conn.emit('play:fff', { answer }).then((ack) => {
      if (ui.fffKey !== key) return;
      ui.fffSending = false;
      if (ack && (ack.ok || ack.error === 'ALREADY_ANSWERED')) { ui.fffSent = answer; buzz(30); }
      else if (ack && (ack.error === 'TOO_LATE' || ack.error === 'WRONG_PHASE')) ui.fffErr = errText(ack);
      else ui.fffErr = errText(ack, 'Nie udało się wysłać.');
      if (S && S.phase === 'FFF_QUESTION') renderFff();
    });
  });

  // ---------- Wyniki eliminacji ----------
  function renderFffResults() {
    const f = S.fff;
    const me = S.me;
    // Wyniki dopiero od revealAt – najpierw ogląda je cała sala na projektorze
    // (serwer wysyła wyniki telefonom dopiero od revealAt – do tego czasu results === null)
    if (f && ((f.revealAt && M.now() < f.revealAt) || f.results == null)) {
      return renderBig('FFF_RESULTS', {
        ico: 'eye', kicker: 'Eliminacje zakończone', title: 'Patrz na ekran!',
        text: 'Za chwilę zobaczysz, kto wygrał.', sub: f.myAnswer ? 'Twoja odpowiedź dotarła.' : '',
      });
    }
    if (f && f.winnerId === me.id && !f.tie) return renderWinner('FFF_RESULTS');
    setView('fffres', 'FFF_RESULTS');
    const results = (f && f.results) || [];
    const mine = results.find((x) => x.playerId === me.id);
    const okList = results.filter((x) => x.ok);
    const vd = $('res-verdict');
    let verdict;
    let ico;
    if (me.played && !mine) { verdict = 'Oglądałeś'; ico = '•'; vd.className = 'p-verdict'; }
    else if (!mine) { verdict = 'Brak odpowiedzi'; ico = '–'; vd.className = 'p-verdict'; }
    else if (mine.ok) { verdict = 'Dobrze!'; ico = '✓'; vd.className = 'p-verdict is-ok'; }
    else { verdict = 'Niestety źle'; ico = '✗'; vd.className = 'p-verdict is-bad'; }
    setText(vd.querySelector('.p-verdict-ico'), ico);
    setText($('res-verdict-text'), verdict);

    const meEl = $('res-me');
    meEl.textContent = '';
    if (mine && mine.ok) {
      const place = okList.indexOf(mine) + 1;
      meEl.append('Twój czas: ', bold(secs(mine.timeMs)), ' · miejsce: ', bold(place + '.'));
    } else if (mine) {
      meEl.append('Twój czas: ', bold(secs(mine.timeMs)));
    } else if (!me.played) {
      meEl.textContent = 'Nie wysłałeś odpowiedzi na czas.';
    }

    // Poprawna odpowiedź
    const ol = $('res-correct');
    ol.textContent = '';
    if (f && f.correct) {
      const arr = Array.isArray(f.correct) ? f.correct : [f.correct];
      arr.forEach((l, i) => ol.append(li(Array.isArray(f.correct) ? (i + 1) + '.' : l + ':', (Array.isArray(f.correct) ? l + ': ' : '') + (f.answers[l] || ''))));
    }

    // Najszybsi
    const top = $('res-top');
    top.textContent = '';
    const list = okList.slice(0, 5);
    if (mine && mine.ok && list.indexOf(mine) < 0) list.push(mine);
    list.forEach((x) => {
      const el = li(okList.indexOf(x) + 1 + '.', x.name, secs(x.timeMs));
      if (x.playerId === me.id) el.classList.add('is-me');
      top.append(el);
    });
    if (!list.length) top.append(li('', 'Nikt nie odpowiedział poprawnie.'));
    const winner = f && f.winnerId ? results.find((x) => x.playerId === f.winnerId) : null;
    const inTie = f && f.tie && (f.tieCandidates || []).includes(me.id);
    setText($('res-note'), inTie ? 'Remis – jesteś wśród remisujących! Patrz na ekran: losowanie.' :
      f && f.tie ? 'Remis! Zwycięzcę wylosuje prowadzący.' :
      winner ? 'Na gorący fotel siada: ' + winner.name : 'Prowadzący zdecyduje, co dalej.');
    fit($('v-fffres'));
  }
  function bold(t) { const b = document.createElement('b'); b.textContent = t; return b; }
  function li(n, text, extra) {
    const el = document.createElement('li');
    const i = document.createElement('i'); i.textContent = n; el.append(i);
    const s = document.createElement('span'); s.textContent = text; el.append(s);
    if (extra) el.append(bold(extra));
    return el;
  }

  // ---------- Duże komunikaty ----------
  const ICONS = {
    trophy: 'M7 3h10v2h3v3a4 4 0 0 1-4 4h-.3A5 5 0 0 1 13 14.9V17h3v3H8v-3h3v-2.1A5 5 0 0 1 8.3 12H8a4 4 0 0 1-4-4V5h3zm0 4H6v1a2 2 0 0 0 1 1.7zm10 0v2.7A2 2 0 0 0 18 8V7z',
    seat: 'M7 3h10a2 2 0 0 1 2 2v7h1v4h-2v5h-2v-5H8v5H6v-5H4v-4h1V5a2 2 0 0 1 2-2zm0 2v7h10V5z',
    tablet: 'M6 2h12a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zm0 2v14h12V4zm6 15.2a1 1 0 1 0 0 .01z',
    eye: 'M12 5c5 0 9 4.5 10 7-1 2.5-5 7-10 7S3 14.5 2 12c1-2.5 5-7 10-7zm0 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm0 2a2 2 0 1 1 0 4 2 2 0 0 1 0-4z',
    q: 'M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zm0 4a4 4 0 0 0-4 4h2a2 2 0 1 1 3 1.7c-1.2.7-2 1.6-2 3.3h2c0-1 .4-1.4 1.2-1.9A4 4 0 0 0 12 6zm-1 10v2h2v-2z',
    star: 'M12 2l3 6.6 7 .7-5.3 4.8 1.6 7L12 17.4 5.7 21l1.6-7L2 9.3l7-.7z',
    sad: 'M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zM8.5 8a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zm7 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM12 13.5c-2.3 0-4.2 1.3-5 3.2h2.3a3 3 0 0 1 5.4 0H17c-.8-1.9-2.7-3.2-5-3.2z',
  };
  function setIcon(el, name) {
    el.textContent = '';
    if (!name || !ICONS[name]) return;
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    const p = document.createElementNS(ns, 'path');
    p.setAttribute('fill', 'currentColor');
    p.setAttribute('d', ICONS[name]);
    svg.append(p);
    el.append(svg);
  }
  let bigIcon = null;
  function renderBig(phase, o) {
    setView('big', phase);
    const v = $('v-big');
    v.classList.toggle('is-win', !!o.win);
    if (bigIcon !== o.ico) { setIcon($('big-ico'), o.ico); bigIcon = o.ico; }
    setText($('big-kicker'), o.kicker || '');
    setText($('big-title'), o.title || '');
    setText($('big-text'), o.text || '');
    setText($('big-sub'), o.sub || '');
    setText($('big-tips'), o.tips ? tipStatText() : '');
    show($('big-kicker'), !!o.kicker);
  }

  function renderWinner(phase) {
    // Wibracja raz na eliminacje (w INTRO_PLAYER wibruje fx winner)
    const key = 'w:' + (S.fff ? S.fff.text : '');
    if (phase === 'FFF_RESULTS' && seen.winKey !== key) { seen.winKey = key; buzz([200, 100, 200, 100, 400]); }
    const fromFff = !!(S.fff && S.fff.winnerId === S.me.id);
    renderBig(phase, {
      ico: 'trophy', win: true,
      kicker: fromFff ? 'Gratulacje, ' + S.me.name + '!' : S.me.name + ', to Twoja kolej!',
      title: fromFff ? 'Wygrałeś eliminacje!' : 'Siadasz na gorącym fotelu!',
      text: fromFff ? 'Podejdź do tabletu – siadasz na gorącym fotelu.' : 'Podejdź do tabletu – grasz o milion.',
      sub: 'Na tablecie zaznaczasz odpowiedzi i prosisz o koła ratunkowe.',
    });
  }

  function renderHotSeat() {
    const r = S.round;
    let sub = 'Powodzenia!';
    if (r.audience && r.audience.status === 'voting') sub = 'Publiczność głosuje…';
    else if (r.phone && r.phone.status === 'ringing') sub = r.phone.friend ? 'Dzwonisz do: ' + r.phone.friend.name : 'Rozmawiasz z przyjacielem…';
    else if (S.revealing) sub = 'Odkrywamy odpowiedź…';
    const step = S.game.ladder[r.level - 1];
    renderBig(S.phase, {
      ico: 'tablet', kicker: 'Pytanie ' + r.level + (step ? ' · za ' + money(step.amount) : ''),
      title: 'Grasz na tablecie',
      text: 'Patrz na tablet i na ekran. Telefon możesz odłożyć.',
      sub,
    });
  }

  // ---------- Typowanie (na serwerze: play:tip, round.tips, me.tip) ----------
  const TIP_POINTS = 10;          // punkty = 10 × szczebel (PROTOKOL 10.1)
  function tipStatText() {
    const t = S && S.me && S.me.tip;
    if (!t || (!t.points && !t.hits)) return '';
    let out = 'Typowanie: ' + t.points + ' pkt';
    if (t.rank) out += ' · jesteś ' + t.rank + '. z ' + t.of;
    if (t.streak > 1) out += ' · seria ' + t.streak;
    return out;
  }
  function tipErrText(ack) {
    switch (ack && ack.error) {
      case 'NOT_ACTIVE': return 'Typowanie jest już zamknięte – gracz wybrał odpowiedź.';
      case 'NOT_ALLOWED': return ack.message || 'Nie możesz typować.';
      case 'INVALID': return 'Ta odpowiedź odpadła w 50:50 – wybierz inną.';
      default: return errText(ack, 'Nie udało się wysłać typu.');
    }
  }
  function qKeyOf(r) { return r.player.id + '|' + r.level + '|' + (r.question ? r.question.text : ''); }

  function renderQuestion() {
    setView('q', S.phase);
    const r = S.round;
    const q = r.question;
    const v = $('v-q');
    const key = qKeyOf(r);
    if (ui.tipKey !== key) { ui.tipKey = key; ui.tipSending = null; ui.tipErr = ''; ui.tipLocal = null; }
    const step = S.game.ladder[r.level - 1];
    setText($('q-level'), 'Pytanie ' + r.level + '/' + S.game.ladder.length);
    setText($('q-amount'), step ? money(step.amount) : '');
    setText($('q-player'), 'Gra: ' + r.player.name);
    setText($('q-text'), q.text);

    const result = r.result;
    const tips = r.tips || { open: false, count: 0, eligible: 0, percent: null, myTip: null };
    const myTip = ui.tipSending || tips.myTip || (tips.open ? ui.tipLocal : null);
    const canTip = !!tips.open && !result && !S.revealing;

    // Komunikat nad pytaniem
    const banner = $('q-banner');
    let bt = '';
    let reveal = false;
    if (r.phone && r.phone.status === 'ringing') bt = phoneBanner(r);
    else if (S.revealing) { bt = 'Odkrywamy odpowiedź…'; reveal = true; }
    else if (result && result.ok === true) bt = 'Dobra odpowiedź!';
    else if (result && result.ok === false) bt = 'Zła odpowiedź – poprawna: ' + result.correct;
    else if (q.locked) bt = 'Ostateczna odpowiedź: ' + q.selected;
    setText(banner, bt);
    banner.classList.toggle('is-reveal', reveal);
    show(banner, !!bt);

    // Wykres publiczności (koło) po zamknięciu i głos sali (typy) od blokady
    const a = r.audience;
    if (a && a.status === 'closed' && a.percent) { drawChart($('q-chart'), a.percent, a.myVote, q.removed); show($('q-aud'), true); }
    else show($('q-aud'), false);
    if (tips.percent) { drawChart($('q-sala-chart'), tips.percent, tips.myTip, q.removed); show($('q-sala'), true); }
    else show($('q-sala'), false);

    // Odpowiedzi
    $('q-answers').querySelectorAll('.p-ans').forEach((b) => {
      const l = b.dataset.letter;
      const txt = q.answers[l];
      const removed = q.removed.includes(l);
      setText(b.querySelector('.lz-text'), txt || '');
      const cls = b.classList;
      cls.toggle('is-empty', txt == null);
      cls.toggle('lz--gone', removed);
      cls.toggle('lz--selected', q.selected === l && !q.locked && !result);
      cls.toggle('lz--locked', q.selected === l && q.locked && !result);
      const correct = result && result.correct === l;
      if (correct && !cls.contains('lz--correct')) cls.add('lz--flash');
      cls.toggle('lz--correct', !!correct);
      if (!correct) cls.remove('lz--flash');
      cls.toggle('lz--wrong', !!(result && result.ok === false && q.selected === l && !correct));
      cls.toggle('is-tip', myTip === l);
      cls.toggle('is-sending', ui.tipSending === l);
      b.disabled = !canTip || txt == null || removed;
      b.setAttribute('aria-pressed', myTip === l ? 'true' : 'false');
    });

    // Pole typowania
    const main = $('q-tip-main');
    let mt = '';
    let mc = 'p-tip-main';
    const counter = tips.eligible ? ' · typuje ' + tips.count + ' z ' + tips.eligible : '';
    if (result && result.correct && tips.myTip) {
      if (tips.myTip === result.correct) { mt = 'Trafiłeś! +' + TIP_POINTS * r.level + ' pkt'; mc += ' is-hit'; }
      else { mt = 'Pudło – typowałeś ' + tips.myTip; mc += ' is-miss'; }
    } else if (result) mt = 'Nie typowałeś tego pytania';
    else if (ui.tipErr) { mt = ui.tipErr; mc += ' is-err'; }
    else if (canTip) mt = myTip ? 'Twój typ: ' + myTip + ' – możesz zmienić, dopóki gracz nie zaznaczy' + counter : 'Typuj! Dotknij odpowiedź – trafienie to ' + TIP_POINTS * r.level + ' pkt' + counter;
    else if (q.shownCount < 4 && !q.selected) mt = 'Typowanie ruszy, gdy zobaczysz wszystkie odpowiedzi';
    else mt = myTip ? 'Twój typ: ' + myTip + ' – czekamy na wynik' : 'Typowanie zamknięte – gracz wybrał odpowiedź';
    setText(main, mt);
    if (main.className !== mc) main.className = mc;
    setText($('q-tips'), tipStatText());
    fit(v);
  }

  function phoneBanner(r) {
    const base = r.phone.friend ? r.player.name + ' dzwoni do: ' + r.phone.friend.name : r.player.name + ' dzwoni do przyjaciela';
    return base + ' · ' + M.fmt.secondsLeft(r.phone.deadline) + ' s';
  }

  function drawChart(el, percent, mine, removed) {
    if (el.childElementCount !== 4) {
      el.textContent = '';
      LETTERS.forEach((l) => {
        const c = document.createElement('div'); c.className = 'p-col'; c.dataset.letter = l;
        c.append(document.createElement('b'), document.createElement('i'), document.createElement('span'));
        el.append(c);
      });
    }
    el.querySelectorAll('.p-col').forEach((c) => {
      const l = c.dataset.letter;
      const p = Math.max(0, Math.min(100, Number(percent[l]) || 0));
      setText(c.querySelector('b'), p + '%');
      c.querySelector('i').style.height = 'calc((100% - 40px) * ' + (p / 100) + ' + 2px)';
      setText(c.querySelector('span'), l);
      c.classList.toggle('is-mine', mine === l);
      c.classList.toggle('is-gone', (removed || []).includes(l));
    });
    el.setAttribute('aria-label', LETTERS.map((l) => l + ' ' + (percent[l] || 0) + '%').join(', ') + (mine ? ', Twój wybór: ' + mine : ''));
  }

  $('q-answers').addEventListener('click', (e) => {
    const b = e.target.closest('.p-ans');
    if (!b || b.disabled || !S || !S.round || !S.round.question) return;
    const r = S.round;
    const l = b.dataset.letter;
    if (doubleTap('tip' + l)) return;
    if (!r.tips || !r.tips.open || r.result) return;
    if ((ui.tipSending || r.tips.myTip) === l) return;     // ten sam typ – nic do wysłania
    const key = ui.tipKey;
    ui.tipSending = l; ui.tipErr = '';
    renderQuestion();
    conn.emit('play:tip', { letter: l }).then((ack) => {
      if (ui.tipKey !== key) return;
      if (ui.tipSending === l) ui.tipSending = null;
      if (ack && ack.ok) { ui.tipLocal = l; buzz(20); }
      else ui.tipErr = tipErrText(ack);
      if (currentView === 'q') renderQuestion();
    });
  });

  // ---------- Głosowanie ----------
  function voteKeyOf(a) { return String(a.deadline); }
  function renderVote() {
    const r = S.round;
    const a = r.audience;
    const q = r.question;
    const key = voteKeyOf(a);
    if (ui.voteKey !== key) { ui.voteKey = key; ui.voteSending = null; ui.voteErr = ''; ui.voteLocal = null; }
    if (seen.voteKey !== key) { seen.voteKey = key; buzz([120, 60, 120]); }
    setView('vote', S.phase);
    setText($('vote-text'), q.text);
    const mine = a.myVote || ui.voteLocal;
    $('vote-answers').querySelectorAll('.p-ans').forEach((b) => {
      const l = b.dataset.letter;
      const removed = q.removed.includes(l);
      const txt = q.answers[l];
      setText(b.querySelector('.lz-text'), txt || '');
      b.classList.toggle('lz--gone', removed);
      b.classList.toggle('lz--selected', mine === l && ui.voteSending !== l);
      b.classList.toggle('is-sending', ui.voteSending === l);
      b.disabled = removed || txt == null;
      b.setAttribute('aria-pressed', mine === l ? 'true' : 'false');
    });
    setText($('vote-mine'), mine ? 'Twój głos: ' + mine : 'Dotknij odpowiedź, żeby zagłosować');
    const stEl = $('vote-status');
    setText(stEl, ui.voteErr ? ui.voteErr + ' Dotknij ponownie.' : ui.voteSending ? 'Wysyłanie…' : mine ? 'Możesz zmienić głos do końca czasu.' : '');
    stEl.className = 'p-status' + (ui.voteErr ? ' is-err' : '');
    tickNow();
    fit($('v-vote'));
  }
  $('vote-answers').addEventListener('click', (e) => {
    const b = e.target.closest('.p-ans');
    if (!b || b.disabled || !S || !S.round || !S.round.audience) return;
    const l = b.dataset.letter;
    const key = ui.voteKey;
    ui.voteSending = l; ui.voteErr = '';
    renderVote();
    conn.emit('play:vote', { letter: l }).then((ack) => {
      if (ui.voteKey !== key) return;
      if (ui.voteSending === l) ui.voteSending = null;
      if (ack && ack.ok) { ui.voteLocal = l; buzz(25); }
      else ui.voteErr = errText(ack, 'Nie udało się wysłać głosu.');
      if (S && S.round && S.round.audience && S.round.audience.status === 'voting' && currentView === 'vote') renderVote();
    });
  });

  // ---------- Telefon do przyjaciela ----------
  function phoneKeyOf(p) { return String(p.deadline); }
  function renderPhone() {
    const r = S.round;
    const p = r.phone;
    const q = r.question;
    const key = phoneKeyOf(p);
    if (ui.phoneKey !== key) {
      ui.phoneKey = key; ui.phonePick = null; ui.phoneConf = 50; ui.phoneSending = false; ui.phoneErr = ''; ui.phoneSent = null;
      $('phone-conf').value = '50';
    }
    if (seen.ringKey !== key && p.status === 'ringing') { seen.ringKey = key; buzz([400, 200, 400, 200, 400]); }
    setView('phone', S.phase);
    const v = $('v-phone');
    const answered = p.status !== 'ringing' || !!ui.phoneSent;
    const sentAns = p.answer || ui.phoneSent;
    v.classList.toggle('is-sent', answered);
    setText($('phone-title'), answered ? 'Dzięki za pomoc, ' + S.me.name + '!' : 'Dzwoni do Ciebie ' + r.player.name + '!');
    setText($('phone-text'), q ? q.text : '');
    const pick = sentAns ? sentAns.letter : ui.phonePick;
    $('phone-answers').querySelectorAll('.p-ans').forEach((b) => {
      const l = b.dataset.letter;
      const txt = q ? q.answers[l] : null;
      const removed = q ? q.removed.includes(l) : false;
      setText(b.querySelector('.lz-text'), txt || '');
      b.classList.toggle('lz--gone', removed);
      b.classList.toggle('is-empty', txt == null);
      b.classList.toggle('lz--selected', pick === l);
      b.disabled = answered || ui.phoneSending || removed || txt == null;
      b.setAttribute('aria-pressed', pick === l ? 'true' : 'false');
    });
    const conf = sentAns ? sentAns.confidence : ui.phoneConf;
    const range = $('phone-conf');
    range.disabled = answered || ui.phoneSending;
    if (sentAns) range.value = String(conf);
    setText($('phone-conf-val'), conf + '%');
    show($('phone-timer'), !answered);
    show($('phone-bar').parentNode, !answered);
    const sendBtn = $('phone-send');
    show(sendBtn, !answered);
    sendBtn.disabled = ui.phoneSending || !ui.phonePick;
    setText(sendBtn, ui.phoneSending ? 'Wysyłanie…' : ui.phoneErr ? 'Wyślij ponownie' : 'Wyślij podpowiedź');
    const stEl = $('phone-status');
    let msg = '';
    if (answered && sentAns) msg = 'Wysłano: ' + sentAns.letter + ' · pewność ' + sentAns.confidence + '%. ' + r.player.name + ' już to widzi.';
    else if (ui.phoneErr) msg = ui.phoneErr;
    else if (!ui.phonePick) msg = 'Wybierz odpowiedź i ustaw pewność.';
    setText(stEl, msg);
    stEl.className = 'p-status' + (ui.phoneErr ? ' is-err' : answered ? ' is-ok' : '');
    tickNow();
    fit(v);
  }
  $('phone-answers').addEventListener('click', (e) => {
    const b = e.target.closest('.p-ans');
    if (!b || b.disabled) return;
    ui.phonePick = b.dataset.letter; ui.phoneErr = '';
    renderPhone();
  });
  $('phone-conf').addEventListener('input', (e) => {
    ui.phoneConf = Number(e.target.value) || 0;
    setText($('phone-conf-val'), ui.phoneConf + '%');
  });
  $('phone-send').addEventListener('click', () => {
    if (!ui.phonePick || ui.phoneSending) return;
    const key = ui.phoneKey;
    const payload = { letter: ui.phonePick, confidence: ui.phoneConf };
    ui.phoneSending = true; ui.phoneErr = '';
    renderPhone();
    conn.emit('play:phone', payload).then((ack) => {
      if (ui.phoneKey !== key) return;
      ui.phoneSending = false;
      if (ack && ack.ok) { ui.phoneSent = payload; buzz(40); }
      else ui.phoneErr = errText(ack, 'Nie udało się wysłać podpowiedzi.');
      if (currentView === 'phone') render();
    });
  });

  // ---------- Koniec rundy ----------
  function renderFinal() {
    setView('final', S.phase);
    const r = S.round;
    const fin = r && r.final;
    const amount = fin ? fin.amount : 0;
    const mePlays = r && r.player.id === S.me.id;
    const win = S.phase === 'WIN';
    const zero = !win && amount === 0;
    setIcon($('final-ico'), win ? 'star' : 'trophy');
    setText($('final-kicker'), win ? 'Milion!' : fin && fin.reason === 'walkAway' ? 'Gracz rezygnuje' : 'Koniec gry gracza');
    // Przy 0 zł bez wielkiego „0 zł” – liczy się, jak daleko doszedł
    setText($('final-title'), !r ? '' : zero ? (mePlays ? 'Brawa za odwagę!' : 'Brawa dla: ' + r.player.name) : (mePlays ? 'Wygrywasz' : r.player.name + ' wygrywa'));
    setText($('final-amount'), zero ? '' : money(amount));
    show($('final-amount'), !zero);
    const ans = (l) => l + (r.question && r.question.answers[l] ? ': ' + r.question.answers[l] : '');
    let t = '';
    if (win) t = 'Wszystkie pytania! Brawo!';
    else if (r && r.result && r.result.ok === false) t = (zero ? 'Pytanie ' + r.level + ' z ' + S.game.ladder.length + '. ' : '') + 'Poprawna była ' + ans(r.result.correct) + '.';
    else if (fin && fin.reason === 'walkAway' && r.result && r.result.correct) t = 'Poprawna odpowiedź to ' + ans(r.result.correct) + '.';
    setText($('final-text'), t);
    // Wynik Twojego typu na ostatnim pytaniu
    const tips = r && r.tips;
    const ft = $('final-tip');
    let tt = '';
    let tc = 'p-tip-main';
    if (tips && tips.myTip && r.result && r.result.correct) {
      if (tips.myTip === r.result.correct) { tt = 'Twój typ trafiony! +' + TIP_POINTS * r.level + ' pkt'; tc += ' is-hit'; }
      else { tt = 'Twój typ: ' + tips.myTip + ' – pudło'; tc += ' is-miss'; }
    }
    setText(ft, tt);
    ft.className = tc;
    setText($('final-tips'), tipStatText());
  }

  // ---------- Koniec gry ----------
  function renderEnded() {
    setView('ended', 'ENDED');
    const t = (S.me && S.me.tip) || { points: 0, hits: 0, bestStreak: 0, rank: null, of: 0 };
    setText($('end-pts'), String(t.points));
    setText($('end-rank'), t.rank ? t.rank + '. miejsce z ' + t.of + ' typerów' : '');
    show($('end-rank'), !!t.rank);
    setText($('end-tips'), t.hits ? 'Trafienia: ' + t.hits + ' · najlepsza seria: ' + t.bestStreak : 'Tym razem bez trafień – następnym razem typuj odważnie!');
    const ol = $('end-hist');
    ol.textContent = '';
    const hist = S.history || [];
    const why = { walkAway: 'rezygnacja', win: 'milion!' };
    hist.forEach((h, i) => {
      ol.append(li((i + 1) + '.', h.name + (why[h.reason] ? ' – ' + why[h.reason] : ''), money(h.amount)));
    });
    if (!hist.length) ol.append(li('', 'Nikt jeszcze nie zagrał na fotelu.'));
  }

  // ---------- Efekty ----------
  function onFx(fx) {
    if (!fx || !S || !S.me) return;
    if (fx.type === 'fffStart' && !S.me.played) buzz(150);
    if (fx.type === 'winner' && fx.playerId === S.me.id) buzz([200, 100, 200]);
  }

  // ---------- Liczniki (zawsze z deadline serwera) ----------
  function timerTarget() {
    if (!S) return null;
    if (currentView === 'fff' && S.fff && S.fff.deadline) return { d: S.fff.deadline, total: ((S.fff.type === 'single' ? S.game.settings.fffSingleSeconds : S.game.settings.fffSeconds) || 20) * 1000, t: $('fff-timer'), bar: $('fff-bar') };
    const r = S.round;
    if (!r) return null;
    if (currentView === 'vote' && r.audience) return { d: r.audience.deadline, total: (S.game.settings.audienceSeconds || 20) * 1000, t: $('vote-timer'), bar: $('vote-bar') };
    if (currentView === 'phone' && r.phone) return { d: r.phone.deadline, total: (S.game.settings.phoneSeconds || 30) * 1000, t: $('phone-timer'), bar: $('phone-bar') };
    return null;
  }
  let expiredKey = null;
  function tickNow() {
    const x = timerTarget();
    if (x && x.d) {
      const ms = left(x.d);
      setText(x.t, String(Math.ceil(ms / 1000)));
      x.t.classList.toggle('is-low', ms <= 5000);
      x.bar.style.transform = 'scaleX(' + Math.min(1, ms / x.total).toFixed(3) + ')';
      // Po upływie czasu odśwież widok (np. „Czas minął”)
      const k = currentView + x.d;
      if (ms <= 0 && expiredKey !== k) { expiredKey = k; render(); }
    }
    // Telefon u innych: licznik w komunikacie
    if (currentView === 'q' && S && S.round && S.round.phone && S.round.phone.status === 'ringing') {
      setText($('q-banner'), phoneBanner(S.round));
    }
    // Wyniki eliminacji – pokaż w chwili revealAt
    if (S && S.phase === 'FFF_RESULTS' && S.fff && S.fff.revealAt && seen.revealAt !== S.fff.revealAt && M.now() >= S.fff.revealAt) { seen.revealAt = S.fff.revealAt; render(); }
  }
  setInterval(tickNow, 200);

  // ---------- Dopasowanie fontu (bez przewijania w trakcie pytania) ----------
  function fit(view) {
    if (!view || !view.classList.contains('view--fit')) return;
    let k = 1;
    view.style.setProperty('--k', '1');
    for (let i = 0; i < 9 && view.scrollHeight > view.clientHeight + 1; i++) {
      k -= 0.06;
      view.style.setProperty('--k', k.toFixed(2));
    }
  }
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { if (currentView) fit($('v-' + currentView)); }, 120);
  });

  // ---------- Start ----------
  render();
  if (!joinIntent && !joinPin) setTimeout(() => { try { pinIn.focus({ preventScroll: true }); } catch (e) { /* nic */ } }, 50);
  else if (!joinIntent && !joinName) setTimeout(() => { try { nameIn.focus({ preventScroll: true }); } catch (e) { /* nic */ } }, 50);
})();
