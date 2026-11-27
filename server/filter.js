'use strict';
// Stan widziany przez rolę (docs/PROTOKOL.md, rozdz. 5 i 5.1).
// Zasada: obiekt budowany OD ZERA z listy dozwolonych pól – nic nie jest kopiowane hurtem ze stanu
// wewnętrznego. `correct`, `fiftyRemove` i `note` pytania nie wychodzą przed Q_REVEAL do nikogo
// (wyjątek: po rezygnacji w GAME_OVER `result.correct`).
const { winningsFor, percentOf, LETTERS, Q_PHASES, ROUND_ACTIVE, ROUND_PHASES, FFF_PHASES } = require('./game');

const ROLES = ['host', 'screen', 'seat', 'play'];
const RESULT_PHASES = ['Q_REVEAL', 'GAME_OVER', 'WIN'];

const bool = (v) => v === true;
const strOrNull = (v) => (typeof v === 'string' ? v : null);
const numOrNull = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const letterOrNull = (v) => (LETTERS.includes(v) ? v : null);

function pickSettings(st) {
  return {
    currency: String(st.currency),
    lifelines: st.lifelines.slice(),
    fffSeconds: st.fffSeconds,
    audienceSeconds: st.audienceSeconds,
    phoneSeconds: st.phoneSeconds,
    audienceLive: bool(st.audienceLive),
    revealDelayMs: st.revealDelayMs,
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
  return g;
}

function buildFff(s, role, playerId) {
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
  };
  if (s.phase === 'FFF_QUESTION') out.deadline = numOrNull(s.fff.deadline);
  if (role === 'play') {
    const mine = playerId ? answers[playerId] : null;
    out.myAnswer = mine ? (Array.isArray(mine.answer) ? mine.answer.slice() : mine.answer) : null;
  }
  // Poprawna odpowiedź i wyniki dopiero po zamknięciu eliminacji.
  if (s.fff.closed && s.phase !== 'FFF_QUESTION') {
    out.correct = q.type === 'single' ? q.correct : q.order.slice();
    out.results = (s.fff.results || []).map((r) => ({ playerId: r.playerId, name: r.name, timeMs: r.timeMs, ok: bool(r.ok) }));
    out.winnerId = strOrNull(s.fff.winnerId);
    out.tie = bool(s.fff.tie);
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

function buildRound(s, role, playerId) {
  const r = s.round;
  if (!r || !ROUND_PHASES.includes(s.phase)) return null;
  const player = s.players.find((p) => p.id === r.playerId);
  const revealedOk = s.phase === 'Q_REVEAL' && r.result && r.result.ok === true;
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
    winnings: winningsFor(s.ladder, Math.min(r.level, s.ladder.length), !!revealedOk),
    final: r.final ? { amount: r.final.amount, reason: String(r.final.reason) } : null,
  };
  if (role === 'host' || role === 'seat') out.request = ROUND_ACTIVE.includes(s.phase) ? strOrNull(r.request) : null;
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
    game: buildGame(s, role),
  };
  if (role === 'host') {
    out.devices = {
      screen: !!(s.devices.screen && s.devices.screen.connected),
      seat: !!(s.devices.seat && s.devices.seat.connected),
    };
    out.players = s.players.map((p) => ({ id: p.id, name: p.name, connected: bool(p.connected), played: bool(p.played) }));
  } else if (role === 'screen' && ['LOBBY', 'FFF_QUESTION', 'FFF_RESULTS'].includes(s.phase)) {
    out.players = s.players.map((p) => ({ id: p.id, name: p.name, connected: bool(p.connected) }));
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
    } : null;
  }
  if (s.phase === 'ENDED') {
    out.fff = null;
    out.round = null;
  } else {
    out.fff = buildFff(s, role, playerId);
    out.round = buildRound(s, role, playerId);
  }
  out.history = s.history.map((h) => ({ name: String(h.name), amount: h.amount, reason: String(h.reason) }));
  return out;
}

// Stan dla niesparowanego projektora / tabletu.
function pairingState(role, pairCode, now = Date.now()) {
  return { role, serverNow: now, phase: 'PAIRING', pairCode };
}

module.exports = { filterState, pairingState, ROLES };
