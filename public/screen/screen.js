/* Projektor – scena widziana przez całą klasę.
   Zasada: stan z serwera decyduje o scenie (render jest deterministyczny),
   animacje dokładamy tylko przy zmianie względem poprzedniego stanu. */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const stage = $('stage');
  const LETTERS = ['A', 'B', 'C', 'D'];
  const Q_ACTIVE = ['Q_SHOWN', 'Q_ANSWERS', 'Q_SELECTED', 'Q_LOCKED'];
  const Q_PHASES = ['Q_SHOWN', 'Q_ANSWERS', 'Q_SELECTED', 'Q_LOCKED', 'Q_REVEAL'];
  const GAME_PHASES = ['INTRO_PLAYER', 'Q_READY', ...Q_PHASES, 'GAME_OVER', 'WIN'];
  const LAYER_OF = { PAIRING: 'L-pairing', LOBBY: 'L-lobby', FFF_QUESTION: 'L-fff', FFF_RESULTS: 'L-fffres', ENDED: 'L-ended' };
  const mqReduce = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

  let S = null;          // bieżący stan
  let snap = true;       // pierwszy render – bez animacji
  let pairCode = '';

  // ---------- Narzędzia ----------
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function setText(e, t) { t = t == null ? '' : String(t); if (e.textContent !== t) e.textContent = t; }
  function tog(e, cls, on) { e.classList.toggle(cls, !!on); }
  function replay(e, cls) { e.classList.remove(cls); void e.offsetWidth; e.classList.add(cls); }
  function money(a) { return Milion.fmt.money(a, S && S.game ? S.game.currency : 'zł'); }
  function sfx(name, opts) { if (!snap && window.Sfx) Sfx.play(name, opts); }
  function plural(n, one, few, many) {
    const d = n % 10; const dd = n % 100;
    if (n === 1) return one;
    return d >= 2 && d <= 4 && (dd < 12 || dd > 14) ? few : many;
  }
  function secs(ms) { return (Math.max(0, ms) / 1000).toFixed(2).replace('.', ',') + ' s'; }

  // Sekwencja czasowa (anulowana przy zmianie sceny). W trybie snap – od razu.
  function Seq() { this.t = []; }
  Seq.prototype.at = function (ms, fn) {
    if (snap || ms <= 0) { fn(); return; }
    this.t.push(setTimeout(fn, mqReduce.matches ? Math.min(ms, 60) : ms));
  };
  Seq.prototype.cancel = function () { this.t.forEach(clearTimeout); this.t = []; };
  const fffSeq = new Seq();
  const gameSeq = new Seq();

  // ---------- Skalowanie sceny 1920×1080 ----------
  function fitStage() {
    const k = Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
    stage.style.setProperty('--k', String(k));
  }
  window.addEventListener('resize', fitStage);
  fitStage();

  // Dopasowanie fontu do pudełka (pytania do ~300 znaków, długie odpowiedzi).
  function fitText(span, box, max, min, padV) {
    const key = span.textContent + '|' + box.clientWidth + '|' + box.clientHeight + '|' + max;
    if (span._fitKey === key) return span._fitSize;
    const avail = box.clientHeight - (padV || 0);
    let size = max;
    span.style.fontSize = size + 'px';
    while (size > min && (span.offsetHeight > avail || span.scrollWidth > span.clientWidth + 1)) {
      size -= 2;
      span.style.fontSize = size + 'px';
    }
    span._fitKey = key;
    span._fitSize = size;
    return size;
  }
  // Jednowierszowy tekst – zmniejszanie aż się zmieści w szerokości.
  function fitLine(e, max, min) {
    const key = e.textContent + '|' + max;
    if (e._fitKey === key) return;
    let size = max;
    e.style.fontSize = size + 'px';
    while (size > min && e.scrollWidth > e.clientWidth + 1) { size -= 4; e.style.fontSize = size + 'px'; }
    e._fitKey = key;
  }

  // ---------- Siatka odpowiedzi ----------
  function makeAnswers(container, cls) {
    const out = {};
    container.textContent = '';
    for (let r = 0; r < 2; r++) {
      const row = el('div', 'answers-row rail-row');
      for (let c = 0; c < 2; c++) {
        const L = LETTERS[r * 2 + c];
        const root = el('div', 'lz ans is-hidden ' + (cls || ''));
        const inner = el('div', 'lz-in');
        const letter = el('span', 'lz-letter', L + ':');
        const text = el('span', 'lz-text');
        const ico = el('span', 'ok-ico');
        inner.append(letter, text, ico);
        root.appendChild(inner);
        row.appendChild(root);
        root.addEventListener('animationend', (e) => {
          if (e.target === root) root.classList.remove('in-l', 'in-r', 'sel-flash', 'bad-in', 'lz--flash');
          else if (e.animationName === 'late-green') root.classList.remove('late');
        });
        out[L] = { root, inner, letter, text, ico, side: c === 0 ? 'in-l' : 'in-r' };
      }
      container.appendChild(row);
    }
    out.rows = Array.from(container.children);
    return out;
  }
  function fitAnswers(ans, max, min) {
    let size = max;
    LETTERS.forEach((L) => { if (ans[L].text.textContent) size = Math.min(size, fitText(ans[L].text, ans[L].inner, max, min, 10)); });
    LETTERS.forEach((L) => { ans[L].text.style.fontSize = size + 'px'; });
  }
  function clearTransient(ans) {
    LETTERS.forEach((L) => {
      ans[L].root.classList.remove('in-l', 'in-r', 'sel-flash', 'bad-in', 'late', 'lz--flash');
      ans[L].root.style.animationDelay = '';
    });
  }
  function enterQuestion(qRow, ans, answersDelay) {
    replay(qRow, 'enter');
    ans.rows.forEach((r) => replay(r, 'enter'));
    return answersDelay;
  }

  const fffAns = makeAnswers($('fffAnswers'));
  const gAns = makeAnswers($('gAnswers'));

  // ---------- Warstwy ----------
  function showLayer(id) {
    document.querySelectorAll('#stage > .layer').forEach((l) => tog(l, 'on', l.id === id));
  }

  // ---------- PAIRING ----------
  function renderPairing(code) {
    const box = $('pairCode');
    if (box._code === code) return;
    box._code = code;
    box.textContent = '';
    String(code || '').split('').forEach((ch) => {
      const c = el('span', 'lz');
      c.appendChild(el('span', 'lz-in', ch));
      box.appendChild(c);
    });
    setText($('pairStatus'), code ? '' : 'Łączenie z serwerem…');
  }

  // ---------- LOBBY ----------
  const chips = new Map();
  function renderBoard(list, history, wrap) {
    const key = JSON.stringify(history);
    if (list._key === key) return;
    list._key = key;
    list.textContent = '';
    const best = history.reduce((m, h) => Math.max(m, h.amount || 0), 0);
    history.forEach((h) => {
      const li = el('li', best > 0 && h.amount === best ? 'top' : '');
      li.append(el('span', 'b-name', h.name), el('span', 'b-why', h.reason === 'win' ? 'milion!' : h.reason === 'walkAway' ? 'rezygnacja' : 'błąd'), el('span', 'b-amt', money(h.amount)));
      list.appendChild(li);
    });
    if (wrap) tog(list, 'two', history.length > 8);
  }

  function renderLobby(s, prev) {
    const g = s.game;
    if (g.qr && $('qrImg').getAttribute('src') !== g.qr) $('qrImg').setAttribute('src', g.qr);
    let addr = g.joinUrl || '';
    try { const u = new URL(g.joinUrl); addr = (u.host + u.pathname).replace(/\/$/, ''); } catch (e) { addr = addr.replace(/^https?:\/\//, '').replace(/\?.*$/, ''); }
    setText($('joinUrl'), addr);
    fitLine($('joinUrl'), 80, 40);
    const pin = $('pinBoxes');
    if (pin._pin !== g.pin) {
      pin._pin = g.pin;
      pin.textContent = '';
      String(g.pin).split('').forEach((d) => { const c = el('span', 'lz'); c.appendChild(el('span', 'lz-in', d)); pin.appendChild(c); });
    }
    const cnt = $('lobbyCount');
    const n = String(s.playerCount || 0);
    if (cnt.textContent !== n) { setText(cnt, n); if (!snap && prev) replay(cnt, 'bump'); }
    tog($('lockBadge'), 'hidden', !g.joinLocked);

    // imiona: najnowsze pierwsze, nowe z animacją
    const names = $('names');
    const players = (s.players || []).slice(-80).reverse();
    const seen = new Set();
    let ref = names.firstChild;
    players.forEach((p) => {
      seen.add(p.id);
      let c = chips.get(p.id);
      if (!c) {
        c = el('span', 'name-chip');
        chips.set(p.id, c);
        if (!snap && prev) c.classList.add('pop');
      }
      setText(c, p.name);
      tog(c, 'off', !p.connected);
      if (c !== ref) names.insertBefore(c, ref); else ref = ref.nextSibling;
    });
    for (const [id, c] of chips) if (!seen.has(id)) { c.remove(); chips.delete(id); }

    const hist = s.history || [];
    tog($('lobbyBoard'), 'hidden', hist.length === 0);
    if (hist.length) renderBoard($('lobbyBoardList'), hist.slice(-9));
  }

  // ---------- FFF_QUESTION ----------
  function renderFff(s, prev, enter) {
    const f = s.fff;
    if (!f) return;
    setText($('fffSub'), f.type === 'single' ? 'Wybierz jedną poprawną odpowiedź' : 'Ułóż odpowiedzi we właściwej kolejności');
    const qText = $('fffText');
    setText(qText, f.text);
    fitText(qText, qText.parentNode, 50, 26, 28);
    LETTERS.forEach((L) => {
      const a = fffAns[L];
      a.root.classList.remove('is-hidden', 'lz--selected', 'lz--locked', 'lz--correct', 'lz--wrong', 'is-gone');
      setText(a.text, f.answers[L]);
    });
    fitAnswers(fffAns, 40, 22);
    if (enter) {
      clearTransient(fffAns);
      enterQuestion($('fffText').closest('.q-row'), fffAns);
      LETTERS.forEach((L, i) => { const a = fffAns[L]; a.root.style.animationDelay = (350 + i * 120) + 'ms'; a.root.classList.add(a.side); });
    }
    const cntEl = $('fffCount');
    const c = String(f.answeredCount || 0);
    if (cntEl.textContent !== c) { setText(cntEl, c); if (!snap && !enter) replay(cntEl, 'bump'); }
    setText($('fffElig'), f.eligibleCount || 0);
    $('fffMeter').style.width = (f.eligibleCount ? Math.min(100, 100 * f.answeredCount / f.eligibleCount) : 0) + '%';
  }

  // ---------- FFF_RESULTS ----------
  function renderFffResults(s, enter) {
    const f = s.fff;
    if (!f) return;
    const results = f.results || [];
    const key = JSON.stringify([f.text, f.correct, results, f.winnerId, f.tie]);
    const slotsBox = $('frSlots');
    const table = $('frTable');
    if (slotsBox._key === key && !enter) return;
    slotsBox._key = key;
    fffSeq.cancel();

    // poprawna odpowiedź / kolejność
    const order = Array.isArray(f.correct) ? f.correct : (f.correct ? [f.correct] : []);
    setText($('frOrderLbl'), Array.isArray(f.correct) ? 'Poprawna kolejność' : 'Poprawna odpowiedź');
    slotsBox.textContent = '';
    const slots = order.map((L, i) => {
      const root = el('div', 'lz fr-slot');
      const inner = el('div', 'lz-in');
      inner.append(el('span', 'pos', Array.isArray(f.correct) ? (i + 1) + '.' : '✓'), el('span', 'lz-letter', L + ':'), el('span', 'lz-text', f.answers[L]));
      root.appendChild(inner);
      slotsBox.appendChild(root);
      return root;
    });
    slots.forEach((sl) => { const t = sl.querySelector('.lz-text'); fitText(t, sl.firstChild, 36, 22, 10); });

    // tabela wyników: 10 najlepszych
    const MAX = 10;
    const shown = results.slice(0, MAX);
    const best = results.length && results[0].ok ? results[0].timeMs : null;
    table.textContent = '';
    const rows = shown.map((r, i) => {
      const tie = f.tie && r.ok && best != null && r.timeMs - best <= 100;
      const row = el('div', 'fr-row ' + (r.ok ? 'ok' : 'bad') + (tie ? ' tie' : '') + (r.playerId === f.winnerId && !f.tie ? ' win' : ''));
      row.append(el('span', 'r-pos', (i + 1) + '.'), el('span', 'r-name', r.name), el('span', 'r-time', secs(r.timeMs)), el('span', 'r-ok', r.ok ? '✓' : '✗'));
      table.appendChild(row);
      return row;
    });
    if (!results.length) table.appendChild(el('div', 'fr-empty', 'Nikt nie odpowiedział.'));
    const more = results.length - shown.length;
    setText($('frMore'), more > 0 ? '…i jeszcze ' + more + ' ' + plural(more, 'osoba', 'osoby', 'osób') : '');

    const banner = $('frBanner');
    banner.classList.remove('shown', 'tie');
    $('frMore').classList.remove('shown');
    const win = results.find((r) => r.playerId === f.winnerId);
    if (f.tie) { setText(banner, 'Remis! O zwycięzcy zdecyduje prowadzący'); banner.classList.add('tie'); }
    else if (win) setText(banner, 'Najszybciej: ' + win.name + ' – ' + secs(win.timeMs));
    else setText(banner, 'Nikt nie odpowiedział poprawnie');

    // odsłanianie: kolejność po literze, potem wyniki od najwolniejszego
    let t = 500;
    slots.forEach((sl) => { fffSeq.at(t, () => { sl.classList.add('shown', 'lz--correct', 'pop'); sfx('answerIn'); }); t += 550; });
    t += 400;
    for (let i = rows.length - 1; i >= 1; i--) {
      const row = rows[i];
      fffSeq.at(t, () => { row.classList.add('shown'); sfx('tick'); });
      t += 300;
    }
    if (rows.length) {
      t += 700;
      fffSeq.at(t, () => { rows[0].classList.add('shown'); sfx(rows[0].classList.contains('win') || f.tie ? 'fffReveal' : 'tick'); });
    }
    fffSeq.at(t + 400, () => { banner.classList.add('shown'); $('frMore').classList.add('shown'); });
  }

  // ---------- Drabinka ----------
  const ladderEl = $('gLadder');
  const marker = $('gMarker');
  let ladderSteps = [];
  let ladderHold = null;   // { key, until } – nie nadpisuj w trakcie animacji przesunięcia

  function buildLadder(ladder) {
    const key = JSON.stringify(ladder);
    if (ladderEl._key === key) return;
    ladderEl._key = key;
    ladderSteps.forEach((s) => s.remove());
    ladderSteps = ladder.map((r, i) => {
      const st = el('div', 'ladder-step' + (r.safe ? ' is-safe' : ''));
      st.append(el('span', 'n', String(i + 1)), el('span', 'star', r.safe ? '★' : ''), el('span', 'amt', money(r.amount)));
      ladderEl.appendChild(st);
      return st;
    });
  }

  function applyLadder(idx, kind) {
    ladderSteps.forEach((st, i) => {
      const n = i + 1;
      tog(st, 'is-passed', n < idx);
      tog(st, 'is-current', n === idx && (kind === 'cur'));
      tog(st, 'is-won', n === idx && kind !== 'cur');
    });
    tog(marker, 'hide', !idx);
    if (idx) {
      const st = ladderSteps[idx - 1];
      marker.style.setProperty('--y', st.offsetTop + 'px');
      marker.style.height = st.offsetHeight + 'px';
    }
    ['m-cur', 'm-ok', 'm-bad', 'm-won'].forEach((c) => tog(marker, c, c === 'm-' + kind));
  }

  function ladderTarget(s) {
    const r = s.round;
    const N = s.game.ladder.length;
    const L = r.level;
    if (s.phase === 'Q_REVEAL' && r.result) {
      if (r.result.ok) return L >= N ? { idx: N, kind: 'won' } : { idx: L + 1, kind: 'cur' };
      return { idx: L, kind: 'bad' };
    }
    if (s.phase === 'WIN') return { idx: N, kind: 'won' };
    if (s.phase === 'GAME_OVER') {
      const fin = r.final || {};
      let idx = 0;
      if (fin.reason === 'walkAway') idx = L - 1;
      else for (let i = 0; i < L - 1; i++) if (s.game.ladder[i].safe) idx = i + 1;
      if (idx > 0 && s.game.ladder[idx - 1].amount !== fin.amount) {
        const j = s.game.ladder.findIndex((x) => x.amount === fin.amount);
        idx = j >= 0 ? j + 1 : 0;
      }
      return { idx, kind: 'won' };
    }
    return { idx: Math.max(1, Math.min(N, L)), kind: 'cur' };
  }

  function renderLadder(s, prev) {
    buildLadder(s.game.ladder);
    const r = s.round;
    const t = ladderTarget(s);
    const holdKey = s.phase + ':' + r.level;
    const justOk = !snap && s.phase === 'Q_REVEAL' && r.result && r.result.ok && !(prev && prev.phase === 'Q_REVEAL');
    if (justOk) {
      // zielone mignięcia na zdobytym szczeblu, potem przesunięcie w górę (900 ms)
      applyLadder(r.level, 'ok');
      ladderHold = { key: holdKey, until: Date.now() + 1300 };
      gameSeq.at(1300, () => { ladderHold = null; if (S && S.round && S.phase + ':' + S.round.level === holdKey) applyLadder(t.idx, t.kind); });
      return;
    }
    if (ladderHold && ladderHold.key === holdKey && Date.now() < ladderHold.until) return;
    ladderHold = null;
    applyLadder(t.idx, t.kind);
  }

  // ---------- Koła ----------
  function renderLifelines(s, prev) {
    const r = s.round;
    const list = s.game.lifelines || [];
    document.querySelectorAll('#gLifelines .lifeline').forEach((ll) => {
      const type = ll.dataset.ll;
      const st = list.includes(type) ? (r.lifelines[type] || 'available') : 'disabled';
      tog(ll, 'is-used', st === 'used');
      tog(ll, 'is-active', st === 'active');
      tog(ll, 'is-disabled', st === 'disabled');
      const was = prev && prev.round && prev.round.lifelines ? prev.round.lifelines[type] : null;
      if (!snap && was === 'available' && (st === 'active' || st === 'used')) replay(ll, 'use-flash');
    });
  }

  // ---------- Publiczność ----------
  const audCols = {};
  (function buildAud() {
    const box = $('audBars');
    LETTERS.forEach((L) => {
      const col = el('div', 'aud-col');
      const pct = el('div', 'aud-pct', '');
      const track = el('div', 'aud-track');
      const bar = el('div', 'aud-bar');
      track.appendChild(bar);
      col.append(pct, track, el('div', 'aud-let', L));
      box.appendChild(col);
      audCols[L] = { col, pct, bar };
    });
  })();

  function renderAudience(a, q) {
    const removed = q ? q.removed || [] : [];
    const pc = a.percent;
    const closed = a.status === 'closed';
    const max = pc ? Math.max(...LETTERS.map((L) => pc[L] || 0)) : 0;
    LETTERS.forEach((L) => {
      const c = audCols[L];
      const v = pc ? pc[L] || 0 : 0;
      setText(c.pct, pc ? v + '%' : '?');
      c.bar.style.height = v + '%';
      tog(c.col, 'gone', removed.includes(L));
      tog(c.col, 'top', closed && max > 0 && v === max);
    });
    if (closed) setText($('audFoot'), 'Głosowanie zakończone · ' + a.voted + ' ' + plural(a.voted, 'głos', 'głosy', 'głosów'));
    else setText($('audFoot'), 'Głosów: ' + a.voted + ' / ' + a.eligible + (pc ? '' : ' · wyniki po zamknięciu'));
    if (closed) setText($('audClock'), '');
  }

  // ---------- Telefon ----------
  function renderPhone(ph, prev) {
    const box = $('ovPhone');
    const name = ph.friend ? ph.friend.name : null;
    setText($('phoneFriend'), name || 'Rozmowa na żywo');
    const ans = $('phoneAnswer');
    const answered = !!(ph.answer && ph.answer.letter);
    tog(box, 'ringing', ph.status === 'ringing');
    tog(box, 'answered', answered);
    const key = answered ? ph.answer.letter + ':' + ph.answer.confidence : ph.status + ':' + !!name;
    if (ans._key !== key) {
      ans._key = key;
      ans.textContent = '';
      if (answered) {
        ans.append(document.createTextNode((name || 'Przyjaciel') + ' stawia na '), el('b', '', ph.answer.letter), document.createTextNode(' – pewność ' + (ph.answer.confidence == null ? '?' : ph.answer.confidence) + '%'));
        const wasAnswered = prev && prev.round && prev.round.phone && prev.round.phone.answer;
        if (!snap && !wasAnswered) replay(ans, 'pop');
      } else if (ph.status === 'ringing') {
        ans.textContent = name ? 'Dzwonimy…' : 'Czas na rozmowę';
      } else {
        ans.textContent = 'Koniec rozmowy';
      }
    }
    const conf = answered && ph.answer.confidence != null;
    tog($('phoneConfBar'), 'hidden', !conf);
    $('phoneConfFill').style.width = (conf ? ph.answer.confidence : 0) + '%';
    if (ph.status !== 'ringing' && window.Sfx) Sfx.stop('phoneRing');
  }

  // ---------- Kwota z odliczaniem ----------
  let countRaf = 0;
  function countUp(e, amount, delay, dur) {
    cancelAnimationFrame(countRaf);
    if (snap || mqReduce.matches || !amount) { setText(e, money(amount)); return; }
    const t0 = performance.now() + delay;
    setText(e, money(0));
    const step = (t) => {
      const p = Math.max(0, Math.min(1, (t - t0) / dur));
      const eased = 1 - Math.pow(1 - p, 3);
      setText(e, money(Math.round(amount * eased / 100) * 100 || (p >= 1 ? amount : 0)));
      if (p < 1) countRaf = requestAnimationFrame(step); else setText(e, money(amount));
    };
    countRaf = requestAnimationFrame(step);
  }

  // ---------- Konfetti ----------
  let confRaf = 0;
  function confetti() {
    if (mqReduce.matches) return;
    const cv = $('confetti');
    const c = cv.getContext('2d');
    const colors = ['#F2B544', '#FFE7A8', '#E9D29A', '#C98A1A', '#1A2F8C', '#0B1650', '#8FA6E0', '#2A47C0'];
    const parts = [];
    for (let i = 0; i < 320; i++) {
      parts.push({
        x: Math.random() * 1920, y: -20 - Math.random() * 1100,
        vx: -1.5 + Math.random() * 3, vy: 3 + Math.random() * 5,
        r: Math.random() * Math.PI, vr: -0.15 + Math.random() * 0.3,
        w: 12 + Math.random() * 14, h: 7 + Math.random() * 8, sway: Math.random() * 6.28,
        col: colors[(Math.random() * colors.length) | 0],
      });
    }
    const t0 = performance.now();
    const DUR = 5200;
    cancelAnimationFrame(confRaf);
    const frame = (t) => {
      const el2 = t - t0;
      c.clearRect(0, 0, 1920, 1080);
      if (el2 > DUR) return;
      c.globalAlpha = el2 > DUR - 1000 ? Math.max(0, (DUR - el2) / 1000) : 1;
      parts.forEach((p) => {
        p.x += p.vx + Math.sin(p.sway + el2 / 400) * 0.8;
        p.y += p.vy;
        p.r += p.vr;
        if (p.y > 1100 && el2 < DUR - 1800) { p.y = -20; p.x = Math.random() * 1920; }
        c.save();
        c.translate(p.x, p.y);
        c.rotate(p.r);
        c.scale(1, Math.abs(Math.cos(p.r * 1.7)) * 0.8 + 0.2);
        c.fillStyle = p.col;
        c.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        c.restore();
      });
      confRaf = requestAnimationFrame(frame);
    };
    confRaf = requestAnimationFrame(frame);
  }
  function stopConfetti() { cancelAnimationFrame(confRaf); const cv = $('confetti'); cv.getContext('2d').clearRect(0, 0, 1920, 1080); }

  // ---------- GRA ----------
  const L_GAME = $('L-game');

  function renderGame(s, prev, enterLayer) {
    const r = s.round;
    if (!r) return;
    const ph = s.phase;
    const g = s.game;
    const N = g.ladder.length;
    const L = Math.max(1, Math.min(N, r.level));
    const step = g.ladder[L - 1];
    const q = r.question;
    const pr = prev && prev.round && GAME_PHASES.includes(prev.phase) ? prev.round : null;
    const pq = pr ? pr.question : null;
    const hasQ = !!q && ph !== 'INTRO_PLAYER' && ph !== 'Q_READY';
    const enter = !snap && prev && prev.phase !== ph;

    tog(L_GAME, 'no-head', ph === 'INTRO_PLAYER');
    tog(L_GAME, 'no-plate', ['INTRO_PLAYER', 'Q_READY', 'GAME_OVER', 'WIN'].includes(ph));
    tog(L_GAME, 'no-q', !hasQ);
    tog(L_GAME, 'is-revealing', !!s.revealing && ph === 'Q_LOCKED');

    // nagłówek
    setText($('gPlayer'), r.player ? r.player.name : '');
    setText($('gPlateLbl'), 'Pytanie ' + L + ' z ' + N + (step.safe ? ' ★' : ''));
    setText($('gPlateAmt'), money(step.amount));
    if (!snap && pr && ph === 'Q_SHOWN' && prev.phase === 'Q_READY') replay($('gPlate'), 'bump');

    // karty
    const intro = $('introCard');
    tog(intro, 'on', ph === 'INTRO_PLAYER');
    if (ph === 'INTRO_PLAYER') {
      setText($('introName'), r.player ? r.player.name : '');
      fitLine($('introName'), 168, 72);
      if (enter) {
        replay(intro, 'play');
        if (!pr) replay($('gSide'), 'slide-in');
      }
    }
    const ready = $('readyCard');
    tog(ready, 'on', ph === 'Q_READY');
    if (ph === 'Q_READY') {
      setText($('readyNo'), 'Pytanie ' + L);
      const ra = $('readyAmt');
      if (ra._amt !== step.amount) { ra._amt = step.amount; ra.textContent = ''; ra.append(el('span', 'za', 'za'), document.createTextNode(money(step.amount))); }
      tog($('readySafe'), 'hidden', !step.safe);
      const w = r.winnings || {};
      setText($('readyNote'), L > 1 ? 'Masz już ' + money(w.current) + (w.ifWrong ? ' · gwarantowane ' + money(w.ifWrong) : '') : '');
      if (enter || (pr && pr.level !== r.level)) replay(ready, 'play');
    }
    const fin = $('finalCard');
    const isEnd = ph === 'GAME_OVER' || ph === 'WIN';
    tog(fin, 'on', isEnd);
    tog(fin, 'top', isEnd && hasQ);
    tog(fin, 'win', ph === 'WIN');
    if (isEnd && r.final) {
      setText($('finalName'), r.player ? r.player.name : '');
      const amt = $('finalAmt');
      if (amt._key !== ph + r.final.amount || enter) {
        amt._key = ph + r.final.amount;
        countUp(amt, r.final.amount, enter ? 500 : 0, ph === 'WIN' ? 2200 : 1300);
      }
      let why = '';
      if (r.final.reason === 'win') why = 'Wszystkie pytania z poprawną odpowiedzią!';
      else if (r.final.reason === 'walkAway') {
        why = 'Rezygnacja';
        const c = r.result && r.result.correct;
        if (c) why += ' · poprawna odpowiedź: ' + c + (q && q.answers[c] ? ': ' + q.answers[c] : '');
      } else why = 'Błędna odpowiedź' + (r.final.amount > 0 ? ' · zostaje kwota gwarantowana' : '');
      setText($('finalReason'), why);
      if (enter) replay(fin, 'play');
      if (enter && ph === 'WIN') confetti();
    }
    if (ph !== 'WIN') stopConfetti();

    // pytanie
    const qText = $('gQText');
    const sameQ = !!(q && pq && pq.text === q.text && pr.level === r.level);
    if (q) {
      setText(qText, q.text);
      fitText(qText, qText.parentNode, 52, 26, 28);
      const res = r.result;
      const removed = q.removed || [];
      const entering = !snap && hasQ && (!sameQ || !(prev && Q_PHASES.includes(prev.phase)) && !(prev && prev.phase === 'GAME_OVER'));
      const freshQ = !snap && hasQ && (!sameQ || (prev && (prev.phase === 'Q_READY' || prev.phase === 'INTRO_PLAYER')));
      if (freshQ) { clearTransient(gAns); enterQuestion(qText.closest('.q-row'), gAns); }
      let newly = 0;
      LETTERS.forEach((Lt, i) => {
        const a = gAns[Lt];
        const txt = q.answers[Lt];
        const shown = txt != null;
        setText(a.text, shown ? txt : '');
        tog(a.root, 'is-hidden', !shown);
        tog(a.root, 'is-gone', removed.includes(Lt));
        const sel = q.selected === Lt;
        let cls = '';
        if (res && (res.ok !== undefined)) {
          if (res.correct === Lt) cls = 'lz--correct';
          else if (res.ok === false && sel) cls = 'lz--wrong';
        } else if (sel) cls = q.locked ? 'lz--locked' : 'lz--selected';
        ['lz--selected', 'lz--locked', 'lz--correct', 'lz--wrong'].forEach((c) => tog(a.root, c, c === cls));
        setText(a.ico, cls === 'lz--correct' ? '✓' : cls === 'lz--wrong' ? '✗' : '');

        if (snap || !hasQ) return;
        const prevShown = sameQ && pq.answers[Lt] != null && !freshQ;
        if (shown && !prevShown) {
          a.root.style.animationDelay = ((freshQ ? 450 : 0) + newly * 140) + 'ms';
          a.root.classList.remove('in-l', 'in-r');
          void a.root.offsetWidth;
          a.root.classList.add(a.side);
          newly++;
        }
        const pSel = sameQ ? pq.selected : null;
        const pLocked = sameQ ? pq.locked : false;
        if (sel && !res && (pSel !== Lt || (q.locked && !pLocked))) { a.root.style.animationDelay = ''; replay(a.root, 'sel-flash'); }
        const hadRes = pr && pr.result && sameQ;
        if (res && !hadRes && res.ok !== null) {
          a.root.style.animationDelay = '';
          if (cls === 'lz--correct' && res.ok) replay(a.root, 'lz--flash');
          if (cls === 'lz--wrong') replay(a.root, 'bad-in');
          if (cls === 'lz--correct' && res.ok === false) replay(a.root, 'late');
        }
      });
      void entering;
      fitAnswers(gAns, 40, 22);
    } else {
      // brak pytania (Q_READY) – pola odpowiedzi czekają ukryte, bez stanów poprzedniego pytania
      LETTERS.forEach((Lt) => {
        const a = gAns[Lt];
        a.root.classList.add('is-hidden');
        a.root.classList.remove('lz--selected', 'lz--locked', 'lz--correct', 'lz--wrong', 'is-gone');
      });
    }

    // nakładki kół
    const showOv = Q_ACTIVE.includes(ph) && !s.revealing && hasQ;
    const aud = r.audience;
    const phone = r.phone;
    const audOn = showOv && !!aud;
    const phoneOn = showOv && !!phone && (phone.status !== 'done' || !!(phone.answer && phone.answer.letter));
    tog($('ovAud'), 'on', audOn);
    tog($('ovPhone'), 'on', phoneOn);
    tog($('gOver'), 'both', audOn && phoneOn);
    if (aud) renderAudience(aud, q);
    if (phone) renderPhone(phone, prev);
    else if (window.Sfx) Sfx.stop('phoneRing');
    const img = q && q.image && /^(https?:\/\/|\/)/.test(q.image) ? q.image : null;
    tog($('qImageBox'), 'hidden', !(img && showOv && !audOn && !phoneOn) && !(img && ph === 'Q_REVEAL'));
    if (img && $('qImage').getAttribute('src') !== img) $('qImage').setAttribute('src', img);

    renderLifelines(s, prev);
    renderLadder(s, prev && GAME_PHASES.includes(prev.phase) ? prev : null);

    // tło napięcia
    if (window.Sfx) {
      if (Q_ACTIVE.includes(ph) && !s.revealing) Sfx.bed(L); else Sfx.stopBed();
    }
    void enterLayer;
  }

  // ---------- ENDED ----------
  function renderEnded(s) {
    const hist = s.history || [];
    tog($('endBoard'), 'hidden', !hist.length);
    if (hist.length) renderBoard($('endBoardList'), hist.slice(-16), true);
  }

  // ---------- Główny render ----------
  function render(s, prev) {
    const ph = s.phase;
    stage.dataset.phase = ph;
    const layer = LAYER_OF[ph] || (GAME_PHASES.includes(ph) ? 'L-game' : 'L-pairing');
    const prevLayer = prev ? (LAYER_OF[prev.phase] || (GAME_PHASES.includes(prev.phase) ? 'L-game' : 'L-pairing')) : null;
    const enterLayer = !snap && prevLayer !== layer;
    if (prevLayer !== layer) { fffSeq.cancel(); gameSeq.cancel(); ladderHold = null; }
    showLayer(layer);

    if (s.game && window.Sfx) Sfx.setEnabled(s.game.settings ? s.game.settings.sounds !== false : true);

    if (ph === 'PAIRING') renderPairing(s.pairCode || pairCode);
    else if (ph === 'LOBBY') renderLobby(s, prev && prev.phase === 'LOBBY' ? prev : (snap ? null : prev));
    else if (ph === 'FFF_QUESTION') renderFff(s, prev, !snap && (!prev || prev.phase !== 'FFF_QUESTION'));
    else if (ph === 'FFF_RESULTS') renderFffResults(s, !snap && (!prev || prev.phase !== 'FFF_RESULTS'));
    else if (GAME_PHASES.includes(ph)) renderGame(s, prev, enterLayer);
    else if (ph === 'ENDED') renderEnded(s);

    if (ph === 'FFF_QUESTION') { if (window.Sfx) Sfx.bed(3); }
    else if (!GAME_PHASES.includes(ph) && window.Sfx) Sfx.stopBed();
  }

  function onState(s) {
    if (!s || !s.phase) return;
    const prev = S;
    S = s;
    if (s.phase === 'PAIRING') pairCode = s.pairCode || pairCode;
    // po sparowaniu w środku gry – bez animacji „od początku”
    if (prev && prev.phase === 'PAIRING' && s.phase !== 'LOBBY') snap = true;
    if (snap) stage.classList.add('snap');
    try { render(s, snap ? null : prev); } catch (e) { console.error(e); }
    lastClock = {};
    if (snap) {
      requestAnimationFrame(() => requestAnimationFrame(() => { stage.classList.remove('snap'); snap = false; }));
      snap = false;
    }
  }

  // ---------- Liczniki z deadline ----------
  let lastClock = {};
  function clock(key, box, deadline, total, numEl) {
    const rem = Math.max(0, deadline - Milion.now());
    const sec = Math.ceil(rem / 1000);
    const ring = box ? box.querySelector('.clock-ring') : null;
    if (ring) ring.style.strokeDashoffset = String(total > 0 ? Math.min(100, 100 * (1 - rem / total)) : 100);
    const n = numEl || box.querySelector('.clock-num');
    const txt = String(sec);
    if (n.textContent !== txt) {
      n.textContent = txt;
      if (lastClock[key] != null && lastClock[key] !== sec && sec > 0 && sec <= 5) {
        if (window.Sfx) Sfx.play('tick');
        if (box) replay(box, 'tick');
      }
    }
    lastClock[key] = sec;
    if (box) { tog(box, 'is-low', sec <= 5 && sec > 0); tog(box, 'is-zero', sec === 0); }
    else { tog(n, 'is-low', sec <= 5); }
  }

  function loop() {
    requestAnimationFrame(loop);
    const s = S;
    if (!s) return;
    const st = s.game && s.game.settings ? s.game.settings : {};
    if (s.phase === 'FFF_QUESTION' && s.fff && s.fff.deadline) {
      clock('fff', $('fffClock'), s.fff.deadline, (st.fffSeconds || 20) * 1000);
    }
    const r = s.round;
    if (r && Q_ACTIVE.includes(s.phase)) {
      if (r.audience && r.audience.status === 'voting' && r.audience.deadline) clock('aud', null, r.audience.deadline, 0, $('audClock'));
      if (r.phone && r.phone.status === 'ringing' && r.phone.deadline) clock('phone', $('phoneClock'), r.phone.deadline, (st.phoneSeconds || 30) * 1000);
    }
  }
  requestAnimationFrame(loop);

  // ---------- Dźwięki z efektów serwera ----------
  let lastJoinSfx = 0;
  function onFx(fx) {
    if (!fx || !window.Sfx) return;
    const st = S && S.game && S.game.settings ? S.game.settings : {};
    switch (fx.type) {
      case 'joined': { const t = Date.now(); if (t - lastJoinSfx > 150) { lastJoinSfx = t; Sfx.play('join'); } break; }
      case 'fffStart': Sfx.play('fffStart'); break;
      case 'fffResults': Sfx.play('fffReveal'); break;
      case 'winner': Sfx.play('winner'); break;
      case 'questionShown': Sfx.play('questionIn'); break;
      case 'answerShown': {
        const n = Array.isArray(fx.letters) && fx.letters.length ? fx.letters.length : 1;
        for (let i = 0; i < n; i++) setTimeout(() => Sfx.play('answerIn'), i * 140);
        break;
      }
      case 'selected': Sfx.play('select'); break;
      case 'locked': Sfx.play('lock'); break;
      case 'revealing': Sfx.stopBed(); Sfx.play('drumroll', { duration: st.revealDelayMs || 2500 }); break;
      case 'reveal': Sfx.stop('drumroll'); Sfx.play(fx.ok ? 'correct' : 'wrong'); break;
      case 'fifty': Sfx.play('fifty'); break;
      case 'audienceStart': Sfx.play('audienceStart'); break;
      case 'audienceClosed': Sfx.play('fffReveal'); break;
      case 'phoneStart': Sfx.play('phoneRing'); break;
      case 'phoneAnswered': Sfx.stop('phoneRing'); Sfx.play('select'); break;
      case 'walkAway': Sfx.stopBed(); Sfx.play('walkAway'); break;
      case 'gameOver': Sfx.play('gameOver'); break;
      case 'win': Sfx.play('win'); break;
      default: break;
    }
  }

  // ---------- Pełny ekran, dźwięk, Wake Lock ----------
  const startBtn = $('startShow');
  let wakeLock = null;
  let activated = false;
  async function requestWakeLock() {
    if (!('wakeLock' in navigator)) return;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } catch (e) { wakeLock = null; }
  }
  async function goFullscreen() {
    const d = document.documentElement;
    try {
      if (!document.fullscreenElement && d.requestFullscreen) await d.requestFullscreen({ navigationUI: 'hide' });
    } catch (e) { /* brak wsparcia albo odmowa – trudno */ }
  }
  startBtn.addEventListener('click', () => {
    if (window.Sfx) { Sfx.unlock(); if (S && S.game && S.game.settings) Sfx.setEnabled(S.game.settings.sounds !== false); }
    goFullscreen();
    requestWakeLock();
    activated = true;
    startBtn.classList.add('is-done');
    startBtn.blur();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && activated && !wakeLock) requestWakeLock();
  });
  document.addEventListener('fullscreenchange', () => { tog(startBtn, 'can-fs', !document.fullscreenElement); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'f' || e.key === 'F') { goFullscreen(); if (window.Sfx) Sfx.unlock(); }
    else if ((e.key === 'm' || e.key === 'M') && window.Sfx) Sfx.setMuted(!Sfx.isMuted());
    else if ((e.key === '+' || e.key === '=') && window.Sfx) Sfx.setVolume(Sfx.getVolume() + 0.1);
    else if (e.key === '-' && window.Sfx) Sfx.setVolume(Sfx.getVolume() - 0.1);
  });

  // kursor i przycisk chowają się po chwili bezczynności
  let idleT = 0;
  function poke() {
    document.body.classList.add('show-ui');
    document.body.classList.remove('idle');
    clearTimeout(idleT);
    idleT = setTimeout(() => { document.body.classList.remove('show-ui'); document.body.classList.add('idle'); }, 2500);
  }
  document.addEventListener('mousemove', poke, { passive: true });

  // ---------- Połączenie ----------
  const badge = $('connBadge');
  let everOnline = false;
  let badgeT = 0;
  function onStatus(st) {
    clearTimeout(badgeT);
    if (st === 'online') { everOnline = true; badge.classList.add('hidden'); return; }
    if (!everOnline) { setText($('pairStatus'), 'Łączenie z serwerem…'); }
    badgeT = setTimeout(() => badge.classList.remove('hidden'), everOnline ? 800 : 3000);
  }

  let conn = null;
  function onJoin(ack) {
    if (!ack) return;
    if (ack.ok && ack.pairCode) { pairCode = ack.pairCode; if (!S || S.phase === 'PAIRING') renderPairing(pairCode); }
    if (!ack.ok) {
      setText($('pairStatus'), ack.message || 'Nie udało się połączyć.');
      setTimeout(() => conn && conn.rejoin(), 3000);
    }
  }
  function onKicked(msg) {
    setText($('kickedMsg'), (msg && msg.message) || 'Prowadzący odłączył to urządzenie.');
    $('kicked').classList.remove('hidden');
    if (window.Sfx) { Sfx.stopBed(); }
    setTimeout(() => {
      $('kicked').classList.add('hidden');
      S = null;
      snap = true;
      if (conn) conn.rejoin();
    }, 2500);
  }

  renderPairing('');
  conn = Milion.connect({ role: 'screen', joinPayload: {}, onState, onFx, onStatus, onJoin, onKicked });

  // po wczytaniu fontu – ponowne dopasowanie tekstów
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => {
      document.querySelectorAll('.q-text, .lz-text, .intro-name, .join-url').forEach((e) => { e._fitKey = null; });
      if (S) { const was = snap; snap = true; stage.classList.add('snap'); try { render(S, null); } catch (e) { console.error(e); } snap = was; requestAnimationFrame(() => requestAnimationFrame(() => stage.classList.remove('snap'))); }
    });
  }

  // dla testów i diagnostyki
  window.__screen = { get state() { return S; }, inject: onState };
})();
