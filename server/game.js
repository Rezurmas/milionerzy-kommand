'use strict';
// Czysta maszyna stanów jednej gry (docs/techniczne/PROTOKOL.md, rozdz. 4.5 i 10).
// Bez sieci i bazy: zegar, timery i losowanie są wstrzykiwane, stan jest zwykłym obiektem JSON.
const fff = require('./fff');
const rules = require('./rules');

const { LETTERS, LIFELINES, LIMITS, DEFAULT_LADDER, DEFAULT_SETTINGS, SETTING_RANGES, BOOL_SETTINGS,
  LADDER_MIN, LADDER_MAX, AMOUNT_MIN, AMOUNT_MAX, CURRENCY_MAX, PLAYER_NAME_MAX, MAX_PLAYERS,
  LEVEL_MIN, LEVEL_MAX, levelForRung, winningsFor, suspenseMs } = rules;

const Q_PHASES = ['Q_READY', 'Q_SHOWN', 'Q_ANSWERS', 'Q_SELECTED', 'Q_LOCKED', 'Q_REVEAL'];
const ROUND_ACTIVE = ['INTRO_PLAYER', ...Q_PHASES];
const ROUND_PHASES = [...ROUND_ACTIVE, 'GAME_OVER', 'WIN'];
const FFF_PHASES = ['FFF_QUESTION', 'FFF_RESULTS', 'INTRO_PLAYER'];
const BEFORE_LOCK = ['Q_READY', 'Q_SHOWN', 'Q_ANSWERS', 'Q_SELECTED'];
const FFF_GRACE_MIN_MS = 500;   // zapas na odpowiedzi „w drodze” po upływie czasu eliminacji
const TIE_DRAW_MS = 2800; // czas ruletki remisu na projektorze
const FFF_GRACE_MAX_MS = 1500;
const RESTORE_FFF_MIN_MS = 5000; // po restarcie eliminacje nie zamykają się wcześniej
const TIP_POINTS_PER_LEVEL = 10;
const STATE_VERSION = 2;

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
  NO_TIE: 'Nie ma remisu do rozstrzygnięcia.',
  HOT_SEAT: 'Tego gracza nie można teraz usunąć – siedzi w fotelu.',
  NOT_CONNECTED: 'Ten uczestnik nie jest połączony.',
  BAD_NAME: 'Imię musi mieć od 1 do 20 znaków.',
  LOCKED: 'Dołączanie do gry jest zablokowane.',
  FULL: 'Gra ma już maksymalną liczbę uczestników.',
  NOT_ELIGIBLE: 'Nie bierzesz udziału w tych eliminacjach.',
  ALREADY_ANSWERED: 'Odpowiedź została już wysłana.',
  BAD_ANSWER: 'Niepoprawna odpowiedź.',
  TOO_LATE: 'Odpowiedź dotarła po czasie.',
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
const copyLadder = () => DEFAULT_LADDER.map((r) => ({ amount: r.amount, safe: r.safe }));

// ---------- Konfiguracja ----------

// Drabinka jak w setformat.validateGameConfig: 3–20 szczebli, kwoty całkowite 1–1e9, rosnące.
function normalizeLadder(ladder) {
  if (ladder == null) return copyLadder();
  if (!Array.isArray(ladder) || ladder.length < LADDER_MIN || ladder.length > LADDER_MAX) return null;
  const out = [];
  for (const r of ladder) {
    if (!isObj(r)) return null;
    const amount = Number(r.amount);
    if (!Number.isInteger(amount) || amount < AMOUNT_MIN || amount > AMOUNT_MAX) return null;
    if (out.length && amount <= out[out.length - 1].amount) return null;
    out.push({ amount, safe: r.safe === true });
  }
  return out;
}

function num(v, def, min, max) {
  const n = Number(v);
  if (v === undefined || v === null || v === '' || typeof v === 'boolean' || !Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.round(n)));
}

// Ustawienia: wartości domyślne + przycięcie do zakresów z rules.js (bez błędów – walidację robi setformat).
function normalizeSettings(input) {
  const s = isObj(input) ? input : {};
  const d = DEFAULT_SETTINGS;
  const out = {};
  out.currency = typeof s.currency === 'string' ? s.currency.trim().slice(0, CURRENCY_MAX) : d.currency;
  const ll = Array.isArray(s.lifelines) ? s.lifelines : d.lifelines;
  out.lifelines = LIFELINES.filter((x) => ll.includes(x));
  for (const [key, [min, max]] of Object.entries(SETTING_RANGES)) out[key] = num(s[key], d[key], min, max);
  for (const key of BOOL_SETTINGS) out[key] = typeof s[key] === 'boolean' ? s[key] : d[key];
  return out;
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
  const answersOf = (a) => Object.fromEntries(LETTERS.map((l) => [l, str(a[l], LIMITS.answer)]));
  const questions = [];
  (Array.isArray(src.questions) ? src.questions : []).forEach((q, i) => {
    if (!isObj(q) || typeof q.text !== 'string' || !q.text.trim() || !goodAnswers(q.answers) || !LETTERS.includes(q.correct)) return;
    let fiftyRemove = null;
    if (Array.isArray(q.fiftyRemove) && q.fiftyRemove.length === 2 && new Set(q.fiftyRemove).size === 2
      && q.fiftyRemove.every((l) => LETTERS.includes(l) && l !== q.correct)) fiftyRemove = q.fiftyRemove.slice();
    const level = Math.min(LEVEL_MAX, Math.max(LEVEL_MIN, Math.round(Number(q.level)) || LEVEL_MIN));
    questions.push({
      id: uid(q.id, 'q', i), level, text: str(q.text, LIMITS.question),
      answers: answersOf(q.answers),
      correct: q.correct, fiftyRemove,
      note: typeof q.note === 'string' && q.note.trim() ? str(q.note, LIMITS.note) : null,
      image: typeof q.image === 'string' && q.image ? str(q.image, LIMITS.image) : null,
    });
  });
  const fffQuestions = [];
  (Array.isArray(src.fff) ? src.fff : []).forEach((q, i) => {
    if (!isObj(q) || typeof q.text !== 'string' || !q.text.trim() || !goodAnswers(q.answers)) return;
    const base = { id: uid(q.id, 'f', i), text: str(q.text, LIMITS.question), answers: answersOf(q.answers) };
    if (q.type === 'single') {
      if (!LETTERS.includes(q.correct)) return;
      fffQuestions.push({ ...base, type: 'single', correct: q.correct });
    } else {
      if (fff.normalizeAnswer('order', q.order) === null) return;
      fffQuestions.push({ ...base, type: 'order', order: q.order.slice() });
    }
  });
  return { name: str(src.name, LIMITS.name), questions, fffQuestions };
}

// ---------- Imiona ----------

// Znaki niewidoczne: sterujące, formatujące (\p{Cf}) i „puste” litery.
const INVISIBLE = new RegExp('[\\p{Cc}\\p{Cf}' + String.fromCharCode(0x3164, 0x115f, 0x1160, 0xffa0, 0x2800) + ']', 'gu');
const HAS_ALNUM = /[\p{L}\p{N}]/u;
// Rdzenie wulgaryzmów po normalizacji (małe litery, bez polskich znaków, cyfry→litery, bez powtórzeń).
const BANNED = [
  'kurw', 'kurew', 'chuj', 'huj', 'jeb', 'pierd', 'pizd', 'cipa', 'cipk', 'dupa', 'dupe', 'dupy', 'dupk', 'dupsk',
  'kutas', 'fiut', 'szmat', 'dziwk', 'cwel', 'pedal', 'pedzi', 'ciota', 'debil', 'kretyn', 'idiot', 'gowno',
  'sraj', 'sral', 'srac', 'zesra', 'penis', 'wagin', 'cyck', 'ruchac', 'ruchan', 'obciag', 'spierdal',
  'fuck', 'fuk', 'shit', 'bitch', 'dick', 'cunt', 'porn', 'nigg', 'hitler', 'sex', 'seks',
];
// Krótkie rdzenie, które często są częścią zwykłych imion i nazwisk (Sexton, Ahuja, Jebsen, Dickens):
// sprawdzane tylko jako całe słowo.
const WHOLE_WORD = new Set(['jeb', 'huj', 'dick', 'sex', 'seks', 'fuk', 'cipa', 'porn']);
const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b', '@': 'a', $: 's', '!': 'i', '*': 'u' };

function normalizeForFilter(name) {
  // NFKC: znaki pełnej szerokości (ｋｕｒｗａ) → zwykłe litery
  let t = name.normalize('NFKC').toLowerCase().replace(/ł/g, 'l').normalize('NFD').replace(/\p{M}/gu, '');
  t = t.replace(/[0-9@$!*]/g, (c) => LEET[c] || '');
  t = t.replace(/[^a-z]/g, '');
  return t.replace(/(.)\1+/g, '$1');
}

// Słowo = rdzeń + typowa polska końcówka (jebac, jebany, cipka) – ale nie Jebsen, Sexton, Ahuja.
const WORD_SUFFIX = '(a|ac|any|ana|ane|ani|ie|nij|nac|ka|ki|ko|ek|y|i|o|u|em)?';
const WHOLE_RE = new Map([...WHOLE_WORD].map((w) => [w, new RegExp('^' + w + WORD_SUFFIX + '$')]));

function matchesBanned(t, words) {
  return BANNED.some((w) => (WHOLE_WORD.has(w) ? words.some((x) => WHOLE_RE.get(w).test(x)) : t.includes(w)));
}

function isProfane(name) {
  const words = name.split(/[\s._\-]+/).map(normalizeForFilter).filter(Boolean);
  const t = normalizeForFilter(name);
  if (matchesBanned(t, words)) return true;
  // „hvj”, „kvrwa” – v udające u
  const tv = t.replace(/v/g, 'u');
  return tv !== t && matchesBanned(tv, words.map((w) => w.replace(/v/g, 'u')));
}

// Imię → { ok, name } albo błąd BAD_NAME.
function checkName(name) {
  if (typeof name !== 'string') return fail('BAD_NAME');
  const n = name.replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
  if (n.length < 1 || [...n].length > PLAYER_NAME_MAX) return fail('BAD_NAME');
  if (!HAS_ALNUM.test(n)) return fail('BAD_NAME', 'Imię musi zawierać literę lub cyfrę.');
  if (isProfane(n)) return fail('BAD_NAME', 'Wybierz inne imię.');
  return ok({ name: n });
}

// Zgodność wstecz: samo oczyszczone imię albo null.
function cleanName(name) {
  const r = checkName(name);
  return r.ok ? r.name : null;
}

// Procenty metodą największych reszt – suma zawsze 100 (gdy są głosy).
function percentOf(votes) {
  const counts = { A: 0, B: 0, C: 0, D: 0 };
  for (const l of Object.values(votes || {})) if (counts[l] !== undefined) counts[l]++;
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

const newTipStats = () => ({ points: 0, hits: 0, streak: 0, bestStreak: 0 });
const newTips = () => ({ open: false, closed: false, votes: {} });

// ---------- Stan ----------

function initialState({ id, pin, joinUrl, qr, ladder, settings, setData, now }) {
  const set = normalizeSet(setData);
  return {
    v: STATE_VERSION,
    id: id || null, pin: pin || null, joinUrl: joinUrl || null, qr: qr || null,
    setName: set.name,
    ladder: normalizeLadder(ladder) || copyLadder(),
    settings: normalizeSettings(settings),
    questions: set.questions,
    fffQuestions: set.fffQuestions,
    phase: 'LOBBY',
    revealing: false,
    revealAt: null,
    joinLocked: false,
    showRules: false,
    players: [],
    nextPlayerNo: 1,
    kickedTokens: [],
    devices: { screen: null, seat: null },
    usedQuestions: [],
    revealedQuestions: [],
    usedFff: [],
    revealedFff: [],
    fff: null,
    round: null,
    history: [],
    createdAt: now,
    lastActivity: now,
  };
}

// Stan z wersji 1 (przed E7) → wersja 2: nowe pola z wartościami domyślnymi.
function upgradeState(st) {
  const s = clone(st);
  if (s.v === 1) {
    s.settings = normalizeSettings(s.settings);
    s.showRules = false;
    s.revealedQuestions = [];
    s.revealedFff = [];
    for (const p of s.players || []) { p.noDevice = !!p.noDevice; if (!p.tip) p.tip = newTipStats(); }
    if (s.fff) {
      if (!s.fff.closeAt) s.fff.closeAt = s.fff.deadline + FFF_GRACE_MIN_MS;
      if (!Array.isArray(s.fff.tieCandidates)) s.fff.tieCandidates = [];
      if (s.fff.revealAt === undefined) s.fff.revealAt = null;
    }
    if (s.round) {
      if (!s.round.tips) s.round.tips = { open: false, closed: true, votes: {} };
      s.round.questionRepeated = !!s.round.questionRepeated;
    }
    s.v = 2;
  }
  return s;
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

  const s = opts.state ? upgradeState(opts.state) : initialState({ ...opts, now: now() });
  const timers = {};
  let committedPhase = s.phase;
  let disposed = false;
  let fffNoCloseBefore = 0; // po restarcie: eliminacje nie zamykają się przed tą chwilą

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

  // Uprawnieni do eliminacji: z telefonem, połączeni, jeszcze nie grali.
  const fffEligible = () => s.players.filter((p) => !p.played && p.connected && !p.noDevice);

  // Najbliższy poziom do docelowego: najpierw równy, potem niższy/wyższy o 1, dalej…
  function nearest(list, target) {
    for (let d = 0; d <= LEVEL_MAX; d++) {
      const lower = list.filter((q) => q.level === target - d);
      if (lower.length) return pick(lower);
      if (d > 0) {
        const higher = list.filter((q) => q.level === target + d);
        if (higher.length) return pick(higher);
      }
    }
    return pick(list);
  }

  // Pula pytań: nieużyte → użyte, ale nieodkryte (np. wymienione) → odkryte (powtórka, ostrzeżenie dla hosta).
  function pickQuestion(rung, currentId) {
    const target = levelForRung(rung, s.ladder.length);
    const pool = s.questions.filter((q) => q.id !== currentId);
    const used = new Set(s.usedQuestions);
    const revealed = new Set(s.revealedQuestions);
    const tiers = [
      [pool.filter((q) => !used.has(q.id)), false],
      [pool.filter((q) => used.has(q.id) && !revealed.has(q.id)), false],
      [pool.filter((q) => revealed.has(q.id)), true],
    ];
    for (const [list, repeated] of tiers) if (list.length) return { q: nearest(list, target), repeated };
    const only = s.questions[0] || null;
    return { q: only, repeated: !!only && revealed.has(only.id) };
  }

  // Eliminacje: nieużyte → bez pokazanych wyników → pokazane (nie ostatnie).
  function pickFff() {
    const list = s.fffQuestions;
    if (!list.length) return null;
    const used = new Set(s.usedFff);
    const revealed = new Set(s.revealedFff);
    const unused = list.filter((q) => !used.has(q.id));
    if (unused.length) return pick(unused);
    const hidden = list.filter((q) => !revealed.has(q.id));
    if (hidden.length) return pick(hidden);
    const last = s.usedFff[s.usedFff.length - 1];
    const others = list.filter((q) => q.id !== last);
    return pick(others.length ? others : list);
  }

  function newRound(player) {
    const enabled = s.settings.lifelines;
    return {
      playerId: player.id, playerName: player.name, level: 1,
      questionId: null, questionShown: false, questionRepeated: false, shownCount: 0, removed: [],
      proposal: null, selected: null, selectStack: [], locked: false,
      result: null,
      lifelines: Object.fromEntries(LIFELINES.map((l) => [l, enabled.includes(l) ? 'available' : 'disabled'])),
      request: null, audience: null, phone: null, tips: newTips(), final: null,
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
    const { q, repeated } = pickQuestion(r.level, r.questionId);
    if (!q) return fail('NO_QUESTION');
    if (!s.usedQuestions.includes(q.id)) s.usedQuestions.push(q.id);
    Object.assign(r, {
      questionId: q.id, questionShown: false, questionRepeated: repeated, shownCount: 0, removed: [],
      proposal: null, selected: null, selectStack: [], locked: false,
      result: null, request: null, audience: null, phone: null, tips: newTips(),
    });
    s.phase = 'Q_READY';
    return null;
  }

  function markRevealed(qid) {
    if (qid && !s.revealedQuestions.includes(qid)) s.revealedQuestions.push(qid);
  }

  // Punkty za typy po odkryciu (albo po rezygnacji): 10 × szczebel za trafienie.
  function scoreTips(correct) {
    const r = s.round;
    const t = r && r.tips;
    if (!t || t.scored) return;
    t.scored = true;
    t.open = false;
    t.closed = true;
    for (const [pid, letter] of Object.entries(t.votes)) {
      const p = playerById(pid);
      if (!p) continue;
      if (!p.tip) p.tip = newTipStats();
      if (letter === correct) {
        p.tip.points += TIP_POINTS_PER_LEVEL * r.level;
        p.tip.hits++;
        p.tip.streak++;
        p.tip.bestStreak = Math.max(p.tip.bestStreak, p.tip.streak);
      } else {
        p.tip.streak = 0;
      }
    }
  }

  function closeTips() {
    const t = s.round && s.round.tips;
    if (t) { t.open = false; t.closed = true; }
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
    closeTips();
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

  // Usunięcie uczestnika z gry (kick, removeDisconnected).
  function removePlayer(p, kicked) {
    s.players = s.players.filter((x) => x !== p);
    if (kicked && p.tokenHash) {
      s.kickedTokens.push(p.tokenHash);
      if (s.kickedTokens.length > 1000) s.kickedTokens.splice(0, s.kickedTokens.length - 1000);
    }
    if (s.fff && !s.fff.closed) delete s.fff.answers[p.id];
    const r = s.round;
    if (r && r.audience && r.audience.status === 'voting') delete r.audience.votes[p.id];
    if (r && r.tips && !r.tips.scored) delete r.tips.votes[p.id];
    if (r && r.phone && r.phone.friendId === p.id && r.phone.status === 'ringing') endPhone();
  }

  // ---------- Zamknięcia sterowane czasem ----------
  function closeFff() {
    cancel('fff');
    const q = fffQuestion();
    const res = fff.rank(q, s.fff.answers, s.players);
    Object.assign(s.fff, {
      closed: true, results: res.results, winnerId: res.winnerId, tie: res.tie, tieCandidates: res.tieCandidates,
      revealAt: now() + s.settings.fffRevealMs,
    });
    if (!s.revealedFff.includes(q.id)) s.revealedFff.push(q.id);
    s.phase = 'FFF_RESULTS';
    fx('fffResults');
    armFffReveal();
  }

  function finishReveal() {
    cancel('reveal');
    const r = s.round;
    const q = question();
    s.revealing = false;
    s.revealAt = null;
    const good = r.selected === q.correct;
    r.result = { ok: good, correct: q.correct, note: q.note || null };
    markRevealed(q.id);
    scoreTips(q.correct);
    s.phase = 'Q_REVEAL';
    fx('reveal', { ok: good, correct: q.correct });
    const rung = s.ladder[r.level - 1];
    if (good && rung && rung.safe) fx('safeReached', { level: r.level, amount: rung.amount });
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

  // Samoczynne zamknięcie: eliminacje (tylko po odpowiedzi/usunięciu, nie po rozłączeniu) i głosowanie.
  function checkAutoClose({ fffToo = true } = {}) {
    if (fffToo && s.phase === 'FFF_QUESTION' && s.fff && !s.fff.closed && now() >= fffNoCloseBefore) {
      const el = fffEligible();
      if (el.length && el.every((p) => s.fff.answers[p.id])) closeFff();
    }
    const r = s.round;
    if (r && r.audience && r.audience.status === 'voting' && Q_PHASES.includes(s.phase)) {
      const c = audienceCounts();
      if (c.eligible > 0 && c.waiting === 0) closeAudience();
    }
  }

  // W chwili revealAt telefony dostają wyniki eliminacji (filtr ukrywa je wcześniej) – wysyłamy stan.
  function armFffReveal() {
    if (s.fff && s.fff.closed && s.fff.revealAt) schedule('fffReveal', s.fff.revealAt, () => commit());
  }

  function armTimers() {
    armFffReveal();
    if (s.phase === 'FFF_QUESTION' && s.fff && !s.fff.closed) {
      const at = Math.max(s.fff.closeAt || s.fff.deadline + FFF_GRACE_MIN_MS, fffNoCloseBefore);
      schedule('fff', at, () => { closeFff(); commit(); });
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

    rules(a) {
      if (typeof a.on !== 'boolean') return fail('BAD_REQUEST');
      s.showRules = a.on;
      return null;
    },

    // Uczestnik bez telefonu (może zagrać w fotelu, nie bierze udziału w eliminacjach ani głosowaniu).
    addPlayer(a) {
      if (s.players.length >= MAX_PLAYERS) return fail('FULL');
      const n = checkName(a.name);
      if (!n.ok) return n;
      const player = makePlayer(n.name, null, true);
      s.players.push(player);
      fx('joined', { name: player.name });
      return ok({ playerId: player.id });
    },

    kick(a) {
      const p = playerById(a.playerId);
      if (!p) return fail('NO_PLAYER');
      if (isHotSeat(p.id)) return fail('HOT_SEAT');
      removePlayer(p, true);
      checkAutoClose();
      return ok({ kickedPlayerId: p.id });
    },

    removeDisconnected() {
      const list = s.players.filter((p) => !p.connected && !p.noDevice && !isHotSeat(p.id));
      for (const p of list) removePlayer(p, false);
      checkAutoClose();
      return ok({ removed: list.length });
    },

    rename(a) {
      const p = playerById(a.playerId);
      if (!p) return fail('NO_PLAYER');
      const n = checkName(a.name);
      if (!n.ok) return n;
      p.name = uniqueName(n.name, p.id);
      if (s.round && s.round.playerId === p.id) s.round.playerName = p.name;
      if (s.round && s.round.phone && s.round.phone.friendId === p.id) s.round.phone.friendName = p.name;
      return null;
    },

    startFff() {
      if (!inPhase('LOBBY', 'FFF_RESULTS', 'GAME_OVER', 'WIN')) return fail('WRONG_PHASE');
      const q = pickFff();
      if (!q) return fail('NO_FFF');
      s.usedFff = s.usedFff.filter((x) => x !== q.id);
      s.usedFff.push(q.id);
      const t0 = now();
      const seconds = q.type === 'single' ? s.settings.fffSingleSeconds : s.settings.fffSeconds;
      const deadline = t0 + seconds * 1000;
      // Zapas na odpowiedzi „w drodze”: największe zmierzone RTT uprawnionych, 500–1500 ms.
      const maxRtt = fffEligible().reduce((m, p) => Math.max(m, fff.rttRaw(p.rtt)), 0);
      const grace = Math.max(FFF_GRACE_MIN_MS, Math.min(FFF_GRACE_MAX_MS, maxRtt));
      s.round = null;
      s.fff = {
        questionId: q.id, t0, deadline, closeAt: deadline + grace, answers: {}, closed: false,
        results: null, winnerId: null, tie: false, tieCandidates: [], revealAt: null,
      };
      s.phase = 'FFF_QUESTION';
      s.showRules = false; // plansza zasad nie może zasłaniać eliminacji
      fx('fffStart');
      schedule('fff', s.fff.closeAt, () => { closeFff(); commit(); });
      return null;
    },

    closeFff() {
      if (!inPhase('FFF_QUESTION')) return fail('WRONG_PHASE');
      closeFff();
      return null;
    },

    drawTie() {
      if (!inPhase('FFF_RESULTS')) return fail('WRONG_PHASE');
      if (!s.fff.tie) return fail('NO_TIE');
      const cands = s.fff.tieCandidates.map(playerById).filter(Boolean);
      if (!cands.length) return fail('NO_TIE');
      const w = pick(cands);
      s.fff.winnerId = w.id;
      s.fff.tie = false;
      s.fff.tieCandidates = [];
      // Telefony poznają wynik losowania dopiero po ruletce na projektorze.
      s.fff.revealAt = Math.max(s.fff.revealAt || 0, now() + TIE_DRAW_MS);
      armFffReveal();
      fx('tieDraw', { candidates: cands.map((p) => ({ id: p.id, name: p.name })), winnerId: w.id });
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
      s.showRules = false;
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
      s.showRules = false;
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
      openTipsIfReady();
      fx('answerShown', { letter });
      return null;
    },

    showAllAnswers() {
      const r = s.round;
      if (!(s.phase === 'Q_SHOWN' || (s.phase === 'Q_ANSWERS' && r.shownCount < 4))) return fail(s.phase === 'Q_ANSWERS' ? 'ALREADY_SHOWN' : 'WRONG_PHASE');
      const letters = LETTERS.slice(r.shownCount);
      r.shownCount = 4;
      s.phase = 'Q_ANSWERS';
      openTipsIfReady();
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
      closeTips();
      r.locked = true;
      r.request = null;
      s.phase = 'Q_LOCKED';
      fx('locked', { letter: r.selected });
      return null;
    },

    reveal() {
      if (!inPhase('Q_LOCKED')) return fail('WRONG_PHASE');
      s.revealing = true;
      s.revealAt = now() + suspenseMs(s.settings, s.round.level, s.ladder.length);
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
      markRevealed(q.id);
      scoreTips(q.correct);
      finishRound('walkAway');
      return null;
    },

    replaceQuestion() {
      if (!inPhase(...BEFORE_LOCK)) return fail('WRONG_PHASE');
      return loadQuestion(); // typy kasowane bez punktów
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
        return null; // typowanie pozostaje zamknięte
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

  // Typowanie otwiera się po pokazaniu 4 odpowiedzi – tylko raz na pytanie.
  function openTipsIfReady() {
    const r = s.round;
    if (r.shownCount === 4 && r.tips && !r.tips.closed) r.tips.open = true;
  }

  function selectLetter(letter) {
    const r = s.round;
    if (r.removed.includes(letter)) return fail('INVALID');
    phoneAnsweredDone();
    closeTips(); // pierwsze zaznaczenie zamyka typowanie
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

  function makePlayer(name, tokenHash, noDevice) {
    return {
      id: `p${s.nextPlayerNo++}`, name: uniqueName(name, null), tokenHash: tokenHash || null,
      connected: !noDevice, played: false, noDevice: !!noDevice, joinedAt: now(), rtt: [], tip: newTipStats(),
    };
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
      if (p.played || p.noDevice) return fail('NOT_ELIGIBLE');
      if (s.fff.answers[p.id]) return fail('ALREADY_ANSWERED');
      const q = fffQuestion();
      const norm = fff.normalizeAnswer(q.type, answer);
      if (norm === null) return fail('BAD_ANSWER');
      const at = typeof receivedAt === 'number' ? receivedAt : now();
      if (!fff.inTime(at, s.fff.deadline, p.rtt)) return fail('TOO_LATE');
      const timeMs = fff.answerTime(at, s.fff.t0, p.rtt);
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

  // Typ publiczności: od pokazania 4 odpowiedzi do pierwszego zaznaczenia.
  function playTip(playerId, letterIn) {
    return act(() => {
      const r = s.round;
      if (!r || !Q_PHASES.includes(s.phase) || !r.tips || !r.tips.open) return fail('NOT_ACTIVE', 'Typowanie jest zamknięte.');
      const p = playerById(playerId);
      if (!p) return fail('NO_PLAYER');
      if (p.id === r.playerId) return fail('NOT_ALLOWED', 'Gracz w fotelu nie typuje.');
      if (p.noDevice) return fail('NOT_ALLOWED', 'Ten uczestnik nie typuje.');
      const letter = letterOf(letterIn);
      if (!letter) return fail('BAD_LETTER');
      if (r.removed.includes(letter)) return fail('INVALID');
      r.tips.votes[p.id] = letter;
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

  // Dołączenie z telefonu (realtime.js).
  function addPlayer(name, tokenHash) {
    if (s.phase === 'ENDED') return fail('GAME_ENDED');
    if (s.joinLocked) return fail('LOCKED');
    if (s.players.length >= MAX_PLAYERS) return fail('FULL');
    const n = checkName(name);
    if (!n.ok) return n;
    const player = makePlayer(n.name, tokenHash, false);
    s.players.push(player);
    fx('joined', { name: player.name });
    commit();
    return ok({ player });
  }

  function setPlayerConnected(playerId, connected) {
    const p = playerById(playerId);
    if (!p || p.noDevice || p.connected === !!connected) return;
    p.connected = !!connected;
    // Rozłączenie może „domknąć” tylko głosowanie (nie eliminacje); powrót niczego nie zamyka.
    if (!p.connected && s.phase !== 'ENDED' && !s.revealing) checkAutoClose({ fffToo: false });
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

  // Po restarcie nikt nie jest połączony, dopóki nie wróci; eliminacje czekają co najmniej 5 s.
  if (opts.state) {
    for (const p of s.players) p.connected = false;
    for (const role of ['screen', 'seat']) if (s.devices[role]) s.devices[role].connected = false;
    fffNoCloseBefore = now() + RESTORE_FFF_MIN_MS;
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
    playTip,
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
    // Zmiana zestawu pytań między graczami (games.changeSet). Gra wraca do lobby z nowym zestawem;
    // uczestnicy, wyniki, ranking typerów i drabinka zostają.
    canChangeSet: () => !s.revealing && ['LOBBY', 'GAME_OVER', 'WIN'].includes(s.phase),
    replaceSet(setData) {
      if (s.phase === 'ENDED') return fail('GAME_ENDED');
      if (s.revealing || !inPhase('LOBBY', 'GAME_OVER', 'WIN')) return fail('WRONG_PHASE', 'Zestaw można zmienić w lobby albo po zakończeniu rundy gracza.');
      const set = normalizeSet(setData);
      s.setName = set.name;
      s.questions = set.questions;
      s.fffQuestions = set.fffQuestions;
      s.usedQuestions = [];
      s.revealedQuestions = [];
      s.usedFff = [];
      s.revealedFff = [];
      s.round = null;
      s.fff = null;
      s.showRules = false;
      s.phase = 'LOBBY';
      commit();
      return ok({ setName: set.name });
    },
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
  if (!isObj(state) || (state.v !== STATE_VERSION && state.v !== 1)) throw new Error('Nieznany format stanu gry.');
  return createGame({ ...deps, state });
}

module.exports = {
  createGame,
  fromJSON,
  upgradeState,
  normalizeLadder,
  normalizeSettings,
  normalizeSet,
  winningsFor,
  percentOf,
  checkName,
  cleanName,
  isProfane,
  normalizeForFilter,
  levelForRung,
  suspenseMs,
  DEFAULT_LADDER,
  DEFAULT_SETTINGS,
  LETTERS,
  LIFELINES,
  Q_PHASES,
  ROUND_ACTIVE,
  ROUND_PHASES,
  FFF_PHASES,
  MESSAGES,
  TIP_POINTS_PER_LEVEL,
  STATE_VERSION,
};
