'use strict';
// Eliminacje („kto pierwszy”): ocena odpowiedzi, czas z korektą RTT, ranking, remis.
// Moduł czysty – bez sieci i zegara; dane podaje game.js.

const LETTERS = ['A', 'B', 'C', 'D'];
const RTT_SAMPLES = 7;   // ile ostatnich pomiarów RTT bierzemy do mediany
const TIE_MS = 100;      // różnica czasu, poniżej której (włącznie) mamy remis

function median(values) {
  const arr = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (!arr.length) return 0;
  const mid = Math.floor(arr.length / 2);
  return arr.length % 2 ? arr[mid] : (arr[mid - 1] + arr[mid]) / 2;
}

// Mediana z ostatnich 7 pomiarów, nie mniej niż 0.
function rttOf(samples) {
  if (!Array.isArray(samples) || !samples.length) return 0;
  return Math.max(0, median(samples.slice(-RTT_SAMPLES)));
}

// Czas gracza = odbiór − t0 − RTT/2 (nie mniej niż 0), w ms.
function answerTime(receivedAt, t0, rttSamples) {
  const t = receivedAt - t0 - rttOf(rttSamples) / 2;
  return Math.max(0, Math.round(t));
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

// Ranking: tylko gracze, którzy nie grali w fotelu i mają połączenie.
// answers: { [playerId]: { answer, timeMs, receivedAt } }, players: [{ id, name, played, connected }]
// → { results: [{ playerId, name, timeMs, ok }], winnerId, tie }
function rank(question, answers, players) {
  const byId = new Map(players.map((p) => [p.id, p]));
  const rows = [];
  for (const [pid, a] of Object.entries(answers || {})) {
    const p = byId.get(pid);
    if (!p || p.played || !p.connected) continue;
    rows.push({ playerId: pid, name: p.name, timeMs: a.timeMs, ok: isCorrect(question, a.answer), _at: a.receivedAt || 0 });
  }
  rows.sort((x, y) => {
    if (x.ok !== y.ok) return x.ok ? -1 : 1;
    if (x.timeMs !== y.timeMs) return x.timeMs - y.timeMs;
    if (x._at !== y._at) return x._at - y._at;
    return x.name.localeCompare(y.name, 'pl');
  });
  const results = rows.map(({ playerId, name, timeMs, ok }) => ({ playerId, name, timeMs, ok }));
  const good = results.filter((r) => r.ok);
  const winnerId = good.length ? good[0].playerId : null;
  const tie = good.length > 1 && good[1].timeMs - good[0].timeMs <= TIE_MS;
  return { results, winnerId, tie };
}

module.exports = { LETTERS, RTT_SAMPLES, TIE_MS, median, rttOf, answerTime, normalizeAnswer, correctOf, isCorrect, rank };
