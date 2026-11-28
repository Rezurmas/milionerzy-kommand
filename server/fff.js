'use strict';
// Eliminacje („kto pierwszy”): ocena odpowiedzi, czas z korektą RTT, ranking, remis.
// Moduł czysty – bez sieci i zegara; dane podaje game.js.
const { LETTERS } = require('./rules');

const RTT_SAMPLES = 7;   // ile ostatnich pomiarów RTT bierzemy pod uwagę
const RTT_CAP_MS = 600;  // korekta nie większa niż tyle (oszust może RTT tylko zawyżać)
const TIE_MS = 100;      // różnica czasu, poniżej której (włącznie) mamy remis

function median(values) {
  const arr = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (!arr.length) return 0;
  const mid = Math.floor(arr.length / 2);
  return arr.length % 2 ? arr[mid] : (arr[mid - 1] + arr[mid]) / 2;
}

// Dolny kwartyl (≈ minimum) ostatnich 7 pomiarów – bez limitu (do zapasu przy zamykaniu).
function rttRaw(samples) {
  if (!Array.isArray(samples)) return 0;
  const arr = samples.slice(-RTT_SAMPLES).filter((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
  if (!arr.length) return 0;
  return arr[Math.floor((arr.length - 1) / 4)];
}

// RTT użyte do korekty: dolny kwartyl, nie więcej niż 600 ms.
function rttOf(samples) {
  return Math.min(RTT_CAP_MS, rttRaw(samples));
}

// Czas gracza = odbiór − t0 − RTT (pytanie szło w dół, odpowiedź w górę), nie mniej niż 0.
function answerTime(receivedAt, t0, rttSamples) {
  return Math.max(0, Math.round(receivedAt - t0 - rttOf(rttSamples)));
}

// Czy odpowiedź wysłano przed końcem: odbiór − RTT/2 ≤ deadline. Tu RTT do 1500 ms (jak zapas przy
// zamykaniu), żeby słaby zasięg nie tracił odpowiedzi; spóźniona i tak ma czas > limitu, więc nie wygra.
const RTT_ACCEPT_CAP_MS = 1500;
function inTime(receivedAt, deadline, rttSamples) {
  return receivedAt - Math.min(RTT_ACCEPT_CAP_MS, rttRaw(rttSamples)) / 2 <= deadline;
}

// Sprawdza kształt odpowiedzi; zwraca znormalizowaną kopię albo null.
function normalizeAnswer(type, answer) {
  if (type === 'order') {
    if (!Array.isArray(answer) || answer.length !== 4) return null;
    const out = answer.map((x) => (typeof x === 'string' ? x.trim().toUpperCase() : ''));
    if (!out.every((x) => LETTERS.includes(x))) return null;
    if (new Set(out).size !== 4) return null;
    return out;
  }
  if (type === 'single') {
    if (typeof answer !== 'string') return null;
    const l = answer.trim().toUpperCase();
    return LETTERS.includes(l) ? l : null;
  }
  return null;
}

// Poprawna odpowiedź pytania: tablica (order) albo litera (single).
function correctOf(question) {
  return question.type === 'order' ? question.order.slice() : question.correct;
}

function isCorrect(question, answer) {
  if (question.type === 'order') {
    return Array.isArray(answer) && answer.length === 4 && answer.every((x, i) => x === question.order[i]);
  }
  return answer === question.correct;
}

// Ranking: pomijamy tylko usuniętych i tych, którzy już grali w fotelu.
// Rozłączeni po odpowiedzi zostają (connected: false) – decyzję podejmuje prowadzący.
// answers: { [playerId]: { answer, timeMs, receivedAt } }, players: [{ id, name, played, connected }]
// → { results: [{ playerId, name, timeMs, ok, connected }], winnerId, tie, tieCandidates }
function rank(question, answers, players) {
  const byId = new Map(players.map((p) => [p.id, p]));
  const rows = [];
  for (const [pid, a] of Object.entries(answers || {})) {
    const p = byId.get(pid);
    if (!p || p.played) continue;
    rows.push({ playerId: pid, name: p.name, timeMs: a.timeMs, ok: isCorrect(question, a.answer), connected: !!p.connected, _at: a.receivedAt || 0 });
  }
  rows.sort((x, y) => {
    if (x.ok !== y.ok) return x.ok ? -1 : 1;
    if (x.timeMs !== y.timeMs) return x.timeMs - y.timeMs;
    if (x._at !== y._at) return x._at - y._at;
    return x.name.localeCompare(y.name, 'pl');
  });
  const results = rows.map(({ playerId, name, timeMs, ok, connected }) => ({ playerId, name, timeMs, ok, connected }));
  const good = results.filter((r) => r.ok);
  const winnerId = good.length ? good[0].playerId : null;
  const tieCandidates = good.length > 1 ? good.filter((r) => r.timeMs - good[0].timeMs <= TIE_MS).map((r) => r.playerId) : [];
  const tie = tieCandidates.length > 1;
  return { results, winnerId, tie, tieCandidates: tie ? tieCandidates : [] };
}

module.exports = {
  LETTERS, RTT_SAMPLES, RTT_CAP_MS, RTT_ACCEPT_CAP_MS, TIE_MS,
  median, rttRaw, rttOf, answerTime, inTime, normalizeAnswer, correctOf, isCorrect, rank,
};
