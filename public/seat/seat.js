/* Tablet gracza – /seat. Gracz widzi pytanie dopiero po „Pokaż” prowadzącego, dotknięcie odpowiedzi
   = propozycja (zatwierdza prowadzący), może poprosić o koło. Bez dźwięku. */
(function () {
  'use strict';

  const LETTERS = ['A', 'B', 'C', 'D'];
  const Q_PHASES = ['Q_READY', 'Q_SHOWN', 'Q_ANSWERS', 'Q_SELECTED', 'Q_LOCKED', 'Q_REVEAL'];
  const ASK_PHASES = ['Q_SHOWN', 'Q_ANSWERS', 'Q_SELECTED'];
  const LIFE_NAMES = { fifty: '50:50', audience: 'pytanie do publiczności', phone: 'telefon do przyjaciela' };

  const $ = (id) => document.getElementById(id);
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function clear(e) { while (e.firstChild) e.removeChild(e.firstChild); }
  function show(e, on) { e.classList.toggle('hidden', !on); }

  let S = null;
  let conn = null;
  let flash = null;          // chwilowy komunikat (np. błąd prośby)
  let flashTimer = null;
  let qKey = null;           // treść bieżącego pytania – do animacji wjazdu
  let seen = new Set();      // odpowiedzi już pokazane (animujemy tylko nowe)
  let revealKey = null;
  let endedTimer = null;
  let sending = null;        // litera propozycji wysłanej, a jeszcze niepotwierdzonej (natychmiastowa reakcja)

  function money(n) { return Milion.fmt.money(n, S && S.game ? S.game.currency : 'zł'); }

  function say(msg, ms) {
    flash = msg;
    clearTimeout(flashTimer);
    flashTimer = setTimeout(() => { flash = null; render(); }, ms || 3500);
    render();
  }

  // ---------- Widoki ----------
  function view(id) {
    for (const s of ['s-pair', 's-wait', 's-game', 's-end']) show($(s), s === id);
  }

  function wait(label, title, text, deadline) {
    view('s-wait');
    $('wait-label').textContent = label || '';
    $('wait-title').textContent = title || '';
    $('wait-text').textContent = text || '';
    const t = $('wait-timer');
    if (deadline) { t.dataset.deadline = deadline; show(t, true); } else { delete t.dataset.deadline; show(t, false); }
  }

  function render() {
    const st = S;
    if (!st) return;
    $('scene').dataset.phase = st.phase;
    document.body.dataset.phase = st.phase;
    document.body.classList.toggle('is-revealing', !!st.revealing);
    const r = st.round;
    switch (st.phase) {
      case 'PAIRING':
        view('s-pair');
        $('pair-code').textContent = st.pairCode || '······';
        break;
      case 'LOBBY':
        if (st.history && st.history.length) wait('Gorący fotel', 'Dziękujemy!', 'Za chwilę kolejny gracz.');
        else wait('Gorący fotel', 'Czekamy na start', 'Gracza na ten fotel wyłonią eliminacje.');
        break;
      case 'FFF_QUESTION':
        wait('Eliminacje', 'Czekaj – trwają eliminacje', 'Kto najszybciej odpowie poprawnie, usiądzie tutaj.', st.fff && st.fff.deadline);
        break;
      case 'FFF_RESULTS':
        wait('Eliminacje', 'Eliminacje zakończone', 'Za chwilę poznamy gracza…');
        break;
      case 'INTRO_PLAYER':
        wait('Gorący fotel', 'Witaj, ' + (r ? r.player.name : '') + '!',
          'Siadasz na gorącym fotelu. Pierwsze pytanie za ' + money(st.game.ladder[0].amount) + ', a gra toczy się o ' + money(st.game.ladder[st.game.ladder.length - 1].amount) + '.');
        break;
      case 'GAME_OVER':
      case 'WIN':
        renderEnd(st);
        break;
      case 'ENDED':
        wait('Koniec', 'Gra zakończona', 'Dziękujemy za wspólną grę!');
        // tablet wraca do parowania, gotowy na kolejną grę
        clearTimeout(endedTimer);
        endedTimer = setTimeout(() => { if (S && S.phase === 'ENDED' && conn) conn.rejoin(); }, 15000);
        break;
      default:
        if (Q_PHASES.includes(st.phase) && r) renderGame(st);
    }
    tick();
    requestAnimationFrame(fitAll);
  }

  function renderEnd(st) {
    view('s-end');
    const r = st.round;
    const f = r && r.final;
    const win = st.phase === 'WIN';
    $('end-label').textContent = win ? 'Wygrana!' : 'Koniec gry';
    $('end-title').textContent = (r ? r.player.name + ', w' : 'W') + 'ygrywasz';
    $('end-amount').textContent = f ? money(f.amount) : '';
    let txt = '';
    if (f && f.reason === 'win') txt = 'Gratulacje! Doszedłeś do samego końca drogi.';
    else if (f && f.reason === 'walkAway') txt = 'Rezygnujesz z dalszej gry i zabierasz to, co już masz.';
    else if (f) txt = 'Tym razem odpowiedź była błędna, ale kwota gwarantowana zostaje Twoja.';
    const res = r && r.result;
    const q = r && r.question;
    $('end-text').textContent = txt;
    const cor = res && res.correct && q && f && f.reason !== 'win' ? 'Poprawna odpowiedź: ' + res.correct + ': ' + (q.answers[res.correct] || '') : '';
    $('end-correct').textContent = cor;
    show($('end-correct'), !!cor);
    document.body.classList.toggle('is-win', win);
  }

  function canPropose(st) {
    const q = st.round && st.round.question;
    return !!q && !st.revealing && !q.locked && q.shownCount === 4 && (st.phase === 'Q_ANSWERS' || st.phase === 'Q_SELECTED');
  }

  function renderGame(st) {
    view('s-game');
    document.body.classList.remove('is-win');
    const r = st.round;
    const q = r.question;
    const ladder = st.game.ladder;
    const enabled = st.game.lifelines || [];

    // Koła
    for (const k of ['fifty', 'audience', 'phone']) {
      const b = $('life-' + k);
      const wrap = b.parentElement;
      show(wrap, enabled.includes(k));
      const s = r.lifelines[k];
      const req = r.request === k;
      b.className = 'lifeline lz' + (s === 'used' || s === 'disabled' ? ' is-used' : '') + (s === 'active' ? ' is-active' : '') + (req ? ' is-requested' : '');
      const can = s === 'available' && !req && ASK_PHASES.includes(st.phase) && !st.revealing;
      b.disabled = !can;
      let lbl = '';
      if (req) lbl = 'Prośba wysłana';
      else if (s === 'active') lbl = 'Trwa';
      else if (s === 'used') lbl = 'Użyte';
      else if (s === 'available') lbl = can ? 'Poproś' : '';
      $('lst-' + k).textContent = lbl;
      $('lst-' + k).className = 's-life-st' + (req ? ' is-req' : '');
    }

    // Kwoty
    $('amt-for').textContent = money(r.winnings.playingFor);
    $('amt-cur').textContent = money(r.winnings.current);
    $('amt-wrong').textContent = money(r.winnings.ifWrong);

    // Pytanie
    const step = ladder[r.level - 1] || { amount: 0 };
    const sq = $('s-q');
    if (q) {
      $('q-text').textContent = q.text;
      sq.classList.remove('s-q--wait');
    } else {
      $('q-text').textContent = 'Pytanie ' + r.level + ' za ' + money(step.amount);
      sq.classList.add('s-q--wait');
    }
    const key = q ? r.level + '|' + q.text : null;
    if (key !== qKey) {
      qKey = key;
      seen = new Set();
      if (q) { sq.classList.remove('anim-rise'); void sq.offsetWidth; sq.classList.add('anim-rise'); }
    }

    // Odpowiedzi
    const res = r.result;
    const revealed = st.phase === 'Q_REVEAL' && res;
    const rk = revealed ? key + '|' + res.correct : null;
    const newReveal = rk && rk !== revealKey;
    revealKey = rk;
    const pick = canPropose(st);
    if (sending && (!pick || (q && q.proposal === sending))) sending = null;
    const prop = sending || (q && q.proposal);
    LETTERS.forEach((l, i) => {
      const b = $('ans-' + l);
      const txt = q ? q.answers[l] : null;
      let cls = 'lz lz--mark s-ans';
      const removed = q && q.removed.includes(l);
      if (!q || txt == null) cls += ' lz--dim s-ans--empty';
      else if (removed) cls += ' lz--gone';
      else if (revealed && res.correct === l) cls += ' lz--correct' + (newReveal ? ' lz--flash' : '');
      else if (revealed && q.selected === l) cls += ' lz--wrong';
      else if (q.locked && q.selected === l) cls += ' lz--locked';
      else if (q.selected === l) cls += ' lz--selected';
      else if (prop === l) cls += ' lz--proposal' + (sending === l ? ' is-sending' : '');
      if (q && txt != null && !seen.has(l)) {
        seen.add(l);
        cls += i % 2 === 0 ? ' anim-left' : ' anim-right';
      } else if (b.classList.contains('anim-left') || b.classList.contains('anim-right')) {
        // animacja już była – zostawiamy klasę, żeby nie migało
        cls += b.classList.contains('anim-left') ? ' anim-left' : ' anim-right';
      }
      b.className = cls;
      b.querySelector('.lz-text').textContent = txt || '';
      b.disabled = !pick || !!removed || txt == null;
      b.setAttribute('aria-pressed', prop === l ? 'true' : 'false');
    });

    // Komunikat „co teraz”
    $('s-status').textContent = statusText(st);
    $('s-status').className = 's-status' + (q && prop && !q.locked && st.phase !== 'Q_REVEAL' && prop !== q.selected ? ' is-prop' : '')
      + (revealed ? (res.ok ? ' is-ok' : ' is-bad') : '');

    renderPanels(st);
    renderLadder(st);
  }

  function statusText(st) {
    if (flash) return flash;
    if (sending) return 'Wysyłam propozycję: ' + sending + '…';
    const r = st.round;
    const q = r.question;
    const a = r.audience;
    const ph = r.phone;
    if (st.phase === 'Q_READY') return 'Za chwilę pytanie nr ' + r.level + ' za ' + money(r.winnings.playingFor) + '.';
    if (st.revealing) return 'Sprawdzamy odpowiedź…';
    if (st.phase === 'Q_REVEAL' && r.result) {
      return r.result.ok ? 'Dobrze! Masz już ' + money(r.winnings.current) + '.' : 'Niestety – poprawna odpowiedź to ' + r.result.correct + '.';
    }
    if (a && a.status === 'voting') return 'Pytamy publiczność… Poczekaj na wynik głosowania.';
    if (ph && ph.status === 'ringing') return ph.friend ? 'Dzwonisz do: ' + ph.friend.name + '. Przeczytaj pytanie!' : 'Rozmowa z przyjacielem – czas leci!';
    if (r.request) return 'Poprosiłeś o koło: ' + LIFE_NAMES[r.request] + '. Czekaj na prowadzącego.';
    if (!q) return '';
    if (q.locked) return 'Ostateczna odpowiedź: ' + q.selected + '. Trzymamy kciuki!';
    if (q.shownCount < 4) return 'Prowadzący czyta pytanie i odpowiedzi…';
    if (q.selected && q.proposal && q.proposal !== q.selected) return 'Twoja propozycja: ' + q.proposal + ' – czekaj, aż prowadzący zatwierdzi.';
    if (q.selected) return 'Zaznaczono ' + q.selected + '. Chcesz zmienić? Dotknij innej odpowiedzi.';
    if (q.proposal) return 'Twoja propozycja: ' + q.proposal + ' – czekaj, aż prowadzący zatwierdzi.';
    return 'Dotknij odpowiedzi, którą wybierasz.';
  }

  function renderPanels(st) {
    const r = st.round;
    const q = r.question;
    const a = r.audience;
    const pa = $('p-aud');
    show(pa, !!a);
    if (a) {
      const meta = $('aud-meta');
      clear(meta);
      if (a.status === 'voting') {
        const t = el('span', 's-timer-sm');
        t.dataset.deadline = a.deadline;
        meta.appendChild(t);
        meta.appendChild(el('span', null, ' · ' + a.voted + '/' + a.eligible));
      } else meta.appendChild(el('span', null, 'Wynik'));
      const box = $('aud-bars');
      clear(box);
      if (a.percent) {
        const max = Math.max(1, ...LETTERS.map((l) => a.percent[l] || 0));
        for (const l of LETTERS) {
          const v = a.percent[l] || 0;
          const c = el('div', 's-bar' + (q && q.removed.includes(l) ? ' is-gone' : '') + (a.status === 'closed' && v === max && v > 0 ? ' is-top' : ''));
          c.appendChild(el('span', 's-bar-pct', v + '%'));
          const tr = el('div', 's-bar-track');
          const fill = el('div', 's-bar-fill');
          fill.style.height = v + '%';
          tr.appendChild(fill);
          c.appendChild(tr);
          c.appendChild(el('span', 's-bar-l', l));
          box.appendChild(c);
        }
      } else box.appendChild(el('p', 's-wait-txt', 'Głosowanie trwa – wynik po zamknięciu.'));
    }
    const ph = r.phone;
    show($('p-phone'), !!ph);
    if (ph) {
      const meta = $('phone-meta');
      clear(meta);
      if (ph.status === 'ringing') { const t = el('span', 's-timer-sm'); t.dataset.deadline = ph.deadline; meta.appendChild(t); }
      const body = $('phone-body');
      clear(body);
      const who = ph.friend ? ph.friend.name : 'Rozmowa na żywo';
      body.appendChild(el('div', 's-phone-who', who));
      if (ph.answer && ph.answer.letter) {
        const line = el('div', 's-phone-ans');
        line.appendChild(el('span', null, 'Odpowiada: '));
        line.appendChild(el('b', 'gold', ph.answer.letter));
        body.appendChild(line);
        if (ph.answer.confidence != null) {
          body.appendChild(el('div', 's-phone-conf', 'Pewność: ' + ph.answer.confidence + '%'));
          const m = el('div', 's-conf');
          const f = el('div', 's-conf-fill');
          f.style.width = Math.max(0, Math.min(100, ph.answer.confidence)) + '%';
          m.appendChild(f);
          body.appendChild(m);
        }
      } else if (ph.status === 'ringing') body.appendChild(el('div', 's-wait-txt', ph.friend ? 'Czekamy na odpowiedź…' : 'Porozmawiaj z przyjacielem.'));
      else body.appendChild(el('div', 's-wait-txt', 'Rozmowa zakończona.'));
    }
  }

  function renderLadder(st) {
    const box = $('s-ladder');
    clear(box);
    const r = st.round;
    const won = st.phase === 'Q_REVEAL' && r.result && r.result.ok;
    st.game.ladder.forEach((step, i) => {
      const n = i + 1;
      let cls = 'ladder-step';
      if (step.safe) cls += ' is-safe';
      if (n < r.level) cls += ' is-passed';
      if (n === r.level) cls += won ? ' is-won' : ' is-current';
      const d = el('div', cls);
      d.appendChild(el('span', 'n', String(n)));
      d.appendChild(el('span', 'star', step.safe ? '★' : ''));
      d.appendChild(el('span', 'amt', money(step.amount)));
      box.appendChild(d);
    });
  }

  // ---------- Dotyk ----------
  for (const l of LETTERS) {
    $('ans-' + l).addEventListener('click', async () => {
      if (!S || !canPropose(S) || !conn) return;
      const q = S.round.question;
      if (q.removed.includes(l) || (q.proposal === l && !sending)) return;
      // od razu widać dotknięcie (stan z serwera przyjdzie po RTT)
      sending = l;
      render();
      const ack = await conn.emit('seat:propose', { letter: l });
      if (sending === l) sending = null;
      if (!ack.ok) say(ack.message || 'Nie udało się wysłać propozycji.');
      else render();
    });
  }
  for (const k of ['fifty', 'audience', 'phone']) {
    $('life-' + k).addEventListener('click', async () => {
      if (!conn) return;
      const ack = await conn.emit('seat:lifeline', { type: k });
      if (!ack.ok) say(ack.message || 'Nie udało się poprosić o koło.');
    });
  }

  // ---------- Liczniki ----------
  function tick() {
    for (const t of document.querySelectorAll('[data-deadline]')) {
      const s = Milion.fmt.secondsLeft(Number(t.dataset.deadline));
      t.textContent = Milion.fmt.clock(s);
      t.classList.toggle('is-low', s <= 5);
    }
  }
  setInterval(tick, 200);

  // ---------- Dopasowanie tekstu ----------
  function fitText(span, max, min) {
    const box = span.parentElement;
    if (!box || !box.clientHeight) return;
    let s = max;
    span.style.fontSize = s + 'px';
    const room = box.clientHeight - 8;
    while (s > min && span.scrollHeight > room) { s -= 1; span.style.fontSize = s + 'px'; }
  }
  function fitAll() {
    const small = window.innerWidth < 700;
    fitText($('q-text'), small ? 24 : 34, 16);
    for (const l of LETTERS) fitText($('ans-' + l).querySelector('.lz-text'), small ? 22 : 30, 14);
  }
  window.addEventListener('resize', () => requestAnimationFrame(fitAll));

  // ---------- Pełny ekran i blokada wygaszania ----------
  const fsBtn = $('fs-btn');
  if (!document.fullscreenEnabled) show(fsBtn, false);
  fsBtn.addEventListener('click', () => {
    try {
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
      else document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
    } catch (e) { /* brak wsparcia */ }
    wakeLock();
  });
  let wl = null;
  async function wakeLock() {
    try {
      if (!('wakeLock' in navigator) || wl || document.visibilityState !== 'visible') return;
      wl = await navigator.wakeLock.request('screen');
      wl.addEventListener('release', () => { wl = null; });
    } catch (e) { wl = null; }
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') wakeLock(); });
  document.addEventListener('pointerdown', wakeLock, { passive: true });
  wakeLock();

  // ---------- Połączenie ----------
  function setStatus(s) {
    const badge = $('conn-badge');
    const weak = s === 'weak';
    badge.textContent = weak ? 'Słabe połączenie' : 'Brak połączenia – łączę ponownie…';
    badge.classList.toggle('conn-badge--weak', weak);
    show(badge, weak || s === 'offline' || (s === 'connecting' && S != null));
  }

  conn = Milion.connect({
    role: 'seat',
    onStatus: setStatus,
    onJoin: (ack) => {
      if (ack && ack.ok) { if (ack.gameId) show($('pair-note'), false); return; }
      if (ack && ack.error !== 'OFFLINE') { $('pair-note').textContent = ack.message || 'Nie udało się połączyć.'; show($('pair-note'), true); }
    },
    onFx: (fx) => {
      if (fx && fx.type === 'safeReached') say('Masz już gwarantowane ' + money(fx.amount) + '!', 6000);
    },
    onState: (st) => {
      if (!st) return;
      if (st.phase !== 'ENDED') clearTimeout(endedTimer);
      S = st;
      render();
    },
    onKicked: (msg) => {
      S = { phase: 'PAIRING', pairCode: '······' };
      render();
      $('pair-note').textContent = (msg && msg.message) || 'Tablet został odłączony.';
      show($('pair-note'), true);
      // nowy kod parowania
      setTimeout(() => conn.rejoin(), 1200);
    },
  });
})();
