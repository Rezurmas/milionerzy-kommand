/* Panel prowadzącego – /host?t=<token>. Prowadzący NIE dostaje poprawnej odpowiedzi przed ODKRYJ
   (filtr serwera), więc panel tylko steruje i pokazuje wynik po odkryciu. */
(function () {
  'use strict';

  const LETTERS = ['A', 'B', 'C', 'D'];
  const Q_PHASES = ['Q_READY', 'Q_SHOWN', 'Q_ANSWERS', 'Q_SELECTED', 'Q_LOCKED', 'Q_REVEAL'];
  const BEFORE_LOCK = ['Q_READY', 'Q_SHOWN', 'Q_ANSWERS', 'Q_SELECTED'];
  const AFTER_ROUND = ['LOBBY', 'FFF_RESULTS', 'GAME_OVER', 'WIN'];
  const LIFE_NAMES = { fifty: '50:50', audience: 'pytanie do publiczności', phone: 'telefon do przyjaciela' };
  const LIFE_ST = { available: 'dostępne', active: 'trwa', used: 'użyte', disabled: 'wyłączone' };
  const REASONS = { wrong: 'Błędna odpowiedź – zabiera kwotę gwarantowaną.', walkAway: 'Rezygnacja – zabiera bieżącą kwotę.', win: 'Wygrana główna!' };
  const REASON_SHORT = { wrong: 'błąd', walkAway: 'rezygnacja', win: 'wygrana' };

  const $ = (id) => document.getElementById(id);
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function clear(e) { while (e.firstChild) e.removeChild(e.firstChild); }
  function show(e, on) { e.classList.toggle('hidden', !on); }

  // ---------- Token prowadzącego: z adresu do sessionStorage, pasek adresu bez tokenu ----------
  const TKEY = 'milion:hostToken';
  let memToken = null;
  const ss = {
    get() { try { return window.sessionStorage.getItem(TKEY); } catch (e) { return memToken; } },
    set(v) { memToken = v; try { window.sessionStorage.setItem(TKEY, v); } catch (e) { /* tryb prywatny */ } },
    del() { memToken = null; try { window.sessionStorage.removeItem(TKEY); } catch (e) { /* nic */ } },
  };
  let hostToken = Milion.qs('t');
  if (hostToken) {
    ss.set(hostToken);
    try { history.replaceState(null, '', window.location.pathname); } catch (e) { /* stara przeglądarka */ }
  } else {
    hostToken = ss.get();
  }

  // ---------- Stan panelu ----------
  let S = null;              // ostatni stan z serwera
  let conn = null;
  let status = 'connecting';
  let pending = 0;           // akcje czekające na ack
  let awaitState = false;    // po ack czekamy na nowy stan (bez podwójnych kliknięć)
  let awaitTimer = null;
  let pairOpen = false;      // pasek parowania otwarty ręcznie
  let peopleOpen = false;    // szuflada uczestników poza lobby
  let fffChoice = null;      // ręcznie wybrany zwycięzca eliminacji
  let lastPhase = null;
  let fatal = false;         // zły link / odłączony – nie renderujemy gry

  // ---------- Komunikaty ----------
  function toast(msg, kind) {
    const t = el('div', 'toast' + (kind ? ' toast--' + kind : ''), msg);
    $('toasts').appendChild(t);
    setTimeout(() => { t.classList.add('toast--out'); setTimeout(() => t.remove(), 400); }, kind === 'err' ? 5000 : 3200);
  }

  function showFatal(title, text) {
    fatal = true;
    S = null;
    document.body.classList.add('is-fatal');
    $('msg-title').textContent = title;
    $('msg-text').textContent = text || '';
    for (const v of document.querySelectorAll('.view')) show(v, v.id === 'v-msg');
    show($('pair'), false);
    show($('people'), false);
    show($('drawer'), false);
    $('scene').dataset.phase = 'ERROR';
    syncTestIds();
  }

  // ---------- Okno potwierdzenia / wyboru ----------
  let modalResolve = null;
  function modal({ title, text, yes = 'OK', no = 'Anuluj', danger = false, body = null, hideYes = false, onOpen = null }) {
    if (modalResolve) modalResolve(false);
    $('modal-title').textContent = title;
    $('modal-text').textContent = text || '';
    show($('modal-text'), !!text);
    const mb = $('modal-body');
    clear(mb);
    if (body) mb.appendChild(body);
    const y = $('modal-yes');
    y.textContent = yes;
    y.className = 'btn ' + (danger ? 'btn--danger' : 'btn--primary');
    show(y, !hideYes);
    $('modal-no').textContent = no;
    show($('modal'), true);
    return new Promise((resolve) => {
      modalResolve = (v) => { modalResolve = null; show($('modal'), false); resolve(v); };
      if (onOpen) onOpen(); else setTimeout(() => (hideYes ? $('modal-no') : y).focus(), 0);
    });
  }
  $('modal-yes').addEventListener('click', () => {
    if (!modalResolve) return;
    const inp = $('modal-body').querySelector('input');
    modalResolve(inp ? inp.value : true);
  });
  $('modal-no').addEventListener('click', () => modalResolve && modalResolve(false));
  $('modal').addEventListener('click', (e) => { if (e.target === $('modal') && modalResolve) modalResolve(false); });

  function pickPlayer(title, list) {
    const box = el('div', 'pick-list');
    if (!list.length) box.appendChild(el('p', 'muted', 'Brak uczestników do wyboru.'));
    for (const p of list) {
      const b = el('button', 'btn pick-item');
      b.type = 'button';
      b.dataset.testid = 'pick-' + p.id;
      b.setAttribute('data-testid', 'pick-' + p.id);
      const d = el('span', 'dot' + (p.connected ? ' is-on' : '') + (p.noDevice ? ' dot--nodev' : ''));
      b.appendChild(d);
      b.appendChild(el('span', 'pick-name', p.name));
      if (p.played) b.appendChild(el('span', 'tag', 'już grał'));
      if (p.noDevice) b.appendChild(el('span', 'tag tag--nodev', 'bez telefonu'));
      else if (!p.connected) b.appendChild(el('span', 'tag tag--off', 'rozłączony'));
      b.addEventListener('click', () => modalResolve && modalResolve(p.id));
      box.appendChild(b);
    }
    return modal({ title, body: box, hideYes: true, no: 'Anuluj' });
  }

  function promptName(current, opts) {
    const o = opts || {};
    const box = el('div');
    const inp = el('input', 'modal-input');
    inp.type = 'text';
    inp.maxLength = 20;
    inp.value = current;
    inp.setAttribute('data-testid', o.testid || 'rename-input');
    inp.setAttribute('aria-label', 'Imię');
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('modal-yes').click(); } });
    box.appendChild(inp);
    if (o.error) box.appendChild(el('p', 'modal-err', o.error));
    return modal({ title: o.title || 'Zmień imię', text: o.text || 'Nowe imię (1–20 znaków):', body: box, yes: o.yes || 'Zapisz', onOpen: () => setTimeout(() => { inp.focus(); inp.select(); }, 0) });
  }

  // Okno z imieniem; przy błędzie imienia (BAD_NAME) pyta ponownie z komunikatem.
  async function askName(type, current, extra, opts) {
    let name = current;
    let error = null;
    for (;;) {
      const v = await promptName(name, Object.assign({}, opts, { error }));
      if (typeof v !== 'string' || !v.trim()) return;
      name = v.trim();
      if (type === 'rename' && name === current) return;
      const ack = await act(type, Object.assign({ name }, extra), { quietCodes: ['BAD_NAME'] });
      if (!ack || ack.ok || ack.error !== 'BAD_NAME') return ack;
      error = ack.message || 'Wybierz inne imię.';
    }
  }

  function confirmDlg(title, text, yes, danger) { return modal({ title, text, yes, danger: danger !== false }); }

  // ---------- Wysyłanie akcji ----------
  function busy() { return pending > 0 || awaitState; }

  // Czytelne komunikaty dla błędów, które serwer opisuje zbyt ogólnie albo bez kontekstu.
  const ERR_HINT = {
    BAD_NAME: 'Wybierz inne imię (1–20 znaków, z literą lub cyfrą, bez wulgaryzmów).',
    NO_TIE: 'Nie ma już remisu – zwycięzca jest wybrany.',
    NOT_CONNECTED: 'Ten uczeń nie jest teraz połączony – wybierz kogoś innego.',
    HOT_SEAT: 'Gracza w fotelu nie można usunąć.',
    FULL: 'Gra ma już maksymalną liczbę uczestników.',
    RATE_LIMIT: 'Za dużo prób naraz – odczekaj chwilę.',
    REVEALING: 'Poczekaj – trwa odkrywanie odpowiedzi.',
    LIFELINE_ACTIVE: 'Najpierw zakończ trwające koło ratunkowe.',
    OFFLINE: 'Brak połączenia z serwerem – akcja nie została wysłana.',
    TIMEOUT: 'Serwer nie odpowiada – spróbuj jeszcze raz.',
  };
  function errText(ack) {
    if (!ack) return 'Nie udało się wykonać akcji.';
    return ack.message || ERR_HINT[ack.error] || 'Nie udało się wykonać akcji (' + (ack.error || 'błąd') + ').';
  }

  async function act(type, data, opts) {
    if (!conn || busy()) return null;
    pending++;
    render();
    const ack = await conn.action(type, data);
    pending--;
    if (!ack || !ack.ok) {
      if (!(opts && opts.quietCodes && ack && opts.quietCodes.includes(ack.error))) toast(errText(ack), 'err');
    } else if (type === 'removeDisconnected') {
      toast(ack.removed ? 'Usunięto rozłączonych: ' + ack.removed + '.' : 'Nie było kogo usunąć.', 'ok');
    } else if (type === 'addPlayer') {
      toast('Dodano ucznia bez telefonu: ' + (data && data.name) + '.', 'ok');
    } else if (type !== 'pair' && type !== 'unpair' && type !== 'lockJoin' && type !== 'rename' && type !== 'rules') {
      // stan po akcji przychodzi zaraz po ack – do tego czasu przyciski zostają zablokowane
      awaitState = true;
      clearTimeout(awaitTimer);
      awaitTimer = setTimeout(() => { awaitState = false; render(); }, 600);
    }
    render();
    return ack;
  }

  function money(n) { return Milion.fmt.money(n, S && S.game ? S.game.currency : 'zł'); }
  function playerById(id) { return (S && S.players || []).find((p) => p.id === id) || null; }
  function hotSeatId() { return S && S.round && S.round.player ? S.round.player.id : null; }

  // Potwierdzenia akcji nieodwracalnych
  async function confirmFor(type, b) {
    const r = S && S.round;
    switch (type) {
      case 'walkAway': {
        const name = r ? r.player.name : 'Gracz';
        return confirmDlg('Gracz rezygnuje?', name + ' kończy grę i zabiera ' + money(r ? r.winnings.current : 0) + '. Tego nie da się cofnąć.', 'Tak, rezygnuje');
      }
      case 'replaceQuestion':
        return confirmDlg('Wymienić pytanie?', 'Serwer wylosuje inne pytanie z tego poziomu. Bieżące zniknie z ekranów, a pytanie zacznie się od nowa.', 'Wymień pytanie');
      case 'endGame':
        return confirmDlg('Zakończyć całą grę?', 'Wszystkie urządzenia zobaczą koniec gry, a link prowadzącego przestanie działać. Tego nie da się cofnąć.', 'Zakończ grę');
      case 'unpair': {
        const nm = b.dataset.role === 'screen' ? 'projektor' : 'tablet';
        return confirmDlg('Odłączyć ' + nm + '?', 'Urządzenie pokaże nowy kod parowania – trzeba będzie je połączyć ponownie.', 'Odłącz');
      }
      case 'removeDisconnected': {
        const n = disconnectedList(S).length;
        return confirmDlg('Usunąć rozłączonych?', 'Z listy zniknie ' + n + ' ' + plural(n, 'rozłączony uczestnik', 'rozłączonych uczestników', 'rozłączonych uczestników') + '. Uczniowie bez telefonu i gracz w fotelu zostają. Kto wróci z tym samym telefonem, dołączy ponownie.', 'Usuń');
      }
      case 'toLobby':
        return true;
      default:
        return true;
    }
  }

  function payloadFor(type, b) {
    const S0 = S || {};
    switch (type) {
      case 'select': return { letter: b.dataset.letter };
      case 'unpair': return { role: b.dataset.role };
      case 'lockJoin': return { locked: !(S0.game && S0.game.joinLocked) };
      case 'rules': return { on: !S0.showRules };
      case 'phoneStart': {
        if (b.dataset.live) return {};
        const v = $('phone-friend').value;
        return v ? { friendId: v } : {};
      }
      case 'confirmWinner': {
        const f = S0.fff;
        const id = fffChoice || (f && f.winnerId);
        return id ? { playerId: id } : {};
      }
      default: return {};
    }
  }

  async function runButton(b) {
    if (b.disabled || busy()) return;
    if (b.dataset.ui) return runUi(b.dataset.ui, b);
    const type = b.dataset.act;
    if (type === 'assignPlayer') {
      const list = (S.players || []).slice().sort((x, y) => (x.played - y.played) || ((y.connected || y.noDevice) - (x.connected || x.noDevice)));
      const id = await pickPlayer('Kto siada na gorącym fotelu?', list);
      if (id) act('assignPlayer', { playerId: id });
      return;
    }
    if (type === 'kick') {
      const p = playerById(b.dataset.player);
      if (!p) return;
      if (await confirmDlg('Usunąć uczestnika?', 'Usunąć „' + p.name + '” z gry? Nie wróci z tym samym telefonem.', 'Usuń')) act('kick', { playerId: p.id });
      return;
    }
    if (type === 'rename') {
      const p = playerById(b.dataset.player);
      if (!p) return;
      await askName('rename', p.name, { playerId: p.id });
      return;
    }
    if (!(await confirmFor(type, b))) return;
    act(type, payloadFor(type, b));
  }

  // Zmiana zestawu pytań między graczami: lista zestawów organizatora → wybór → gra wraca do lobby.
  async function chooseSet() {
    if (!conn || busy()) return;
    const ack = await conn.action('listSets');
    if (!ack || !ack.ok) { toast(errText(ack), 'err'); return; }
    const box = el('div', 'pick-list');
    const sets = ack.sets || [];
    if (sets.length < 2) box.appendChild(el('p', 'muted', 'Organizator ma tylko jeden zestaw. Nowy zestaw dodaje się w panelu organizatora (/admin → Zestawy).'));
    for (const it of sets) {
      const b = el('button', 'btn pick-item' + (it.current ? ' is-current' : ''));
      b.type = 'button';
      b.disabled = !it.available;
      b.setAttribute('data-testid', 'set-' + it.id);
      b.appendChild(el('span', 'pick-name', it.name));
      b.appendChild(el('span', 'tag', it.questions + ' pyt. · ' + it.fff + ' elim.'));
      if (it.reason) b.appendChild(el('span', 'tag' + (it.current ? '' : ' tag--off'), it.reason));
      b.addEventListener('click', () => modalResolve && modalResolve(it.id));
      box.appendChild(b);
    }
    const inRound = S && S.phase !== 'LOBBY';
    const id = await modal({
      title: 'Zmień zestaw pytań',
      text: 'Nowy zestaw obowiązuje od kolejnych eliminacji. Uczestnicy, wyniki i ranking typerów zostają.' + (inRound ? ' Projektor wróci do lobby.' : ''),
      body: box, hideYes: true, no: 'Anuluj',
    });
    if (!id) return;
    const r = await act('changeSet', { setId: id });
    if (r && r.ok) toast('Zestaw pytań: ' + r.setName + '.', 'ok');
  }

  function runUi(ui, b) {
    if (ui === 'changeSet') { chooseSet(); return; }
    if (ui === 'addPlayer') {
      askName('addPlayer', '', {}, {
        title: 'Uczeń bez telefonu',
        text: 'Imię ucznia, który nie ma telefonu. Może zagrać w fotelu (wybierz go „ręcznie”), nie bierze udziału w eliminacjach ani głosowaniu.',
        yes: 'Dodaj', testid: 'add-name-input',
      });
      return;
    }
    if (ui === 'useRequest') {
      const r = S.round;
      if (!r || !r.request) return;
      if (r.request === 'fifty') act('fifty');
      else if (r.request === 'audience') act('audienceStart');
      else {
        const v = $('phone-friend').value;
        act('phoneStart', v ? { friendId: v } : {});
      }
    } else if (ui === 'pickFff') {
      fffChoice = b.dataset.player;
      render();
    }
  }

  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act], [data-ui]');
    if (!b || b.closest('.modal')) return;
    e.preventDefault();
    runButton(b);
    if (e.detail > 0) b.blur(); // klik myszą – fokus nie zostaje na przycisku (Enter = następny krok)
  });

  $('pair-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const inp = $('pair-input');
    const code = inp.value.toUpperCase().replace(/[\s-]/g, '');
    if (!code) { toast('Wpisz kod z projektora albo tabletu.', 'err'); inp.focus(); return; }
    if (pending) return;
    const ack = await act('pair', { code });
    if (ack && ack.ok) {
      inp.value = '';
      toast('Połączono: ' + (ack.role === 'screen' ? 'projektor' : ack.role === 'seat' ? 'tablet' : 'urządzenie') + '.', 'ok');
    }
  });
  $('pair-input').addEventListener('input', (e) => {
    const t = e.target;
    const v = t.value.toUpperCase();
    if (v !== t.value) t.value = v;
  });

  $('dev-screen').addEventListener('click', () => { pairOpen = true; render(); $('pair-input').focus(); });
  $('dev-seat').addEventListener('click', () => { pairOpen = true; render(); $('pair-input').focus(); });
  $('pair-close').addEventListener('click', () => { pairOpen = false; render(); });
  $('dev-players').addEventListener('click', () => { if (S && S.phase !== 'LOBBY') { peopleOpen = !peopleOpen; render(); } });
  $('people-close').addEventListener('click', () => { peopleOpen = false; render(); });
  $('drawer').addEventListener('click', (e) => { if (e.target === $('drawer')) { peopleOpen = false; render(); } });
  $('keys-btn').addEventListener('click', showKeys);
  $('phone-friend').addEventListener('change', () => render());

  function showKeys() {
    const ul = el('ul', 'keys-list');
    const rows = [
      ['Spacja / Enter', 'następny krok (podświetlony przycisk)'],
      ['1–4 lub A–D', 'zaznacz odpowiedź'],
      ['P', 'pokaż pytanie / kolejną odpowiedź'],
      ['W', 'pokaż wszystkie odpowiedzi'],
      ['L', 'ostateczna odpowiedź (zablokuj)'],
      ['O', 'odkryj'],
      ['N', 'następne pytanie'],
      ['Z', 'cofnij'],
      ['U', 'uczestnicy'],
      ['Esc', 'zamknij okno'],
    ];
    for (const [k, d] of rows) {
      const li = el('li');
      li.appendChild(el('kbd', null, k));
      li.appendChild(el('span', null, d));
      ul.appendChild(li);
    }
    ul.appendChild(el('li', 'muted small', 'Skróty nie działają, gdy piszesz w polu tekstowym.'));
    modal({ title: 'Skróty klawiszowe', body: ul, hideYes: true, no: 'Zamknij' });
  }

  // ---------- Skróty klawiszowe ----------
  function visibleBtn(type, extra) {
    const list = document.querySelectorAll('[data-act="' + type + '"]');
    for (const b of list) {
      if (b.closest('.hidden')) continue;
      if (extra && !extra(b)) continue;
      return b;
    }
    return null;
  }
  function press(type, extra) {
    const b = visibleBtn(type, extra);
    if (b && !b.disabled) { b.classList.add('btn--pressed'); setTimeout(() => b.classList.remove('btn--pressed'), 150); runButton(b); }
  }

  document.addEventListener('keydown', (e) => {
    if (modalResolve) {
      if (e.key === 'Escape') { e.preventDefault(); modalResolve(false); }
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey || fatal) return;
    const t = e.target;
    if (t && t.closest && t.closest('input, textarea, select, [contenteditable="true"]')) return;
    const k = e.key;
    if (k === 'Escape') { if (peopleOpen) { peopleOpen = false; render(); } return; }
    if (k === ' ' || k === 'Enter') {
      if (k === 'Enter' && t && t.tagName === 'BUTTON') return; // Enter na przycisku z fokusem = ten przycisk
      e.preventDefault();
      const p = document.querySelector('.scene [data-act].btn--primary:not(:disabled), .scene [data-ui].btn--primary:not(:disabled)');
      if (p && !p.closest('.hidden')) runButton(p);
      else if (S && (S.phase === 'Q_ANSWERS' || S.phase === 'Q_SELECTED')) toast('Zaznacz odpowiedź (1–4 albo A–D).');
      return;
    }
    if (k.length !== 1) return;
    const u = k.toUpperCase();
    let letter = null;
    if ('1234'.includes(k)) letter = LETTERS[Number(k) - 1];
    else if ('ABCD'.includes(u)) letter = u;
    if (letter) { e.preventDefault(); press('select', (b) => b.dataset.letter === letter); return; }
    const map = { L: 'lock', O: 'reveal', N: 'next', Z: 'undo', W: 'showAllAnswers' };
    if (map[u]) { e.preventDefault(); press(map[u]); return; }
    if (u === 'P') { e.preventDefault(); if (S && S.phase === 'Q_READY') press('showQuestion'); else press('showAnswer'); return; }
    if (u === 'U') { e.preventDefault(); if (S && S.phase !== 'LOBBY') { peopleOpen = !peopleOpen; render(); } return; }
    if (k === '?') { e.preventDefault(); showKeys(); }
  });

  // ---------- Reguły: co wolno teraz kliknąć ----------
  function lifeBusy(r) { return !!r && ((r.audience && r.audience.status === 'voting') || (r.phone && r.phone.status === 'ringing')); }
  function canPick(st) {
    const q = st.round && st.round.question;
    return !!q && ((st.phase === 'Q_ANSWERS' && q.shownCount === 4) || st.phase === 'Q_SELECTED');
  }
  function eligible(st) { return (st.players || []).filter((p) => !p.played && p.connected && !p.noDevice).length; }
  function disconnectedList(st) {
    const hot = st && st.round && st.round.player ? st.round.player.id : null;
    return ((st && st.players) || []).filter((p) => !p.connected && !p.noDevice && p.id !== hot);
  }
  function lifeOk(st, kind) {
    const r = st.round;
    return canPick(st) && r.lifelines[kind] === 'available' && st.game.lifelines.includes(kind) && !lifeBusy(r);
  }

  function allowed(type, st, b) {
    if (!st || st.phase === 'ENDED') return false;
    if (st.revealing && type !== 'endGame') return false;
    const ph = st.phase;
    const r = st.round;
    const q = r && r.question;
    switch (type) {
      case 'pair': case 'unpair': case 'lockJoin': case 'kick': case 'rename': case 'endGame': case 'rules': return true;
      case 'removeDisconnected': return disconnectedList(st).length > 0;
      case 'drawTie': return ph === 'FFF_RESULTS' && !!st.fff && !!st.fff.tie;
      case 'startFff': return AFTER_ROUND.includes(ph) && eligible(st) > 0;
      case 'closeFff': return ph === 'FFF_QUESTION';
      case 'confirmWinner': {
        const f = st.fff;
        if (ph !== 'FFF_RESULTS' || !f) return false;
        if (fffChoice) return true;
        return !!f.winnerId && !f.tie;
      }
      case 'assignPlayer': return AFTER_ROUND.includes(ph) && (st.players || []).length > 0;
      case 'startRound': return ph === 'INTRO_PLAYER';
      case 'showQuestion': return ph === 'Q_READY';
      case 'showAnswer': case 'showAllAnswers': return !!q && (ph === 'Q_SHOWN' || (ph === 'Q_ANSWERS' && q.shownCount < 4));
      case 'select': {
        const l = b && b.dataset.letter;
        return canPick(st) && !q.removed.includes(l) && !(ph === 'Q_SELECTED' && q.selected === l);
      }
      case 'acceptProposal': return canPick(st) && !!q.proposal && q.proposal !== q.selected && !q.removed.includes(q.proposal);
      case 'lock': return ph === 'Q_SELECTED' && !lifeBusy(r);
      case 'reveal': return ph === 'Q_LOCKED';
      case 'next': return ph === 'Q_REVEAL';
      case 'walkAway': case 'replaceQuestion': return BEFORE_LOCK.includes(ph);
      case 'undo': return ph === 'Q_SELECTED' || ph === 'Q_LOCKED';
      case 'fifty': return lifeOk(st, 'fifty');
      case 'audienceStart': return lifeOk(st, 'audience');
      case 'phoneStart': return lifeOk(st, 'phone') && (!!(b && b.dataset.live) || !!$('phone-friend').value);
      case 'audienceClose': return !!r && Q_PHASES.includes(ph) && !!r.audience && r.audience.status === 'voting';
      case 'phoneEnd': return !!r && Q_PHASES.includes(ph) && !!r.phone && r.phone.status !== 'done';
      case 'denyRequest': return !!r && !!r.request;
      case 'toLobby': return ['GAME_OVER', 'WIN', 'FFF_RESULTS'].includes(ph);
      default: return false;
    }
  }

  function allowedUi(ui, st) {
    if (!st || st.revealing) return false;
    if (ui === 'useRequest') {
      const r = st.round;
      if (!r || !r.request) return false;
      const kind = r.request;
      return lifeOk(st, kind);
    }
    if (ui === 'pickFff') return st.phase === 'FFF_RESULTS';
    if (ui === 'addPlayer') return st.phase !== 'ENDED';
    if (ui === 'changeSet') return ['LOBBY', 'GAME_OVER', 'WIN'].includes(st.phase);
    return true;
  }

  // Następny sensowny krok → .btn--primary
  function nextStep(st) {
    const r = st.round;
    const q = r && r.question;
    switch (st.phase) {
      case 'LOBBY': return eligible(st) > 0 ? ['startFff'] : ['assignPlayer'];
      case 'FFF_QUESTION': return ['closeFff'];
      case 'FFF_RESULTS':
        if (allowed('confirmWinner', st)) return ['confirmWinner'];
        return st.fff && st.fff.tie ? ['drawTie'] : ['startFff']; // remis: losowanie (albo wybór z listy)
      case 'INTRO_PLAYER': return ['startRound'];
      case 'Q_READY': return ['showQuestion'];
      case 'Q_SHOWN': return ['showAnswer'];
      case 'Q_ANSWERS':
        if (q.shownCount < 4) return ['showAnswer'];
        if (r.request && allowedUi('useRequest', st)) return ['ui:useRequest'];
        if (q.proposal && allowed('acceptProposal', st)) return ['acceptProposal'];
        return null;
      case 'Q_SELECTED':
        if (lifeBusy(r)) return r.audience && r.audience.status === 'voting' ? ['audienceClose'] : ['phoneEnd'];
        if (r.request && allowedUi('useRequest', st)) return ['ui:useRequest'];
        if (q.proposal && q.proposal !== q.selected && allowed('acceptProposal', st)) return ['acceptProposal'];
        return ['lock'];
      case 'Q_LOCKED': return st.revealing ? null : ['reveal'];
      case 'Q_REVEAL': return ['next'];
      case 'GAME_OVER': case 'WIN': return eligible(st) > 0 ? ['startFff'] : ['assignPlayer'];
      default: return null;
    }
  }

  function updateButtons(st) {
    const step = nextStep(st);
    const isBusy = busy();
    let primaryDone = false;
    for (const b of document.querySelectorAll('[data-act], [data-ui]')) {
      if (b.closest('.modal')) continue;
      const ui = b.dataset.ui;
      const ok = ui ? allowedUi(ui, st) : allowed(b.dataset.act, st, b);
      b.disabled = isBusy || !ok;
      const key = ui ? 'ui:' + ui : b.dataset.act;
      const isStep = !primaryDone && step && step[0] === key && !b.closest('.hidden') && !b.dataset.live && ok;
      b.classList.toggle('btn--primary', !!isStep);
      if (isStep) primaryDone = true;
    }
    document.body.classList.toggle('is-busy', isBusy);
  }

  // data-testid tylko na widocznych przyciskach (bez duplikatów w ukrytych widokach)
  function syncTestIds() {
    for (const b of document.querySelectorAll('[data-act], [data-ui]')) {
      if (b.closest('.modal')) continue;
      let id = 'act-' + (b.dataset.ui || b.dataset.act);
      if (b.dataset.letter) id += '-' + b.dataset.letter;
      if (b.dataset.role) id += '-' + b.dataset.role;
      if (b.dataset.player) id += '-' + b.dataset.player;
      if (b.dataset.live) id += '-live';
      if (b.dataset.ui === 'pickFff') id = 'fff-pick-' + b.dataset.player;
      if (b.closest('.hidden')) b.removeAttribute('data-testid');
      else b.setAttribute('data-testid', id);
    }
  }

  // ---------- Rysowanie ----------
  function viewFor(ph) {
    if (ph === 'LOBBY') return 'v-lobby';
    if (ph === 'FFF_QUESTION' || ph === 'FFF_RESULTS') return 'v-fff';
    if (ph === 'INTRO_PLAYER') return 'v-intro';
    if (Q_PHASES.includes(ph)) return 'v-q';
    if (ph === 'GAME_OVER' || ph === 'WIN') return 'v-over';
    if (ph === 'ENDED') return 'v-ended';
    return 'v-msg';
  }

  function render() {
    if (fatal) return;
    const st = S;
    if (!st) return;
    if (st.phase !== lastPhase) {
      if (st.phase === 'FFF_RESULTS' || st.phase === 'FFF_QUESTION') fffChoice = null;
      lastPhase = st.phase;
    }
    $('scene').dataset.phase = st.phase;
    document.body.dataset.phase = st.phase;
    const view = viewFor(st.phase);
    for (const v of document.querySelectorAll('.view')) show(v, v.id === view);
    renderHeader(st);
    placePanels(st, view);
    renderPeople(st);
    if (view === 'v-lobby') renderLobby(st);
    else if (view === 'v-fff') renderFff(st);
    else if (view === 'v-intro') renderIntro(st);
    else if (view === 'v-q') renderQuestion(st);
    else if (view === 'v-over') renderOver(st);
    else if (view === 'v-ended') renderHist($('ended-hist'), st.history);
    renderRulesBtns(st);
    for (const n of document.querySelectorAll('[data-set-name]')) n.textContent = st.game.setName || '—';
    const hint = hintFor(st);
    for (const id of ['lobby-hint', 'fff-hint', 'intro-hint', 'q-hint', 'over-hint']) $(id).textContent = hint;
    updateButtons(st);
    syncTestIds();
    tick();
    requestAnimationFrame(fitAll);
  }

  function renderRulesBtns(st) {
    for (const b of document.querySelectorAll('.btn-rules')) {
      if (b.closest('#q-rules')) continue;
      b.textContent = st.showRules ? 'Schowaj zasady z projektora' : 'Zasady na projektorze';
      b.classList.toggle('is-on', !!st.showRules);
      b.setAttribute('aria-pressed', st.showRules ? 'true' : 'false');
    }
  }

  // Jedna linijka podpowiedzi „co powiedzieć” zależna od fazy.
  function hintFor(st) {
    const r = st.round;
    const q = r && r.question;
    const ladder = st.game.ladder;
    const step = r ? ladder[r.level - 1] : null;
    const t = r && r.tips;
    switch (st.phase) {
      case 'LOBBY':
        if (!(st.players || []).length) return 'Pokaż QR lub PIN i poczekaj, aż uczniowie dołączą.';
        return st.history.length ? 'Pogratuluj poprzedniemu graczowi i zaproś salę do kolejnych eliminacji.' : 'Gdy wszyscy dołączą, zablokuj dołączanie i wyjaśnij zasady (możesz je pokazać na projektorze).';
      case 'FFF_QUESTION': return 'Przeczytaj pytanie eliminacyjne i odliczaj na głos ostatnie sekundy.';
      case 'FFF_RESULTS':
        if (st.fff && st.fff.tie) return 'Remis! Kliknij „Losuj spośród remisujących” – projektor pokaże losowanie.';
        return 'Poczekaj, aż projektor pokaże wyniki, i ogłoś zwycięzcę.';
      case 'INTRO_PLAYER': return 'Przedstaw gracza i zapytaj, skąd jest i czym się interesuje. Przypomnij koła ratunkowe.';
      case 'Q_READY':
        return (step && step.safe ? 'To pytanie gwarantowane – po nim ' + money(step.amount) + ' zostaje na pewno. ' : '') + 'Przeczytaj pytanie na głos, zanim je pokażesz.';
      case 'Q_SHOWN': return 'Przeczytaj pytanie, potem pokazuj odpowiedzi po kolei.';
      case 'Q_ANSWERS':
        if (q.shownCount < 4) return 'Czytaj odpowiedzi jedna po drugiej – każdą pokaż, gdy ją wymawiasz.';
        if (r.audience && r.audience.status === 'voting') return 'Publiczność głosuje – skomentuj, ilu już zagłosowało.';
        if (r.phone && r.phone.status === 'ringing') return 'Gracz rozmawia z przyjacielem – pilnuj czasu.';
        if (q.proposal) return 'Gracz wskazał ' + q.proposal + ' na tablecie – dopytaj i zaakceptuj albo zaznacz sam.';
        return 'Czekamy na odpowiedź gracza – zaznacz A–D (klawisze 1–4).' + (t && t.count ? ' Sala typuje: ' + t.count + ' z ' + t.eligible + '.' : '');
      case 'Q_SELECTED':
        if (lifeBusy(r)) return 'Koło ratunkowe trwa – poczekaj na wynik.';
        return 'Zapytaj: „Czy to Twoja ostateczna odpowiedź?” Po błędzie zostaje ' + money(r.winnings.ifWrong) + '.';
      case 'Q_LOCKED': {
        if (st.revealing) return 'Cisza na sali… zaraz wynik.';
        const top = tipTop(t);
        return 'Ostateczna odpowiedź! Zbuduj napięcie' + (top ? ' – sala stawiała na ' + top.l + ' (' + top.v + '%)' : '') + ', potem ODKRYJ.';
      }
      case 'Q_REVEAL': {
        const ok = r.result && r.result.ok;
        const note = r.result && r.result.note ? 'Przeczytaj ciekawostkę. ' : '';
        if (!ok) return note + 'Pociesz gracza – zabiera ' + money(r.winnings.ifWrong) + '. Poproś o brawa.';
        return note + (r.level >= ladder.length ? 'Milion! Poproś salę o owacje.' : 'Pogratuluj! Teraz gra o ' + money(ladder[r.level].amount) + '.');
      }
      case 'GAME_OVER': case 'WIN': return 'Podziękuj graczowi i poproś o brawa. Potem nowe eliminacje albo wybór gracza.';
      default: return '';
    }
  }
  function tipTop(t) {
    if (!t || !t.percent) return null;
    let best = null;
    for (const l of LETTERS) if (!best || (t.percent[l] || 0) > best.v) best = { l, v: t.percent[l] || 0 };
    return best && best.v > 0 ? best : null;
  }

  function renderHeader(st) {
    $('h-pin').textContent = st.game ? st.game.pin : '––––––';
    $('h-player').textContent = st.round && st.round.player ? st.round.player.name : '—';
    const d = st.devices || {};
    $('dev-screen').querySelector('.dot').classList.toggle('is-on', !!d.screen);
    $('dev-seat').querySelector('.dot').classList.toggle('is-on', !!d.seat);
    const players = st.players || [];
    const on = players.filter((p) => p.connected || p.noDevice).length;
    $('h-count').textContent = on + '/' + players.length;
    $('dev-players').querySelector('.dot').classList.toggle('is-on', on > 0);
    $('dev-players').title = 'Uczestnicy: ' + on + ' połączonych z ' + players.length;
  }

  function placePanels(st, view) {
    const pair = $('pair');
    const people = $('people');
    const d = st.devices || {};
    const missing = !d.screen || !d.seat;
    if (st.phase === 'ENDED') { show(pair, false); show(people, false); show($('drawer'), false); return; }
    if (view === 'v-lobby') {
      if (pair.parentNode !== $('pair-slot-lobby')) $('pair-slot-lobby').appendChild(pair);
      pair.classList.toggle('pair--big', missing);
      show(pair, true);
      show($('pair-close'), false);
      if (people.parentNode !== $('people-slot')) $('people-slot').appendChild(people);
      show(people, true);
      show($('people-close'), false);
      show($('drawer'), false);
      peopleOpen = false;
    } else {
      if (pair.parentNode !== $('pair-slot-top')) $('pair-slot-top').appendChild(pair);
      pair.classList.remove('pair--big');
      show(pair, missing || pairOpen);
      show($('pair-close'), !missing);
      if (people.parentNode !== $('drawer-in')) $('drawer-in').appendChild(people);
      show(people, true);
      show($('people-close'), true);
      show($('drawer'), peopleOpen);
    }
    if (!missing && !pairOpen) pair.classList.remove('pair--warn');
    pair.classList.toggle('pair--warn', missing && view !== 'v-lobby');
    for (const role of ['screen', 'seat']) {
      const row = $('pd-' + role);
      row.querySelector('.dot').classList.toggle('is-on', !!d[role]);
      row.querySelector('.pd-st').textContent = d[role] ? 'połączony' : 'niepołączony';
    }
  }

  function renderPeople(st) {
    const list = $('people-list');
    clear(list);
    const players = st.players || [];
    const hot = hotSeatId();
    $('people-count').textContent = '(' + players.filter((p) => p.connected || p.noDevice).length + '/' + players.length + ')';
    show($('people-empty'), players.length === 0);
    for (const p of players) {
      const li = el('li', 'person' + (p.connected || p.noDevice ? '' : ' person--off'));
      li.appendChild(el('span', 'dot' + (p.connected ? ' is-on' : '') + (p.noDevice ? ' dot--nodev' : '')));
      li.appendChild(el('span', 'p-name', p.name));
      // najwyżej jeden znacznik, żeby wiersz się mieścił
      if (p.id === hot && st.round && ['INTRO_PLAYER', ...Q_PHASES].includes(st.phase)) li.appendChild(el('span', 'tag tag--gold', 'w fotelu'));
      else if (p.noDevice) li.appendChild(el('span', 'tag tag--nodev', p.played ? 'grał · bez tel.' : 'bez tel.'));
      else if (p.played) li.appendChild(el('span', 'tag' + (p.connected ? '' : ' tag--off'), p.connected ? 'już grał' : 'grał · rozł.'));
      else if (!p.connected) li.appendChild(el('span', 'tag tag--off', 'rozłączony'));
      const rn = el('button', 'btn btn--ghost btn--sm', 'Imię');
      rn.type = 'button';
      rn.dataset.act = 'rename';
      rn.dataset.player = p.id;
      rn.title = 'Zmień imię';
      const kb = el('button', 'btn btn--ghost btn--sm btn--kick', 'Usuń');
      kb.type = 'button';
      kb.dataset.act = 'kick';
      kb.dataset.player = p.id;
      kb.title = 'Usuń z gry';
      li.appendChild(rn);
      li.appendChild(kb);
      list.appendChild(li);
    }
    const lb = $('lock-btn');
    const locked = !!(st.game && st.game.joinLocked);
    lb.textContent = locked ? 'Odblokuj dołączanie' : 'Zablokuj dołączanie';
    lb.classList.toggle('btn--danger', locked);
    const n = disconnectedList(st).length;
    $('rmdis-btn').textContent = n ? 'Usuń rozłączonych (' + n + ')' : 'Usuń rozłączonych';
  }

  function renderLeaderboard(card, ol, st) {
    const lb = st.leaderboard || [];
    show(card, lb.length > 0);
    clear(ol);
    lb.forEach((x) => {
      const li = el('li');
      li.appendChild(el('span', 'lb-name', x.name));
      li.appendChild(el('span', 'lb-meta', x.hits + ' traf.' + (x.bestStreak > 1 ? ' · seria ' + x.bestStreak : '')));
      li.appendChild(el('b', 'lb-pts', x.points + ' pkt'));
      ol.appendChild(li);
    });
  }

  function renderLobby(st) {
    const g = st.game;
    const qr = $('join-qr');
    if (g.qr) { if (qr.getAttribute('src') !== g.qr) qr.src = g.qr; show(qr, true); } else show(qr, false);
    $('join-pin').textContent = g.pin;
    $('join-url').textContent = (g.joinUrl || '').replace(/^https?:\/\//, '');
    $('join-locked-info').textContent = g.joinLocked ? 'Dołączanie zablokowane – nowi uczestnicy nie wejdą (powracający tak).' : 'Pokaż QR lub PIN, gdyby projektor nie działał.';
    const n = eligible(st);
    $('lobby-eligible').textContent = n > 0
      ? 'Do eliminacji: ' + n + ' ' + plural(n, 'osoba', 'osoby', 'osób') + ' (połączeni, jeszcze nie grali).'
      : (st.players || []).length ? 'Nikt nie może wziąć udziału w eliminacjach – wybierz gracza ręcznie.' : 'Czekamy na uczestników.';
    renderLeaderboard($('lobby-lb'), $('lobby-lb-list'), st);
    show($('lobby-hist'), st.history.length > 0);
    renderHist($('lobby-hist-list'), st.history);
  }

  function plural(n, one, few, many) {
    if (n === 1) return one;
    const d = n % 10, dd = n % 100;
    return d >= 2 && d <= 4 && !(dd >= 12 && dd <= 14) ? few : many;
  }

  function renderHist(ol, hist) {
    clear(ol);
    if (!hist || !hist.length) { ol.appendChild(el('li', 'muted', 'Nikt jeszcze nie zagrał.')); return; }
    hist.forEach((h) => {
      const li = el('li');
      li.appendChild(el('span', 'hist-name', h.name));
      li.appendChild(el('span', 'hist-reason', REASON_SHORT[h.reason] || h.reason));
      li.appendChild(el('b', 'money', money(h.amount)));
      ol.appendChild(li);
    });
  }

  function fmtTime(ms) { return (ms / 1000).toFixed(2).replace('.', ',') + ' s'; }

  function renderFff(st) {
    const f = st.fff;
    if (!f) return;
    $('fff-type').textContent = f.type === 'order' ? 'Eliminacje · ułóż w kolejności' : 'Eliminacje · jedna poprawna odpowiedź';
    $('fff-text').textContent = f.text;
    const ol = $('fff-answers');
    clear(ol);
    for (const l of LETTERS) {
      const li = el('li');
      li.appendChild(el('b', 'gold', l + ':'));
      li.appendChild(document.createTextNode(' ' + (f.answers[l] || '')));
      ol.appendChild(li);
    }
    const q = st.phase === 'FFF_QUESTION';
    const timer = $('fff-timer');
    if (q && f.deadline) { timer.dataset.deadline = f.deadline; } else { delete timer.dataset.deadline; timer.textContent = 'Zamknięte'; }
    $('fff-progress').textContent = 'Odpowiedziało ' + f.answeredCount + ' z ' + f.eligibleCount;
    show($('fff-q-actions'), q);
    show($('fff-res'), !q);
    const cor = $('fff-correct');
    show(cor, !q && f.correct != null);
    if (!q && f.correct != null) {
      clear(cor);
      cor.appendChild(el('span', 'label', 'Poprawna: '));
      const letters = Array.isArray(f.correct) ? f.correct : [f.correct];
      cor.appendChild(el('span', 'fff-correct-l', letters.join(' → ')));
      cor.appendChild(el('span', 'muted', ' (' + letters.map((l) => f.answers[l]).join(', ') + ')'));
    }
    if (q) return;
    // Wyniki
    const res = f.results || [];
    const list = $('fff-results');
    clear(list);
    const chosen = fffChoice || (f.tie ? null : f.winnerId);
    const top = res.filter((x) => x.ok);
    const tieIds = f.tie ? (f.tieCandidates || []) : [];
    show($('fff-tie'), !!f.tie);
    if (!res.length) list.appendChild(el('li', 'muted', 'Nikt nie odpowiedział.'));
    res.forEach((x, i) => {
      const li = el('li');
      const b = el('button', 'fff-row' + (x.ok ? ' is-ok' : ' is-bad') + (x.playerId === chosen ? ' is-chosen' : '') + (tieIds.includes(x.playerId) ? ' is-tie' : ''));
      b.type = 'button';
      b.dataset.ui = 'pickFff';
      b.dataset.player = x.playerId;
      b.appendChild(el('span', 'fr-n', String(i + 1) + '.'));
      b.appendChild(el('span', 'fr-name', x.name));
      b.appendChild(el('span', 'fr-time', fmtTime(x.timeMs)));
      b.appendChild(el('span', 'fr-ok', x.ok ? '✓' : '✗'));
      if (x.connected === false) b.appendChild(el('span', 'tag tag--off', 'rozłączony'));
      if (tieIds.includes(x.playerId)) b.appendChild(el('span', 'tag tag--gold', 'remis'));
      if (x.playerId === f.winnerId && !f.tie) b.appendChild(el('span', 'tag tag--gold', 'zwycięzca'));
      if (x.playerId === chosen) b.appendChild(el('span', 'tag tag--sel', 'wybrany'));
      li.appendChild(b);
      list.appendChild(li);
    });
    const cname = chosen ? ((res.find((x) => x.playerId === chosen) || playerById(chosen) || {}).name || '') : '';
    $('confirm-winner').textContent = chosen ? 'Zatwierdź: ' + cname : 'Zatwierdź zwycięzcę';
    $('fff-res-hint').textContent = !top.length
      ? 'Nikt nie odpowiedział poprawnie – zadaj kolejne pytanie eliminacyjne albo wybierz gracza.'
      : f.tie ? 'Czasy różnią się o mniej niż 0,1 s – wylosuj zwycięzcę spośród remisujących albo kliknij wiersz.' : 'Kliknij wiersz, żeby wybrać innego gracza.';
    show(visibleBtnIn('fff-res', 'drawTie'), !!f.tie);
  }

  function visibleBtnIn(id, type) { return $(id).querySelector('[data-act="' + type + '"]'); }

  function renderIntro(st) {
    const r = st.round;
    $('intro-name').textContent = r.player.name;
    $('intro-sub').textContent = 'Pierwsze pytanie za ' + money(st.game.ladder[0].amount) + '. Gra toczy się o ' + money(st.game.ladder[st.game.ladder.length - 1].amount) + '.';
  }

  function renderLadder(box, st) {
    clear(box);
    const r = st.round;
    const lvl = r ? r.level : 0;
    const won = st.phase === 'WIN' || (st.phase === 'Q_REVEAL' && r.result && r.result.ok);
    st.game.ladder.forEach((step, i) => {
      const n = i + 1;
      let cls = 'ladder-step';
      if (step.safe) cls += ' is-safe';
      if (n < lvl) cls += ' is-passed';
      if (n === lvl) cls += won ? ' is-won' : ' is-current';
      const d = el('div', cls);
      d.appendChild(el('span', 'n', String(n)));
      d.appendChild(el('span', 'star', step.safe ? '★' : ''));
      d.appendChild(el('span', 'amt', money(step.amount)));
      box.appendChild(d);
    });
  }

  function renderQuestion(st) {
    const r = st.round;
    const q = r.question;
    const ladder = st.game.ladder;
    const step = ladder[r.level - 1] || { amount: 0 };
    $('q-level').textContent = 'Pytanie ' + r.level + ' / ' + ladder.length + ' · za ' + money(step.amount) + (step.safe ? ' ★ gwarantowane' : '');
    let onscr = '';
    const ph = st.phase;
    if (!q) onscr = 'Brak pytania';
    else if (ph === 'Q_READY') onscr = 'Na ekranach: jeszcze nic – przeczytaj w spokoju';
    else if (ph === 'Q_SHOWN') onscr = 'Na ekranach: samo pytanie';
    else if (q.shownCount < 4) onscr = 'Na ekranach: pytanie i ' + q.shownCount + ' z 4 odpowiedzi';
    else onscr = 'Na ekranach: pytanie i wszystkie odpowiedzi';
    $('q-onscreen').textContent = onscr;
    $('q-onscreen').classList.toggle('is-hidden', ph === 'Q_READY');

    const qt = $('q-text');
    clear(qt);
    if (q) {
      qt.appendChild(el('span', null, q.text));
      if (q.image) { const img = el('img', 'q-img'); img.src = q.image; img.alt = 'Obrazek do pytania'; qt.appendChild(img); }
    }

    const res = r.result;
    const revealed = ph === 'Q_REVEAL' && res;
    for (const l of LETTERS) {
      const box = $('qa-' + l);
      let cls = 'lz lz--sm lz--mark q-ans';
      let tag = '';
      const idx = LETTERS.indexOf(l);
      if (q) {
        const removed = q.removed.includes(l);
        if (removed) { cls += ' lz--dim'; tag = 'usunięta 50:50'; }
        else if (revealed && res.correct === l) { cls += ' lz--correct'; tag = 'poprawna'; }
        else if (revealed && q.selected === l) { cls += ' lz--wrong'; tag = 'zaznaczona'; }
        else if (q.locked && q.selected === l) { cls += ' lz--locked'; tag = 'ostateczna'; }
        else if (q.selected === l) { cls += ' lz--selected'; tag = 'zaznaczona'; }
        else if (q.proposal === l) { cls += ' lz--proposal'; }
        if (q.proposal === l && !revealed && !removed) tag = tag ? tag + ' · propozycja gracza' : 'propozycja gracza';
        if (!removed && idx >= q.shownCount && !revealed) { cls += ' q-ans--unshown'; tag = tag || 'jeszcze nie pokazana'; }
      }
      box.className = cls;
      box.querySelector('.lz-text').textContent = q ? q.answers[l] || '' : '';
      box.querySelector('.q-tag').textContent = tag;
    }

    // Kłódka / wynik
    const sec = $('q-secret');
    const stxt = $('q-secret-text');
    sec.className = 'q-secret';
    if (st.revealing) { sec.classList.add('is-revealing'); stxt.textContent = 'Odkrywanie – serwer sprawdza odpowiedź'; }
    else if (revealed) {
      const ok = res.ok === true;
      sec.classList.add(ok ? 'is-ok' : 'is-bad');
      const ctext = q && res.correct ? res.correct + ': ' + (q.answers[res.correct] || '') : '';
      stxt.textContent = (ok ? '✓ DOBRZE – ' : '✗ ŹLE – poprawna ') + ctext + (ok ? '' : ' · gracz zabiera ' + money(r.winnings.ifWrong));
    } else stxt.textContent = 'Poprawna odpowiedź ukryta – serwer sprawdzi po ODKRYJ';
    const note = $('q-note');
    show(note, !!(revealed && res.note));
    if (revealed && res.note) { clear(note); note.appendChild(el('b', 'gold', 'Ciekawostka: ')); note.appendChild(document.createTextNode(res.note)); }

    // Etykiety kroków
    $('btn-show-next').textContent = q && q.shownCount < 4 ? 'Odpowiedź ' + LETTERS[q.shownCount] : 'Odpowiedź';
    const acc = $('btn-accept');
    acc.textContent = q && q.proposal ? 'Akceptuj propozycję: ' + q.proposal : 'Propozycja gracza: brak';
    acc.classList.toggle('has-proposal', !!(q && q.proposal));
    const nb = $('btn-next');
    const nbText = revealed ? (res.ok ? (r.level >= ladder.length ? 'Wygrana! ▶' : 'Następne pytanie ▶') : 'Koniec gry ▶') : 'Następne ▶';
    nb.replaceChildren(el('span', 'step-n', '5'), document.createTextNode(nbText));

    // Pasek kroków: który krok teraz (0–4), wcześniejsze odhaczone
    let cur = 0;
    if (ph === 'Q_ANSWERS' && q && q.shownCount >= 4) cur = 1;
    else if (ph === 'Q_SELECTED') cur = 2;
    else if (ph === 'Q_LOCKED') cur = 3;
    else if (ph === 'Q_REVEAL') cur = 4;
    [...$('track').children].forEach((li, i) => {
      li.classList.toggle('is-done', i < cur);
      li.classList.toggle('is-cur', i === cur);
    });
    for (const b of document.querySelectorAll('.btn-letter')) {
      const l = b.dataset.letter;
      b.classList.toggle('is-sel', !!(q && q.selected === l));
      b.classList.toggle('is-prop', !!(q && q.proposal === l));
    }

    // ostrzeżenia: powtórzone pytanie, zasady wciąż na projektorze
    show($('q-repeat'), !!r.questionRepeated && BEFORE_LOCK.includes(ph));
    show($('q-rules'), !!st.showRules);
    // najdłuższy stan pytania: czekamy, aż prowadzący zaznaczy odpowiedź gracza
    const waitSel = !!q && ph === 'Q_ANSWERS' && q.shownCount === 4 && !q.proposal && !lifeBusy(r) && !st.revealing;
    $('grp-select').classList.toggle('is-next', waitSel);
    $('sel-lbl').textContent = waitSel ? '2. Zaznacz A–D (1–4)' : '2. Zaznacz';

    renderTips(st);
    renderLifelines(st);
    renderLadder($('h-ladder'), st);
    $('w-current').textContent = money(r.winnings.current);
    $('w-wrong').textContent = money(r.winnings.ifWrong);
    $('w-for').textContent = money(r.winnings.playingFor);
    const room = roomText(st);
    $('room-screen').textContent = room.screen;
    $('room-seat').textContent = room.seat;
  }

  function renderTips(st) {
    const t = st.round.tips;
    const card = $('tips-card');
    show(card, !!t);
    if (!t) return;
    const bars = $('tips-bars');
    if (t.percent) {
      $('tips-label').textContent = 'Głos sali';
      $('tips-count').textContent = t.count + ' ' + plural(t.count, 'typ', 'typy', 'typów');
      show(bars, true);
      drawBars(bars, t.percent, (st.round.question && st.round.question.removed) || []);
    } else {
      $('tips-label').textContent = t.open ? 'Sala typuje' : t.count ? 'Typowanie zamknięte' : 'Typowanie sali';
      $('tips-count').textContent = t.open || t.count ? t.count + ' z ' + t.eligible : 'po pokazaniu odpowiedzi';
      show(bars, false);
    }
  }

  function friendOptions(st) {
    const hot = hotSeatId();
    return (st.players || []).filter((p) => p.connected && p.id !== hot).sort((a, b) => a.name.localeCompare(b.name, 'pl'));
  }

  function renderLifelines(st) {
    const r = st.round;
    const q = r.question;
    const enabled = st.game.lifelines;
    for (const k of ['fifty', 'audience', 'phone']) {
      const stt = enabled.includes(k) ? r.lifelines[k] : 'disabled';
      const pill = $('ls-' + k);
      pill.textContent = LIFE_ST[stt] || stt;
      pill.className = 'life-st is-' + stt;
      $('life-' + k).classList.toggle('is-requested', r.request === k);
      $('life-' + k).classList.toggle('is-off', stt === 'used' || stt === 'disabled');
    }
    // prośba z tabletu
    const req = $('req');
    show(req, !!r.request);
    if (r.request) {
      $('req-text').textContent = 'Gracz prosi o: ' + LIFE_NAMES[r.request];
      const use = $('req-use');
      if (r.request === 'phone') {
        const sel = $('phone-friend');
        const nm = sel.value ? sel.options[sel.selectedIndex].textContent : '';
        use.textContent = nm ? 'Użyj (' + nm + ')' : 'Użyj (na żywo)';
      } else use.textContent = 'Użyj';
      use.title = canPick(st) ? '' : 'Najpierw pokaż wszystkie odpowiedzi';
    }
    // 50:50
    $('fifty-info').textContent = q && q.removed.length ? 'Usunięte: ' + q.removed.join(', ') : r.lifelines.fifty === 'available' ? 'Serwer usunie dwie błędne.' : 'Koło wykorzystane.';
    // Publiczność
    const a = r.audience;
    const at = $('aud-timer');
    if (a && a.status === 'voting') at.dataset.deadline = a.deadline; else { delete at.dataset.deadline; at.textContent = a ? 'Zamknięte' : st.game.settings.audienceSeconds + ' s'; }
    $('aud-votes').textContent = a ? 'Głosy: ' + a.voted + ' / ' + a.eligible : r.lifelines.audience === 'available' ? 'Głosują wszyscy poza graczem' : 'Koło wykorzystane.';
    if (!a && r.lifelines.audience !== 'available') at.textContent = '';
    const bars = $('aud-bars');
    show(bars, !!(a && a.percent));
    if (a && a.percent) drawBars(bars, a.percent, q ? q.removed : []);
    $('aud-start').textContent = 'Start (' + st.game.settings.audienceSeconds + ' s)';
    // Telefon
    const sel = $('phone-friend');
    const opts = friendOptions(st);
    const key = opts.map((p) => p.id + ':' + p.name).join('|');
    if (sel.dataset.key !== key) {
      const prev = sel.value;
      clear(sel);
      const o0 = el('option', null, opts.length ? '— wybierz ucznia —' : '— brak połączonych —');
      o0.value = '';
      sel.appendChild(o0);
      for (const p of opts) { const o = el('option', null, p.name); o.value = p.id; sel.appendChild(o); }
      sel.value = opts.some((p) => p.id === prev) ? prev : '';
      sel.dataset.key = key;
    }
    const ph = r.phone;
    const phAvail = r.lifelines.phone === 'available' && enabled.includes('phone');
    show(sel, phAvail);
    // widoczne tylko przyciski pasujące do stanu koła
    const audAvail = r.lifelines.audience === 'available' && enabled.includes('audience');
    show($('aud-start'), audAvail);
    show(visibleOrAny('audienceClose'), !!(a && a.status === 'voting'));
    show(visibleOrAny('fifty'), r.lifelines.fifty === 'available' && enabled.includes('fifty'));
    show($('phone-call'), phAvail);
    show($('phone-live'), phAvail);
    show(visibleOrAny('phoneEnd'), !!(ph && ph.status !== 'done'));
    const info = $('phone-info');
    clear(info);
    if (ph) {
      const who = ph.friend ? ph.friend.name : 'rozmowa na żywo';
      if (ph.status === 'ringing') {
        info.appendChild(el('span', null, ph.friend ? 'Dzwoni do: ' : 'Rozmowa na żywo '));
        if (ph.friend) info.appendChild(el('b', null, ph.friend.name + ' '));
        const t = el('span', 'timer');
        t.dataset.deadline = ph.deadline;
        info.appendChild(t);
      } else if (ph.answer && ph.answer.letter) {
        info.appendChild(el('span', null, who + ': '));
        info.appendChild(el('b', 'gold', ph.answer.letter));
        info.appendChild(el('span', 'muted', ' · pewność ' + (ph.answer.confidence != null ? ph.answer.confidence : '?') + '%'));
      } else {
        info.appendChild(el('span', 'muted', 'Koniec rozmowy (' + who + ')' + (ph.friend ? ' – bez odpowiedzi' : '')));
      }
    } else if (!phAvail) {
      info.appendChild(el('span', 'muted', 'Koło wykorzystane.'));
    } else {
      info.appendChild(el('span', 'muted small', st.game.settings.phoneSeconds + ' s; „Na żywo” = sam licznik'));
    }
  }

  function visibleOrAny(type) { return document.querySelector('.lifes [data-act="' + type + '"]'); }

  function drawBars(box, pct, removed) {
    clear(box);
    for (const l of LETTERS) {
      const c = el('div', 'bar' + (removed.includes(l) ? ' is-gone' : ''));
      const v = Math.max(0, Math.min(100, pct[l] || 0));
      const track = el('div', 'bar-track');
      const fill = el('div', 'bar-fill');
      fill.style.height = v + '%';
      track.appendChild(fill);
      c.appendChild(el('span', 'bar-pct', v + '%'));
      c.appendChild(track);
      c.appendChild(el('span', 'bar-l', l));
      box.appendChild(c);
    }
  }

  function roomText(st) {
    const r = st.round;
    const q = r && r.question;
    const name = r && r.player ? r.player.name : '';
    const d = st.devices || {};
    let scr = '';
    let seat = '';
    switch (st.phase) {
      case 'Q_READY': {
        const amt = money(st.game.ladder[r.level - 1].amount);
        scr = 'Drabinka – pytanie za ' + amt + ' jeszcze ukryte';
        seat = '„Za chwilę pytanie za ' + amt + '”';
        break;
      }
      case 'Q_SHOWN': scr = seat = 'Samo pytanie, odpowiedzi jeszcze ukryte'; break;
      case 'Q_ANSWERS':
        if (q.shownCount < 4) scr = seat = 'Pytanie i ' + q.shownCount + ' z 4 odpowiedzi';
        else {
          scr = 'Pytanie i wszystkie odpowiedzi';
          seat = q.proposal ? 'Gracz proponuje ' + q.proposal + ' (pomarańczowa ramka)' : 'Gracz może wskazać odpowiedź';
        }
        break;
      case 'Q_SELECTED': scr = 'Zaznaczona odpowiedź ' + q.selected + ' (pomarańcz)'; seat = scr; break;
      case 'Q_LOCKED':
        scr = st.revealing ? 'Suspens – zaraz wynik' : 'Ostateczna odpowiedź ' + q.selected + ' (pulsuje)';
        seat = scr;
        break;
      case 'Q_REVEAL':
        scr = r.result.ok ? 'Dobrze! ' + r.result.correct + ' na zielono' : 'Źle: ' + q.selected + ' czerwona, ' + r.result.correct + ' zielona';
        seat = r.result.ok ? '„Dobrze! Masz ' + money(r.winnings.current) + '”' : scr;
        break;
      default: break;
    }
    if (r && r.audience && r.audience.status === 'voting') scr = 'Głosowanie publiczności' + (st.game.settings.audienceLive ? ' – słupki na żywo' : ' – licznik');
    if (r && r.phone && r.phone.status === 'ringing') scr = (r.phone.friend ? 'Telefon do: ' + r.phone.friend.name : 'Rozmowa na żywo') + ' – licznik';
    if (name && !seat) seat = 'Gracz: ' + name;
    if (!d.screen) scr = 'niepołączony – połącz kodem';
    if (!d.seat) seat = 'niepołączony – gracz mówi odpowiedź na głos';
    return { screen: scr, seat };
  }

  function renderOver(st) {
    const r = st.round;
    const f = r && r.final;
    const win = st.phase === 'WIN';
    $('over-label').textContent = win ? 'Wygrana!' : 'Koniec rundy';
    $('over-name').textContent = r ? r.player.name : '';
    // kwota z winnings.current (w GAME_OVER/WIN = final.amount)
    $('over-amount').textContent = r ? money(r.winnings.current) : '';
    $('over-reason').textContent = f ? (REASONS[f.reason] || '') + (f.reason !== 'win' ? ' Ostatnie pytanie: nr ' + r.level + '.' : '') : '';
    const res = r && r.result;
    const q = r && r.question;
    let cor = '';
    if (res && res.correct && q) cor = 'Poprawna odpowiedź na ostatnie pytanie: ' + res.correct + ': ' + (q.answers[res.correct] || '');
    $('over-correct').textContent = cor;
    const note = $('over-note');
    show(note, !!(res && res.note));
    if (res && res.note) { clear(note); note.appendChild(el('b', 'gold', 'Ciekawostka: ')); note.appendChild(document.createTextNode(res.note)); }
    renderHist($('over-hist'), st.history);
    renderLeaderboard($('over-lb'), $('over-lb-list'), st);
  }

  // ---------- Liczniki (zawsze deadline − Milion.now()) ----------
  function tick() {
    for (const t of document.querySelectorAll('[data-deadline]')) {
      const s = Milion.fmt.secondsLeft(Number(t.dataset.deadline));
      t.textContent = Milion.fmt.clock(s);
      t.classList.toggle('is-low', s <= 5);
    }
  }
  setInterval(tick, 200);

  // ---------- Dopasowanie tekstu w polach .lz ----------
  function fitText(span, max, min) {
    const box = span.parentElement;
    if (!box || !box.clientHeight) return;
    let s = max;
    span.style.fontSize = s + 'px';
    while (s > min && (span.scrollHeight > box.clientHeight - 4 || span.scrollWidth > span.clientWidth + 1)) {
      s -= 1;
      span.style.fontSize = s + 'px';
    }
  }
  function fitAll() {
    const big = window.innerWidth >= 1000;
    for (const t of document.querySelectorAll('.q-ans .lz-text')) fitText(t, big ? 20 : 17, 12);
  }
  window.addEventListener('resize', () => requestAnimationFrame(fitAll));

  // ---------- Połączenie ----------
  function setStatus(s) {
    status = s;
    const on = s === 'online' || s === 'weak';
    $('dev-conn').querySelector('.dot').classList.toggle('is-on', on);
    $('dev-conn').querySelector('.dot').classList.toggle('is-weak', s === 'weak');
    $('conn-text').textContent = s === 'online' ? 'Online' : s === 'weak' ? 'Słabe połączenie' : s === 'offline' ? 'Offline' : 'Łączenie…';
    $('dev-conn').title = s === 'weak' ? 'Serwer odpowiada z opóźnieniem – akcje mogą dochodzić wolniej.' : '';
    show($('conn-badge'), s === 'offline' || (s === 'connecting' && S != null));
  }

  if (!hostToken) {
    showFatal('Brak linku prowadzącego', 'Otwórz link prowadzącego otrzymany od organizatora (adres /host?t=…). Link działa tylko w jednej karcie przeglądarki – po zamknięciu karty otwórz go ponownie.');
    setStatus('offline');
    show($('conn-badge'), false);
    return;
  }

  conn = Milion.connect({
    role: 'host',
    joinPayload: () => ({ hostToken }),
    onStatus: setStatus,
    onJoin: (ack) => {
      if (ack && ack.ok) return;
      if (ack && (ack.error === 'BAD_TOKEN' || ack.error === 'GAME_ENDED')) {
        ss.del();
        try { conn.socket.disconnect(); } catch (e) { /* nic */ }
        showFatal('Nieprawidłowy link prowadzącego', 'Link mógł zostać zmieniony albo gra się zakończyła. Poproś organizatora o aktualny link.');
        show($('conn-badge'), false);
      } else if (ack && ack.error !== 'OFFLINE') {
        toast((ack && ack.message) || 'Nie udało się dołączyć do gry.', 'err');
      }
    },
    onState: (st) => {
      if (fatal || !st || st.role !== 'host') return;
      S = st;
      awaitState = false;
      clearTimeout(awaitTimer);
      render();
    },
    onFx: (fx) => {
      if (!fx) return;
      if (fx.type === 'tieDraw') {
        const w = (fx.candidates || []).find((c) => c.id === fx.winnerId);
        toast('Wylosowano: ' + (w ? w.name : '?') + '. Poczekaj na losowanie na projektorze i zatwierdź.', 'ok');
      } else if (fx.type === 'safeReached') toast('Kwota gwarantowana: ' + money(fx.amount) + '!', 'ok');
      else if (fx.type === 'lifelineRequest') toast('Gracz prosi o koło: ' + (LIFE_NAMES[fx.lifeline] || fx.lifeline), 'warn');
      else if (fx.type === 'phoneAnswered') toast('Przyjaciel odpowiedział.', 'ok');
    },
    onKicked: (msg) => {
      ss.del();
      try { conn.socket.disconnect(); } catch (e) { /* nic */ }
      showFatal('Panel odłączony', (msg && msg.message) || 'Ten link prowadzącego przestał działać.');
      show($('conn-badge'), false);
    },
  });
})();
