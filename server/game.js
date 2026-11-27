'use strict';
// Czysta maszyna stanów jednej gry (docs/PROTOKOL.md, rozdz. 4.5).
// Bez sieci i bazy: zegar, timery i losowanie są wstrzykiwane, stan jest zwykłym obiektem JSON.
const fff = require('./fff');

const LETTERS = fff.LETTERS;
const LIFELINES = ['fifty', 'audience', 'phone'];
const Q_PHASES = ['Q_READY', 'Q_SHOWN', 'Q_ANSWERS', 'Q_SELECTED', 'Q_LOCKED', 'Q_REVEAL'];
const ROUND_ACTIVE = ['INTRO_PLAYER', ...Q_PHASES];
const ROUND_PHASES = [...ROUND_ACTIVE, 'GAME_OVER', 'WIN'];
const FFF_PHASES = ['FFF_QUESTION', 'FFF_RESULTS', 'INTRO_PLAYER'];
const BEFORE_LOCK = ['Q_READY', 'Q_SHOWN', 'Q_ANSWERS', 'Q_SELECTED'];
const MAX_PLAYERS = 300;
const NAME_MAX = 20;
const FFF_GRACE_MS = 500; // zapas na odpowiedzi „w drodze” po upływie czasu eliminacji
const STATE_VERSION = 1;

const DEFAULT_LADDER = [
  [500, false], [1000, true], [2000, false], [5000, false], [10000, false], [20000, false],
  [40000, true], [75000, false], [125000, false], [250000, false], [500000, false], [1000000, false],
].map(([amount, safe]) => ({ amount, safe }));

const DEFAULT_SETTINGS = {
  currency: 'zł',
  lifelines: ['fifty', 'audience', 'phone'],
  fffSeconds: 20,
  audienceSeconds: 20,
  phoneSeconds: 30,
  audienceLive: true,
  revealDelayMs: 2500,
  sounds: true,
};

const MESSAGES = {
  BAD_REQUEST: 'Niepoprawne dane.',
  UNKNOWN_ACTION: 'Nieznana akcja.',
  WRONG_PHASE: 'Ta akcja nie jest teraz dostępna.',
  BUSY: 'Poczekaj – trwa inna czynność.',
  REVEALING: 'Trwa odkrywanie odpowiedzi.',
  GAME_ENDED: 'Gra została zakończona.',
  BAD_LETTER: 'Niepoprawna litera odpowiedzi (A–D).',
  INVALID: 'Ta odpowiedź została usunięta przez 50:50.',
  NOT_SHOWN: 'Ta odpowiedź nie została jeszcze pokazana.',
  ALREADY_SHOWN: 'Wszystkie odpowiedzi są już pokazane.',
  NO_PROPOSAL: 'Gracz nie wskazał odpowiedzi.',
  NOTHING_TO_UNDO: 'Nie ma czego cofnąć.',
  LIFELINE_USED: 'To koło ratunkowe zostało już użyte.',
  LIFELINE_DISABLED: 'To koło ratunkowe jest wyłączone w tej grze.',
  LIFELINE_ACTIVE: 'Najpierw zakończ trwające koło ratunkowe.',
  BAD_LIFELINE: 'Nieznane koło ratunkowe.',
  NOT_ACTIVE: 'To koło ratunkowe teraz nie trwa.',
  NO_REQUEST: 'Nie ma prośby o koło ratunkowe.',
  NO_PLAYER: 'Nie ma takiego uczestnika.',
  NO_WINNER: 'Nikt nie odpowiedział poprawnie – wybierz gracza ręcznie albo zadaj kolejne pytanie.',
  HOT_SEAT: 'Tego gracza nie można teraz usunąć – siedzi w fotelu.',
  NOT_CONNECTED: 'Ten uczestnik nie jest połączony.',
  BAD_NAME: 'Imię musi mieć od 1 do 20 znaków.',
  LOCKED: 'Dołączanie do gry jest zablokowane.',
  FULL: 'Gra ma już maksymalną liczbę uczestników.',
  NOT_ELIGIBLE: 'Nie bierzesz udziału w tych eliminacjach.',
  ALREADY_ANSWERED: 'Odpowiedź została już wysłana.',
  BAD_ANSWER: 'Niepoprawna odpowiedź.',
  TOO_LATE: 'Czas na odpowiedź minął.',
  NOT_ALLOWED: 'Gracz w fotelu nie głosuje.',
  NOT_FRIEND: 'To nie do Ciebie dzwoni gracz.',
  BAD_CONFIDENCE: 'Pewność musi być liczbą od 0 do 100.',
  NO_FFF: 'Zestaw nie ma pytań eliminacyjnych.',
  NO_QUESTION: 'Brak pytania.',
};

function fail(error, message) {
  return { ok: false, error, message: message || MESSAGES[error] || 'Błąd.' };
}
function ok(extra) { return { ok: true, ...(extra || {}) }; }
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const clone = (x) => JSON.parse(JSON.stringify(x));

// ---------- Konfiguracja ----------

function normalizeLadder(ladder) {
  if (ladder == null) return clone(DEFAULT_LADDER);
  if (!Array.isArray(ladder) || ladder.length < 1 || ladder.length > 20) return null;
  const out = [];
  for (const r of ladder) {
    if (!isObj(r)) return null;
    const amount = Number(r.amount);
    if (!Number.isFinite(amount) || amount < 0 || amount > 1e12) return null;
    out.push({ amount, safe: !!r.safe });
  }
  return out;
}

function num(v, def, min, max) {
  const n = Number(v);
  if (v === undefined || v === null || v === '' || !Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function normalizeSettings(input) {
  const s = isObj(input) ? input : {};
  const d = DEFAULT_SETTINGS;
  const currency = typeof s.currency === 'string' ? s.currency.trim().slice(0, 10) : d.currency;
  let lifelines = Array.isArray(s.lifelines) ? s.lifelines.filter((x) => LIFELINES.includes(x)) : d.lifelines.slice();
  lifelines = LIFELINES.filter((x) => lifelines.includes(x));
  return {
    currency,
    lifelines,
    fffSeconds: num(s.fffSeconds, d.fffSeconds, 5, 120),
    audienceSeconds: num(s.audienceSeconds, d.audienceSeconds, 5, 120),
    phoneSeconds: num(s.phoneSeconds, d.phoneSeconds, 5, 180),
    audienceLive: typeof s.audienceLive === 'boolean' ? s.audienceLive : d.audienceLive,
    revealDelayMs: num(s.revealDelayMs, d.revealDelayMs, 0, 15000),
    sounds: typeof s.sounds === 'boolean' ? s.sounds : d.sounds,
  };
}

const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

function goodAnswers(a) {
  return isObj(a) && LETTERS.every((l) => typeof a[l] === 'string' && a[l].trim() !== '');
}

// Kopia zestawu: tylko poprawne pytania, z nadanymi id.
function normalizeSet(data) {
  const src = isObj(data) ? data : {};
  const used = new Set();
  const uid = (id, prefix, i) => {
    let v = typeof id === 'string' && id && id.length <= 64 ? id : `${prefix}${i + 1}`;
    while (used.has(v)) v = `${v}_`;
    used.add(v);
    return v;
  };
  const questions = [];
  (Array.isArray(src.questions) ? src.questions : []).forEach((q, i) => {
    if (!isObj(q) || typeof q.text !== 'string' || !q.text.trim() || !goodAnswers(q.answers) || !LETTERS.includes(q.correct)) return;
    let fiftyRemove = null;
    if (Array.isArray(q.fiftyRemove) && q.fiftyRemove.length === 2 && new Set(q.fiftyRemove).size === 2
      && q.fiftyRemove.every((l) => LETTERS.includes(l) && l !== q.correct)) fiftyRemove = q.fiftyRemove.slice();
    const level = Math.min(12, Math.max(1, Math.round(Number(q.level)) || 1));
    questions.push({
      id: uid(q.id, 'q', i), level, text: str(q.text, 1000),
      answers: Object.fromEntries(LETTERS.map((l) => [l, str(q.answers[l], 500)])),
      correct: q.correct, fiftyRemove,
      note: typeof q.note === 'string' && q.note.trim() ? str(q.note, 2000) : null,
      image: typeof q.image === 'string' && q.image ? str(q.image, 2000) : null,
    });
  });
  const fffQuestions = [];
  (Array.isArray(src.fff) ? src.fff : []).forEach((q, i) => {
    if (!isObj(q) || typeof q.text !== 'string' || !q.text.trim() || !goodAnswers(q.answers)) return;
    const base = { id: uid(q.id, 'f', i), text: str(q.text, 1000), answers: Object.fromEntries(LETTERS.map((l) => [l, str(q.answers[l], 500)])) };
    if (q.type === 'single') {
      if (!LETTERS.includes(q.correct)) return;
      fffQuestions.push({ ...base, type: 'single', correct: q.correct });
    } else {
      if (fff.normalizeAnswer('order', q.order) === null) return;
      fffQuestions.push({ ...base, type: 'order', order: q.order.slice() });
    }
  });
  return { name: str(src.name, 200), questions, fffQuestions };
}

// Kwoty dla pytania na szczeblu `level` (1…n).
function winningsFor(ladder, level, answeredCorrectly) {
  const reached = answeredCorrectly ? level : level - 1;
  const current = reached > 0 ? ladder[reached - 1].amount : 0;
  let ifWrong = 0;
  for (let i = 0; i < level - 1; i++) if (ladder[i].safe) ifWrong = ladder[i].amount;
  const playingFor = ladder[Math.min(level, ladder.length) - 1].amount;
  return { current, ifWrong, playingFor };
}

// Imię: bez znaków sterujących, pojedyncze spacje, 1–20 znaków.
function cleanName(name) {
  if (typeof name !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const n = name.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();
  if (n.length < 1 || [...n].length > NAME_MAX) return null;
  return n;
}

// Procenty metodą największych reszt – suma zawsze 100 (gdy są głosy).
function percentOf(votes) {
  const counts = { A: 0, B: 0, C: 0, D: 0 };
  for (const l of Object.values(votes)) if (counts[l] !== undefined) counts[l]++;
  const total = LETTERS.reduce((s, l) => s + counts[l], 0);
  const out = { A: 0, B: 0, C: 0, D: 0 };
  if (!total) return out;
  const parts = LETTERS.map((l) => ({ l, exact: (counts[l] * 100) / total }));
  let sum = 0;
  for (const p of parts) { out[p.l] = Math.floor(p.exact); sum += out[p.l]; }
  parts.sort((a, b) => (b.exact - Math.floor(b.exact)) - (a.exact - Math.floor(a.exact)) || LETTERS.indexOf(a.l) - LETTERS.indexOf(b.l));
  for (let i = 0; sum < 100; i++, sum++) out[parts[i % 4].l]++;
  return out;
}

// ---------- Gra ----------

function initialState({ id, pin, joinUrl, qr, ladder, settings, setData, now }) {
  const set = normalizeSet(setData);
  return {
    v: STATE_VERSION,
    id: id || null, pin: pin || null, joinUrl: joinUrl || null, qr: qr || null,
    setName: set.name,
    ladder: normalizeLadder(ladder) || clone(DEFAULT_LADDER),
    settings: normalizeSettings(settings),
    questions: set.questions,
    fffQuestions: set.fffQuestions,
    phase: 'LOBBY',
    revealing: false,
    revealAt: null,
    joinLocked: false,
    players: [],
    nextPlayerNo: 1,
    kickedTokens: [],
    devices: { screen: null, seat: null },
    usedQuestions: [],
    usedFff: [],
    fff: null,
    round: null,
    history: [],
    createdAt: now,
    lastActivity: now,
  };
}

/**
 * createGame({ id, pin, joinUrl, qr, ladder, settings, setData, clock, random, onChange, onFx, state })
 *  - clock: { now(), setTimeout(fn, ms), clearTimeout(h) }
 *  - random: () => [0,1)
 *  - onChange({ important }) – po każdej zmianie stanu (important = zmiana fazy)
 *  - onFx(fx) – jednorazowe efekty { type, at, ... }
 *  - state – stan z toJSON() (odtworzenie po restarcie)
 */
function createGame(opts = {}) {
  const clock = opts.clock || { now: () => Date.now(), setTimeout: (f, ms) => setTimeout(f, ms), clearTimeout: (h) => clearTimeout(h) };
  const random = opts.random || Math.random;
  const onChange = opts.onChange || (() => {});
  const onFx = opts.onFx || (() => {});
  const now = () => clock.now();

  const s = opts.state ? clone(opts.state) : initialState({ ...opts, now: now() });
  const timers = {};
  let committedPhase = s.phase;
  let disposed = false;

  // ---------- Narzędzia ----------
  function commit() {
    s.lastActivity = now();
    const important = s.phase !== committedPhase;
    committedPhase = s.phase;
    onChange({ important });
  }
  function fx(type, data) { onFx({ type, at: now(), ...(data || {}) }); }

  function schedule(name, at, fn) {
    cancel(name);
    if (disposed) return;
    const delay = at - now();
    if (delay <= 0) { fn(); return; }
    timers[name] = clock.setTimeout(() => { delete timers[name]; if (!disposed) fn(); }, delay);
  }
  function cancel(name) {
    if (timers[name] !== undefined) { clock.clearTimeout(timers[name]); delete timers[name]; }
  }
  function cancelAll() { for (const k of Object.keys(timers)) cancel(k); }

  const pick = (arr) => arr[Math.min(arr.length - 1, Math.floor(random() * arr.length))];
  const playerById = (id) => s.players.find((p) => p.id === id) || null;
  const question = () => (s.round && s.round.questionId ? s.questions.find((q) => q.id === s.round.questionId) || null : null);
  const fffQuestion = () => (s.fff ? s.fffQuestions.find((q) => q.id === s.fff.questionId) || null : null);
  const inPhase = (...ph) => ph.includes(s.phase);
  const isHotSeat = (pid) => !!(s.round && s.round.playerId === pid && ROUND_ACTIVE.includes(s.phase));
  const letterOf = (v) => (typeof v === 'string' && LETTERS.includes(v.toUpperCase()) ? v.toUpperCase() : null);

  // Czy można zaznaczać / używać kół (4 odpowiedzi pokazane, przed blokadą).
  const canPick = () => (s.phase === 'Q_ANSWERS' && s.round.shownCount === 4) || s.phase === 'Q_SELECTED';
  const lifelineBusy = () => {
    const r = s.round;
    return !!r && ((r.audience && r.audience.status === 'voting') || (r.phone && r.phone.status === 'ringing'));
  };

  function fffEligible() {
    return s.players.filter((p) => !p.played && p.connected);
  }

  // Losowanie pytania na szczebel: nieużyte z poziomu, potem najbliższe poziomy, potem dowolne ≠ bieżące.
  function pickQuestion(level, currentId) {
    const unused = s.questions.filter((q) => !s.usedQuestions.includes(q.id) && q.id !== currentId);
    if (unused.length) {
      for (let d = 0; d <= 12; d++) {
        const lower = unused.filter((q) => q.level === level - d);
        if (lower.length) return pick(lower);
        if (d > 0) {
          const higher = unused.filter((q) => q.level === level + d);
          if (higher.length) return pick(higher);
        }
      }
      return pick(unused);
    }
    const any = s.questions.filter((q) => q.id !== currentId);
    return any.length ? pick(any) : (s.questions[0] || null);
  }

  function pickFff() {
    const list = s.fffQuestions;
    if (!list.length) return null;
    const unused = list.filter((q) => !s.usedFff.includes(q.id));
    if (unused.length) return pick(unused);
    const last = s.usedFff[s.usedFff.length - 1];
    const others = list.filter((q) => q.id !== last);
    return pick(others.length ? others : list);
  }

  function newRound(player) {
    const enabled = s.settings.lifelines;
    return {
      playerId: player.id, playerName: player.name, level: 1,
      questionId: null, questionShown: false, shownCount: 0, removed: [],
      proposal: null, selected: null, selectStack: [], locked: false,
      result: null,
      lifelines: Object.fromEntries(LIFELINES.map((l) => [l, enabled.includes(l) ? 'available' : 'disabled'])),
      request: null, audience: null, phone: null, final: null,
    };
  }

  // Zakończenie trwających kół (bez fx) – przy wymianie pytania, rezygnacji, końcu gry.
  function stopLifelines() {
    const r = s.round;
    if (!r) return;
    cancel('audience'); cancel('phone');
    if (r.audience && r.audience.status === 'voting') { r.audience.status = 'closed'; r.lifelines.audience = 'used'; }
    if (r.phone && r.phone.status !== 'done') { r.phone.status = 'done'; r.lifelines.phone = 'used'; }
  }

  function loadQuestion() {
    const r = s.round;
    stopLifelines();
    const q = pickQuestion(r.level, r.questionId);
    if (!q) return fail('NO_QUESTION');
    if (!s.usedQuestions.includes(q.id)) s.usedQuestions.push(q.id);
    Object.assign(r, {
      questionId: q.id, questionShown: false, shownCount: 0, removed: [],
      proposal: null, selected: null, selectStack: [], locked: false,
      result: null, request: null, audience: null, phone: null,
    });
    s.phase = 'Q_READY';
    return null;
  }

  function phoneAnsweredDone() {
    const p = s.round && s.round.phone;
    if (p && p.status === 'answered') p.status = 'done';
  }

  function finishRound(reason) {
    const r = s.round;
    const w = winningsFor(s.ladder, r.level, reason === 'win');
    let amount;
    if (reason === 'win') amount = s.ladder[s.ladder.length - 1].amount;
    else if (reason === 'walkAway') amount = w.current;
    else amount = w.ifWrong;
    stopLifelines();
    r.request = null;
    r.final = { amount, reason };
    const p = playerById(r.playerId);
    if (p) p.played = true;
    s.history.push({ playerId: r.playerId, name: p ? p.name : r.playerName, amount, reason, level: r.level, at: now() });
    s.phase = reason === 'win' ? 'WIN' : 'GAME_OVER';
    if (reason === 'win') fx('win', { amount });
    else if (reason === 'walkAway') fx('walkAway', { amount });
    else fx('gameOver', { amount });
  }

  // ---------- Zamknięcia sterowane czasem ----------
  function closeFff() {
    cancel('fff');
    const q = fffQuestion();
    const res = fff.rank(q, s.fff.answers, s.players);
    Object.assign(s.fff, { closed: true, results: res.results, winnerId: res.winnerId, tie: res.tie });
    s.phase = 'FFF_RESULTS';
    fx('fffResults');
  }

  function finishReveal() {
    cancel('reveal');
    const r = s.round;
    const q = question();
    s.revealing = false;
    s.revealAt = null;
    const good = r.selected === q.correct;
    r.result = { ok: good, correct: q.correct, note: q.note || null };
    s.phase = 'Q_REVEAL';
    fx('reveal', { ok: good, correct: q.correct });
  }

  function closeAudience() {
    const r = s.round;
    cancel('audience');
    if (!r || !r.audience || r.audience.status !== 'voting') return;
    r.audience.status = 'closed';
    r.lifelines.audience = 'used';
    fx('audienceClosed');
  }

  function endPhone() {
    const r = s.round;
    cancel('phone');
    if (!r || !r.phone || r.phone.status === 'done') return;
    r.phone.status = 'done';
    r.lifelines.phone = 'used';
  }

  // Głosujący: nie gracz w fotelu; liczymy połączonych i tych, którzy już zagłosowali.
  function audienceCounts() {
    const r = s.round;
    const votes = r.audience ? r.audience.votes : {};
    let voted = 0;
    let eligible = 0;
    let waiting = 0;
    for (const p of s.players) {
      if (p.id === r.playerId) continue;
      const v = !!votes[p.id];
      if (v) voted++;
      if (v || p.connected) eligible++;
      if (!v && p.connected) waiting++;
    }
    return { voted, eligible, waiting };
  }

  function checkAutoClose() {
    if (s.phase === 'FFF_QUESTION' && s.fff && !s.fff.closed) {
      const el = fffEligible();
      if (el.length && el.every((p) => s.fff.answers[p.id])) closeFff();
    }
    const r = s.round;
    if (r && r.audience && r.audience.status === 'voting' && Q_PHASES.includes(s.phase)) {
      const c = audienceCounts();
      if (c.eligible > 0 && c.waiting === 0) closeAudience();
    }
  }

  function armTimers() {
    if (s.phase === 'FFF_QUESTION' && s.fff && !s.fff.closed) {
      schedule('fff', s.fff.deadline + FFF_GRACE_MS, () => { closeFff(); commit(); });
    }
    if (s.revealing && s.revealAt) schedule('reveal', s.revealAt, () => { finishReveal(); commit(); });
    const r = s.round;
    if (r && Q_PHASES.includes(s.phase)) {
      if (r.audience && r.audience.status === 'voting') schedule('audience', r.audience.deadline, () => { closeAudience(); commit(); });
      if (r.phone && r.phone.status === 'ringing') schedule('phone', r.phone.deadline, () => { endPhone(); commit(); });
    }
  }

  // ---------- Akcje prowadzącego ----------
  const HOST = {
    lockJoin(a) {
      if (typeof a.locked !== 'boolean') return fail('BAD_REQUEST');
      s.joinLocked = a.locked;
      return null;
    },

    kick(a) {
      const p = playerById(a.playerId);
      if (!p) return fail('NO_PLAYER');
      if (isHotSeat(p.id)) return fail('HOT_SEAT');
      s.players = s.players.filter((x) => x !== p);
      if (p.tokenHash) s.kickedTokens.push(p.tokenHash);
      if (s.kickedTokens.length > 1000) s.kickedTokens.splice(0, s.kickedTokens.length - 1000);
      if (s.fff && !s.fff.closed) delete s.fff.answers[p.id];
      const r = s.round;
      if (r && r.audience && r.audience.status === 'voting') delete r.audience.votes[p.id];
      if (r && r.phone && r.phone.friendId === p.id && r.phone.status === 'ringing') endPhone();
      checkAutoClose();
      return ok({ kickedPlayerId: p.id });
    },

    rename(a) {
      const p = playerById(a.playerId);
      if (!p) return fail('NO_PLAYER');
      const n = cleanName(a.name);
      if (!n) return fail('BAD_NAME');
      p.name = uniqueName(n, p.id);
      if (s.round && s.round.playerId === p.id) s.round.playerName = p.name;
      if (s.round && s.round.phone && s.round.phone.friendId === p.id) s.round.phone.friendName = p.name;
      return null;
    },

    startFff() {
      if (!inPhase('LOBBY', 'FFF_RESULTS', 'GAME_OVER', 'WIN')) return fail('WRONG_PHASE');
      const q = pickFff();
      if (!q) return fail('NO_FFF');
      if (!s.usedFff.includes(q.id)) s.usedFff.push(q.id); else { s.usedFff = s.usedFff.filter((x) => x !== q.id); s.usedFff.push(q.id); }
      const t0 = now();
      s.round = null;
      s.fff = { questionId: q.id, t0, deadline: t0 + s.settings.fffSeconds * 1000, answers: {}, closed: false, results: null, winnerId: null, tie: false };
      s.phase = 'FFF_QUESTION';
      fx('fffStart');
      schedule('fff', s.fff.deadline + FFF_GRACE_MS, () => { closeFff(); commit(); });
      return null;
    },

    closeFff() {
      if (!inPhase('FFF_QUESTION')) return fail('WRONG_PHASE');
      closeFff();
      return null;
    },

    confirmWinner(a) {
      if (!inPhase('FFF_RESULTS')) return fail('WRONG_PHASE');
      const pid = a.playerId != null ? a.playerId : s.fff.winnerId;
      if (pid == null) return fail('NO_WINNER');
      const p = playerById(pid);
      if (!p) return fail('NO_PLAYER');
      s.round = newRound(p);
      s.phase = 'INTRO_PLAYER';
      fx('winner', { name: p.name, playerId: p.id });
      return null;
    },

    assignPlayer(a) {
      if (!inPhase('LOBBY', 'FFF_RESULTS', 'GAME_OVER', 'WIN')) return fail('WRONG_PHASE');
      const p = playerById(a.playerId);
      if (!p) return fail('NO_PLAYER');
      cancel('fff');
      s.fff = null;
      s.round = newRound(p);
      s.phase = 'INTRO_PLAYER';
      fx('winner', { name: p.name, playerId: p.id });
      return null;
    },

    startRound() {
      if (!inPhase('INTRO_PLAYER')) return fail('WRONG_PHASE');
      s.fff = null;
      return loadQuestion();
    },

    showQuestion() {
      if (!inPhase('Q_READY')) return fail('WRONG_PHASE');
      s.round.questionShown = true;
      s.phase = 'Q_SHOWN';
      fx('questionShown');
      return null;
    },

    showAnswer() {
      const r = s.round;
      if (!(s.phase === 'Q_SHOWN' || (s.phase === 'Q_ANSWERS' && r.shownCount < 4))) return fail(s.phase === 'Q_ANSWERS' ? 'ALREADY_SHOWN' : 'WRONG_PHASE');
      const letter = LETTERS[r.shownCount];
      r.shownCount++;
      s.phase = 'Q_ANSWERS';
      fx('answerShown', { letter });
      return null;
    },

    showAllAnswers() {
      const r = s.round;
      if (!(s.phase === 'Q_SHOWN' || (s.phase === 'Q_ANSWERS' && r.shownCount < 4))) return fail(s.phase === 'Q_ANSWERS' ? 'ALREADY_SHOWN' : 'WRONG_PHASE');
      const letters = LETTERS.slice(r.shownCount);
      r.shownCount = 4;
      s.phase = 'Q_ANSWERS';
      fx('answerShown', { letter: 'D', letters });
      return null;
    },

    select(a) {
      if (!canPick()) return fail('WRONG_PHASE');
      const letter = letterOf(a.letter);
      if (!letter) return fail('BAD_LETTER');
      return selectLetter(letter);
    },

    acceptProposal() {
      if (!canPick()) return fail('WRONG_PHASE');
      if (!s.round.proposal) return fail('NO_PROPOSAL');
      return selectLetter(s.round.proposal);
    },

    lock() {
      if (!inPhase('Q_SELECTED')) return fail('WRONG_PHASE');
      if (lifelineBusy()) return fail('LIFELINE_ACTIVE');
      const r = s.round;
      phoneAnsweredDone();
      r.locked = true;
      r.request = null;
      s.phase = 'Q_LOCKED';
      fx('locked', { letter: r.selected });
      return null;
    },

    reveal() {
      if (!inPhase('Q_LOCKED')) return fail('WRONG_PHASE');
      s.revealing = true;
      s.revealAt = now() + s.settings.revealDelayMs;
      fx('revealing');
      schedule('reveal', s.revealAt, () => { finishReveal(); commit(); });
      return null;
    },

    next() {
      if (!inPhase('Q_REVEAL')) return fail('WRONG_PHASE');
      const r = s.round;
      if (!r.result.ok) { finishRound('wrong'); return null; }
      if (r.level >= s.ladder.length) { finishRound('win'); return null; }
      r.level++;
      return loadQuestion();
    },

    walkAway() {
      if (!inPhase(...BEFORE_LOCK)) return fail('WRONG_PHASE');
      const q = question();
      s.round.result = { ok: null, correct: q.correct, note: q.note || null };
      finishRound('walkAway');
      return null;
    },

    replaceQuestion() {
      if (!inPhase(...BEFORE_LOCK)) return fail('WRONG_PHASE');
      return loadQuestion();
    },

    undo() {
      const r = s.round;
      if (s.phase === 'Q_LOCKED') {
        r.locked = false;
        s.phase = 'Q_SELECTED';
        return null;
      }
      if (s.phase === 'Q_SELECTED') {
        r.selectStack.pop();
        const prev = r.selectStack.length ? r.selectStack[r.selectStack.length - 1] : null;
        r.selected = prev;
        if (!prev) s.phase = 'Q_ANSWERS';
        return null;
      }
      return fail('NOTHING_TO_UNDO');
    },

    fifty() {
      const e = lifelineCheck('fifty');
      if (e) return e;
      const r = s.round;
      const q = question();
      phoneAnsweredDone();
      let removed = q.fiftyRemove;
      if (!removed) {
        const wrong = LETTERS.filter((l) => l !== q.correct);
        const keep = pick(wrong); // jedna błędna zostaje
        removed = wrong.filter((l) => l !== keep);
      }
      r.removed = LETTERS.filter((l) => removed.includes(l));
      r.lifelines.fifty = 'used';
      if (r.request === 'fifty') r.request = null;
      if (r.proposal && r.removed.includes(r.proposal)) r.proposal = null;
      r.selectStack = r.selectStack.filter((l) => !r.removed.includes(l));
      if (r.selected && r.removed.includes(r.selected)) {
        r.selected = r.selectStack.length ? r.selectStack[r.selectStack.length - 1] : null;
        if (!r.selected) s.phase = 'Q_ANSWERS';
      }
      fx('fifty', { removed: r.removed.slice() });
      return null;
    },

    audienceStart() {
      const e = lifelineCheck('audience');
      if (e) return e;
      const r = s.round;
      phoneAnsweredDone();
      r.audience = { status: 'voting', deadline: now() + s.settings.audienceSeconds * 1000, votes: {} };
      r.lifelines.audience = 'active';
      if (r.request === 'audience') r.request = null;
      fx('audienceStart');
      schedule('audience', r.audience.deadline, () => { closeAudience(); commit(); });
      return null;
    },

    audienceClose() {
      const r = s.round;
      if (!r || !Q_PHASES.includes(s.phase) || !r.audience || r.audience.status !== 'voting') return fail('NOT_ACTIVE');
      closeAudience();
      return null;
    },

    phoneStart(a) {
      const e = lifelineCheck('phone');
      if (e) return e;
      const r = s.round;
      let friend = null;
      if (a.friendId != null) {
        friend = playerById(a.friendId);
        if (!friend || friend.id === r.playerId) return fail('NO_PLAYER');
        if (!friend.connected) return fail('NOT_CONNECTED');
      }
      phoneAnsweredDone();
      r.phone = {
        status: 'ringing', friendId: friend ? friend.id : null, friendName: friend ? friend.name : null,
        deadline: now() + s.settings.phoneSeconds * 1000, answer: null,
      };
      r.lifelines.phone = 'active';
      if (r.request === 'phone') r.request = null;
      fx('phoneStart', { friendName: friend ? friend.name : null });
      schedule('phone', r.phone.deadline, () => { endPhone(); commit(); });
      return null;
    },

    phoneEnd() {
      const r = s.round;
      if (!r || !Q_PHASES.includes(s.phase) || !r.phone || r.phone.status === 'done') return fail('NOT_ACTIVE');
      endPhone();
      return null;
    },

    denyRequest() {
      const r = s.round;
      if (!r || !ROUND_ACTIVE.includes(s.phase) || !r.request) return fail('NO_REQUEST');
      r.request = null;
      return null;
    },

    toLobby() {
      if (!inPhase('GAME_OVER', 'WIN', 'FFF_RESULTS')) return fail('WRONG_PHASE');
      s.round = null;
      s.fff = null;
      s.phase = 'LOBBY';
      return null;
    },

    endGame() {
      endNow();
      return null;
    },
  };

  function lifelineCheck(type) {
    if (!canPick()) return fail('WRONG_PHASE');
    const st = s.round.lifelines[type];
    if (st === 'disabled') return fail('LIFELINE_DISABLED');
    if (st !== 'available') return fail('LIFELINE_USED');
    if (lifelineBusy()) return fail('LIFELINE_ACTIVE');
    return null;
  }

  function selectLetter(letter) {
    const r = s.round;
    if (r.removed.includes(letter)) return fail('INVALID');
    phoneAnsweredDone();
    if (r.selected !== letter) r.selectStack.push(letter);
    if (r.selectStack.length > 50) r.selectStack.splice(0, r.selectStack.length - 50);
    r.selected = letter;
    r.request = null;
    s.phase = 'Q_SELECTED';
    fx('selected', { letter });
    return null;
  }

  function uniqueName(name, selfId) {
    const taken = new Set(s.players.filter((p) => p.id !== selfId).map((p) => p.name.toLocaleLowerCase('pl')));
    if (!taken.has(name.toLocaleLowerCase('pl'))) return name;
    for (let i = 2; ; i++) {
      const cand = `${name} (${i})`;
      if (!taken.has(cand.toLocaleLowerCase('pl'))) return cand;
    }
  }

  function endNow() {
    cancelAll();
    stopLifelines();
    s.revealing = false;
    s.revealAt = null;
    s.phase = 'ENDED';
  }

  // ---------- Publiczne API ----------
  function host(action) {
    if (!isObj(action) || typeof action.type !== 'string') return fail('BAD_REQUEST');
    if (s.phase === 'ENDED') return fail('GAME_ENDED');
    const fn = Object.prototype.hasOwnProperty.call(HOST, action.type) ? HOST[action.type] : null;
    if (!fn) return fail('UNKNOWN_ACTION');
    if (s.revealing && action.type !== 'endGame') return fail('REVEALING');
    const r = fn(action);
    if (r && r.ok === false) return r;
    commit();
    return r || ok();
  }

  // Wspólna obsługa akcji spoza panelu prowadzącego.
  function act(fn) {
    if (s.phase === 'ENDED') return fail('GAME_ENDED');
    if (s.revealing) return fail('REVEALING');
    const r = fn();
    if (r && r.ok === false) return r;
    commit();
    return r || ok();
  }

  function seatPropose(letterIn) {
    return act(() => {
      const r = s.round;
      if (!canPick()) return fail('WRONG_PHASE');
      const letter = letterOf(letterIn);
      if (!letter) return fail('BAD_LETTER');
      if (r.removed.includes(letter)) return fail('INVALID');
      r.proposal = letter;
      fx('proposal', { letter });
      return null;
    });
  }

  function seatLifeline(type) {
    return act(() => {
      if (!LIFELINES.includes(type)) return fail('BAD_LIFELINE');
      if (!inPhase('Q_SHOWN', 'Q_ANSWERS', 'Q_SELECTED')) return fail('WRONG_PHASE');
      const st = s.round.lifelines[type];
      if (st === 'disabled') return fail('LIFELINE_DISABLED');
      if (st !== 'available') return fail('LIFELINE_USED');
      s.round.request = type;
      fx('lifelineRequest', { lifeline: type }); // pole `type` zajęte przez typ fx
      return null;
    });
  }

  function playFff(playerId, answer, receivedAt) {
    return act(() => {
      if (s.phase !== 'FFF_QUESTION' || !s.fff || s.fff.closed) return fail('WRONG_PHASE');
      const p = playerById(playerId);
      if (!p) return fail('NO_PLAYER');
      if (p.played) return fail('NOT_ELIGIBLE');
      if (s.fff.answers[p.id]) return fail('ALREADY_ANSWERED');
      const q = fffQuestion();
      const norm = fff.normalizeAnswer(q.type, answer);
      if (norm === null) return fail('BAD_ANSWER');
      const at = typeof receivedAt === 'number' ? receivedAt : now();
      const timeMs = fff.answerTime(at, s.fff.t0, p.rtt);
      if (timeMs > s.settings.fffSeconds * 1000) return fail('TOO_LATE');
      s.fff.answers[p.id] = { answer: norm, receivedAt: at, timeMs };
      fx('fffAnswer', { count: Object.keys(s.fff.answers).length });
      checkAutoClose();
      return null;
    });
  }

  function playVote(playerId, letterIn) {
    return act(() => {
      const r = s.round;
      if (!r || !Q_PHASES.includes(s.phase) || !r.audience || r.audience.status !== 'voting') return fail('NOT_ACTIVE', 'Głosowanie teraz nie trwa.');
      const p = playerById(playerId);
      if (!p) return fail('NO_PLAYER');
      if (p.id === r.playerId) return fail('NOT_ALLOWED');
      const letter = letterOf(letterIn);
      if (!letter) return fail('BAD_LETTER');
      if (r.removed.includes(letter)) return fail('INVALID');
      r.audience.votes[p.id] = letter;
      checkAutoClose();
      return null;
    });
  }

  function playPhone(playerId, letterIn, confidence) {
    return act(() => {
      const r = s.round;
      if (!r || !Q_PHASES.includes(s.phase) || !r.phone || r.phone.status !== 'ringing') return fail('NOT_ACTIVE', 'Telefon teraz nie dzwoni.');
      if (!r.phone.friendId || r.phone.friendId !== playerId) return fail('NOT_FRIEND');
      const letter = letterOf(letterIn);
      if (!letter) return fail('BAD_LETTER');
      const c = Number(confidence);
      if (typeof confidence !== 'number' || !Number.isFinite(c) || c < 0 || c > 100) return fail('BAD_CONFIDENCE');
      cancel('phone');
      r.phone.answer = { letter, confidence: Math.round(c) };
      r.phone.status = 'answered';
      r.lifelines.phone = 'used';
      fx('phoneAnswered');
      return null;
    });
  }

  function addPlayer(name, tokenHash) {
    if (s.phase === 'ENDED') return fail('GAME_ENDED');
    if (s.joinLocked) return fail('LOCKED');
    if (s.players.length >= MAX_PLAYERS) return fail('FULL');
    const n = cleanName(name);
    if (!n) return fail('BAD_NAME');
    const player = {
      id: `p${s.nextPlayerNo++}`, name: uniqueName(n, null), tokenHash: tokenHash || null,
      connected: true, played: false, joinedAt: now(), rtt: [],
    };
    s.players.push(player);
    fx('joined', { name: player.name });
    commit();
    return ok({ player });
  }

  function setPlayerConnected(playerId, connected) {
    const p = playerById(playerId);
    if (!p || p.connected === !!connected) return;
    p.connected = !!connected;
    // Tylko rozłączenie może „domknąć” głosowanie/eliminacje (powrót po restarcie – nie).
    if (!p.connected && s.phase !== 'ENDED' && !s.revealing) checkAutoClose();
    commit();
  }

  // Pomiar RTT – bez onChange (nie zmienia widocznego stanu).
  function addRtt(playerId, ms) {
    const p = playerById(playerId);
    if (!p || typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0 || ms > 60000) return;
    p.rtt.push(Math.round(ms));
    if (p.rtt.length > fff.RTT_SAMPLES) p.rtt.splice(0, p.rtt.length - fff.RTT_SAMPLES);
  }

  function setDevice(role, tokenHash) {
    if (role !== 'screen' && role !== 'seat') return fail('BAD_REQUEST');
    const prev = s.devices[role];
    s.devices[role] = tokenHash ? { tokenHash, connected: false } : null;
    commit();
    return ok({ previousTokenHash: prev ? prev.tokenHash : null });
  }

  function setDeviceConnected(role, connected) {
    const d = s.devices[role];
    if (!d || d.connected === !!connected) return;
    d.connected = !!connected;
    commit();
  }

  // Po restarcie nikt nie jest połączony, dopóki nie wróci.
  if (opts.state) {
    for (const p of s.players) p.connected = false;
    for (const role of ['screen', 'seat']) if (s.devices[role]) s.devices[role].connected = false;
    armTimers();
  }

  return {
    get state() { return s; },
    get phase() { return s.phase; },
    toJSON() { return clone(s); },
    host,
    seatPropose,
    seatLifeline,
    playFff,
    playVote,
    playPhone,
    addPlayer,
    setPlayerConnected,
    addRtt,
    setDevice,
    setDeviceConnected,
    playerById,
    playerByTokenHash: (hash) => (hash ? s.players.find((p) => p.tokenHash === hash) || null : null),
    isKickedToken: (hash) => !!hash && s.kickedTokens.includes(hash),
    deviceRoleByTokenHash(hash) {
      if (!hash) return null;
      for (const role of ['screen', 'seat']) if (s.devices[role] && s.devices[role].tokenHash === hash) return role;
      return null;
    },
    setJoinInfo(joinUrl, qr) { s.joinUrl = joinUrl; s.qr = qr; },
    // Zakończenie z zewnątrz (games.end) – jak endGame.
    forceEnd() {
      if (s.phase === 'ENDED') return;
      endNow();
      commit();
    },
    dispose() { disposed = true; cancelAll(); },
  };
}

function fromJSON(state, deps = {}) {
  if (!isObj(state) || state.v !== STATE_VERSION) throw new Error('Nieznany format stanu gry.');
  return createGame({ ...deps, state });
}

module.exports = {
  createGame,
  fromJSON,
  normalizeLadder,
  normalizeSettings,
  normalizeSet,
  winningsFor,
  percentOf,
  cleanName,
  DEFAULT_LADDER,
  DEFAULT_SETTINGS,
  LETTERS,
  LIFELINES,
  Q_PHASES,
  ROUND_ACTIVE,
  ROUND_PHASES,
  FFF_PHASES,
  MESSAGES,
  FFF_GRACE_MS,
};
