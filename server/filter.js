'use strict';
// Stan widziany przez rolę (docs/techniczne/PROTOKOL.md, rozdz. 5 i 5.1).
// Zasada: obiekt budowany OD ZERA z listy dozwolonych pól – nic nie jest kopiowane hurtem ze stanu
// wewnętrznego. `correct`, `fiftyRemove` i `note` pytania nie wychodzą przed Q_REVEAL do nikogo
// (wyjątek: po rezygnacji w GAME_OVER `result.correct`). Rozkład typów sali dopiero od Q_LOCKED.
const { winningsFor, percentOf, LETTERS, Q_PHASES, ROUND_ACTIVE, ROUND_PHASES, FFF_PHASES } = require('./game');

const ROLES = ['host', 'screen', 'seat', 'play'];
const RESULT_PHASES = ['Q_REVEAL', 'GAME_OVER', 'WIN'];
const TIPS_PERCENT_PHASES = ['Q_LOCKED', 'Q_REVEAL', 'GAME_OVER', 'WIN'];
const LEADERBOARD_PHASES = ['LOBBY', 'INTRO_PLAYER', 'GAME_OVER', 'WIN', 'ENDED'];
const LEADERBOARD_SIZE = 10;

const bool = (v) => v === true;
const strOrNull = (v) => (typeof v === 'string' ? v : null);
const numOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const letterOrNull = (v) => (LETTERS.includes(v) ? v : null);

function pickSettings(st) {
  return {
    currency: String(st.currency),
    lifelines: st.lifelines.slice(),
    fffSeconds: st.fffSeconds,
    fffSingleSeconds: st.fffSingleSeconds,
    fffRevealMs: st.fffRevealMs,
    audienceSeconds: st.audienceSeconds,
    phoneSeconds: st.phoneSeconds,
    audienceLive: bool(st.audienceLive),
    revealDelayMs: st.revealDelayMs,
    suspenseByLevel: bool(st.suspenseByLevel),
    sounds: bool(st.sounds),
  };
}

function buildGame(s, role) {
  const g = {
    id: s.id,
    pin: s.pin,
    joinUrl: s.joinUrl,
    currency: String(s.settings.currency),
    ladder: s.ladder.map((r) => ({ amount: r.amount, safe: bool(r.safe) })),
    lifelines: s.settings.lifelines.slice(),
    settings: pickSettings(s.settings),
    joinLocked: bool(s.joinLocked),
  };
  if ((role === 'host' || role === 'screen') && s.phase === 'LOBBY' && typeof s.qr === 'string') g.qr = s.qr;
  if (role === 'host') g.setName = String(s.setName || '');
  return g;
}

function buildFff(s, role, playerId, now = Date.now()) {
  if (!s.fff || !FFF_PHASES.includes(s.phase)) return null;
  const q = s.fffQuestions.find((x) => x.id === s.fff.questionId);
  if (!q) return null;
  const answers = s.fff.answers || {};
  const alive = new Set(s.players.map((p) => p.id));
  const out = {
    type: q.type === 'single' ? 'single' : 'order',
    text: q.text,
    answers: { A: q.answers.A, B: q.answers.B, C: q.answers.C, D: q.answers.D },
    answeredCount: Object.keys(answers).filter((id) => alive.has(id)).length,
    eligibleCount: s.players.filter((p) => !p.played && p.connected).length,
    results: null,
    winnerId: null,
    tie: false,
    tieCandidates: [],
    revealAt: null,
  };
  if (s.phase === 'FFF_QUESTION') out.deadline = numOrNull(s.fff.deadline);
  if (role === 'play') {
    const mine = playerId ? answers[playerId] : null;
    out.myAnswer = mine ? (Array.isArray(mine.answer) ? mine.answer.slice() : mine.answer) : null;
  }
  // Poprawna odpowiedź i wyniki dopiero po zamknięciu eliminacji.
  if (s.fff.closed && s.phase !== 'FFF_QUESTION') {
    out.correct = q.type === 'single' ? q.correct : q.order.slice();
    out.results = (s.fff.results || []).map((r) => ({ playerId: r.playerId, name: r.name, timeMs: r.timeMs, ok: bool(r.ok), connected: r.connected !== false }));
    out.winnerId = strOrNull(s.fff.winnerId);
    out.tie = bool(s.fff.tie);
    out.tieCandidates = out.tie && Array.isArray(s.fff.tieCandidates) ? s.fff.tieCandidates.filter((x) => typeof x === 'string') : [];
    out.revealAt = numOrNull(s.fff.revealAt);
    // Telefony: wyniki, zwycięzca i poprawna odpowiedź dopiero od revealAt (projektor ogłasza pierwszy).
    if (role === 'play' && out.revealAt && now < out.revealAt) {
      delete out.correct;
      out.results = null;
      out.winnerId = null;
    }
  }
  return out;
}

function buildQuestion(s, r, role) {
  const q = r.questionId ? s.questions.find((x) => x.id === r.questionId) : null;
  if (!q) return null;
  if (s.phase === 'INTRO_PLAYER') return null;
  // Prowadzący widzi pytanie od Q_READY; reszta dopiero po „Pokaż pytanie”.
  if (role !== 'host' && !r.questionShown) return null;
  const shown = Math.max(0, Math.min(4, r.shownCount | 0));
  const answers = {};
  LETTERS.forEach((l, i) => { answers[l] = role === 'host' || i < shown ? q.answers[l] : null; });
  const out = {
    text: q.text,
    image: strOrNull(q.image),
    answers,
    shownCount: shown,
    removed: r.removed.filter((l) => LETTERS.includes(l)),
    selected: letterOrNull(r.selected),
    locked: bool(r.locked),
  };
  if (role === 'host' || role === 'seat') out.proposal = letterOrNull(r.proposal);
  return out;
}

function buildResult(s, r, role) {
  if (!r.result || !RESULT_PHASES.includes(s.phase)) return null;
  // W GAME_OVER wynik istnieje tylko po odkryciu albo po rezygnacji.
  const q = s.questions.find((x) => x.id === r.questionId);
  const out = {
    ok: typeof r.result.ok === 'boolean' ? r.result.ok : null,
    correct: letterOrNull(r.result.correct),
  };
  if (role === 'host') out.note = q && typeof q.note === 'string' ? q.note : null;
  return out;
}

function buildAudience(s, r, role, playerId) {
  const a = r.audience;
  if (!a) return null;
  const votes = a.votes || {};
  let voted = 0;
  let eligible = 0;
  for (const p of s.players) {
    if (p.id === r.playerId) continue;
    if (votes[p.id]) voted++;
    if (votes[p.id] || p.connected) eligible++;
  }
  const closed = a.status !== 'voting';
  const showPercent = role === 'play' ? closed : closed || bool(s.settings.audienceLive);
  const out = {
    status: closed ? 'closed' : 'voting',
    deadline: numOrNull(a.deadline),
    voted,
    eligible,
    percent: showPercent ? percentOf(votes) : null,
  };
  if (role === 'play') out.myVote = playerId ? letterOrNull(votes[playerId]) : null;
  return out;
}

function buildPhone(s, r, role, playerId) {
  const p = r.phone;
  if (!p) return null;
  const status = ['ringing', 'answered', 'done'].includes(p.status) ? p.status : 'done';
  const canSeeAnswer = role === 'host' || role === 'seat' || role === 'screen' || (role === 'play' && !!playerId && playerId === p.friendId);
  return {
    status,
    friend: p.friendId ? { id: p.friendId, name: String(p.friendName || '') } : null,
    deadline: numOrNull(p.deadline),
    answer: canSeeAnswer && p.answer ? { letter: letterOrNull(p.answer.letter), confidence: numOrNull(p.answer.confidence) } : null,
  };
}

// Typy sali: liczba zawsze, rozkład dopiero od blokady (to nie jest poprawna odpowiedź).
function buildTips(s, r, role, playerId) {
  const t = r.tips;
  if (!t) return null;
  const votes = t.votes || {};
  let count = 0;
  let eligible = 0;
  for (const p of s.players) {
    if (p.id === r.playerId || p.noDevice) continue;
    if (votes[p.id]) count++;
    if (votes[p.id] || p.connected) eligible++;
  }
  const alive = {};
  for (const p of s.players) if (votes[p.id]) alive[p.id] = votes[p.id];
  const out = {
    open: bool(t.open) && Q_PHASES.includes(s.phase),
    count,
    eligible,
    percent: TIPS_PERCENT_PHASES.includes(s.phase) && count > 0 ? percentOf(alive) : null,
  };
  if (role === 'play') out.myTip = playerId ? letterOrNull(votes[playerId]) : null;
  return out;
}

// Ranking typerów: gracze z punktami, po punktach, potem trafieniach (potem kolejność dołączenia).
function tipRanking(s) {
  return s.players
    .map((p, i) => ({ p, i, t: p.tip || { points: 0, hits: 0, streak: 0, bestStreak: 0 } }))
    .filter((x) => x.t.points > 0)
    .sort((a, b) => b.t.points - a.t.points || b.t.hits - a.t.hits || a.i - b.i);
}

function buildRound(s, role, playerId) {
  const r = s.round;
  if (!r || !ROUND_PHASES.includes(s.phase)) return null;
  const player = s.players.find((p) => p.id === r.playerId);
  const revealedOk = s.phase === 'Q_REVEAL' && r.result && r.result.ok === true;
  const winnings = winningsFor(s.ladder, Math.min(r.level, s.ladder.length), !!revealedOk);
  // Po zakończeniu rundy „Masz” = to, co gracz zabiera.
  if (r.final && (s.phase === 'GAME_OVER' || s.phase === 'WIN')) winnings.current = r.final.amount;
  const out = {
    player: { id: r.playerId, name: player ? player.name : String(r.playerName || '') },
    level: r.level,
    question: buildQuestion(s, r, role),
    result: buildResult(s, r, role),
    lifelines: {
      fifty: String(r.lifelines.fifty),
      audience: String(r.lifelines.audience),
      phone: String(r.lifelines.phone),
    },
    audience: Q_PHASES.includes(s.phase) || s.phase === 'GAME_OVER' || s.phase === 'WIN' ? buildAudience(s, r, role, playerId) : null,
    phone: Q_PHASES.includes(s.phase) || s.phase === 'GAME_OVER' || s.phase === 'WIN' ? buildPhone(s, r, role, playerId) : null,
    tips: Q_PHASES.includes(s.phase) || s.phase === 'GAME_OVER' || s.phase === 'WIN' ? buildTips(s, r, role, playerId) : null,
    winnings,
    final: r.final ? { amount: r.final.amount, reason: String(r.final.reason) } : null,
  };
  if (role === 'host' || role === 'seat') out.request = ROUND_ACTIVE.includes(s.phase) ? strOrNull(r.request) : null;
  if (role === 'host') out.questionRepeated = bool(r.questionRepeated) && !!out.question;
  return out;
}

/**
 * filterState(internal, { role, playerId, now }) → obiekt do wysłania w zdarzeniu `state`.
 */
function filterState(s, { role, playerId = null, now = Date.now() } = {}) {
  if (!ROLES.includes(role)) throw new Error('Nieznana rola: ' + role);
  const out = {
    role,
    serverNow: now,
    phase: s.phase,
    revealing: bool(s.revealing),
    revealAt: s.revealing ? numOrNull(s.revealAt) : null,
    showRules: bool(s.showRules),
    game: buildGame(s, role),
  };
  if (role === 'host') {
    out.devices = {
      screen: !!(s.devices.screen && s.devices.screen.connected),
      seat: !!(s.devices.seat && s.devices.seat.connected),
    };
    out.players = s.players.map((p) => ({ id: p.id, name: p.name, connected: bool(p.connected), played: bool(p.played), noDevice: bool(p.noDevice) }));
  } else if (role === 'screen' && ['LOBBY', 'FFF_QUESTION', 'FFF_RESULTS'].includes(s.phase)) {
    out.players = s.players.map((p) => ({ id: p.id, name: p.name, connected: bool(p.connected), noDevice: bool(p.noDevice) }));
  }
  out.playerCount = s.players.length;
  if (role === 'play') {
    const me = playerId ? s.players.find((p) => p.id === playerId) : null;
    const r = s.round;
    out.me = me ? {
      id: me.id,
      name: me.name,
      isHotSeat: !!(r && r.playerId === me.id && ROUND_PHASES.includes(s.phase)),
      isFriend: !!(r && r.phone && r.phone.friendId === me.id && Q_PHASES.includes(s.phase)),
      played: bool(me.played),
      tip: myTipStats(s, me),
    } : null;
  }
  if (s.phase === 'ENDED') {
    out.fff = null;
    out.round = null;
  } else {
    out.fff = buildFff(s, role, playerId, now);
    out.round = buildRound(s, role, playerId);
  }
  out.history = s.history.map((h) => ({ name: String(h.name), amount: h.amount, reason: String(h.reason) }));
  out.leaderboard = (role === 'host' || role === 'screen') && LEADERBOARD_PHASES.includes(s.phase)
    ? tipRanking(s).slice(0, LEADERBOARD_SIZE).map(({ p, t }) => ({ id: p.id, name: p.name, points: t.points, hits: t.hits, bestStreak: t.bestStreak }))
    : null;
  return out;
}

// Wynik typowania gracza: rank 1-based wśród graczy z punktami (null przy 0 pkt), of = ilu ma punkty.
function myTipStats(s, me) {
  const t = me.tip || { points: 0, hits: 0, streak: 0, bestStreak: 0 };
  const ranking = tipRanking(s);
  const idx = ranking.findIndex((x) => x.p.id === me.id);
  return { points: t.points, hits: t.hits, streak: t.streak, bestStreak: t.bestStreak, rank: idx >= 0 ? idx + 1 : null, of: ranking.length };
}

// Stan dla niesparowanego projektora / tabletu.
function pairingState(role, pairCode, now = Date.now()) {
  return { role, serverNow: now, phase: 'PAIRING', pairCode };
}

module.exports = { filterState, pairingState, ROLES };
