'use strict';
// Wspólne narzędzia testów: fałszywy zegar, deterministyczne losowanie, zestaw pytań, sterowanie grą.
const { createGame } = require('../server/game');

function fakeClock(start = 1_700_000_000_000) {
  let t = start;
  let seq = 0;
  const timers = new Map();
  return {
    now: () => t,
    setTimeout(fn, ms) { const id = ++seq; timers.set(id, { at: t + Math.max(0, ms), fn }); return id; },
    clearTimeout(id) { timers.delete(id); },
    // Przesuwa czas i odpala timery po kolei.
    advance(ms) {
      const end = t + ms;
      for (;;) {
        let next = null;
        for (const [id, tm] of timers) if (tm.at <= end && (!next || tm.at < next[1].at)) next = [id, tm];
        if (!next) break;
        timers.delete(next[0]);
        t = next[1].at;
        next[1].fn();
      }
      t = end;
    },
    set(ms) { t = ms; },
    pending: () => timers.size,
  };
}

// Prosty generator pseudolosowy (mulberry32).
function seededRandom(seed = 1) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = a;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

const L = ['A', 'B', 'C', 'D'];

// Zestaw: 2 pytania na każdy poziom 1–12; poprawna litera zależna od numeru (albo stała `correctFor`).
function makeSet({ perLevel = 2, levels = 12, correctFor = (i) => L[i % 4], fifty = true, fffCount = 2 } = {}) {
  const questions = [];
  let i = 0;
  for (let level = 1; level <= levels; level++) {
    for (let k = 0; k < perLevel; k++, i++) {
      const correct = correctFor(i);
      const wrong = L.filter((x) => x !== correct);
      questions.push({
        id: `q${i + 1}`, level, text: `Pytanie numer ${i + 1} (poziom ${level})`,
        answers: { A: `Odp A${i + 1}`, B: `Odp B${i + 1}`, C: `Odp C${i + 1}`, D: `Odp D${i + 1}` },
        correct,
        fiftyRemove: fifty && i % 2 === 0 ? [wrong[0], wrong[2]] : undefined,
        note: `Ciekawostka ${i + 1}`,
        image: null,
      });
    }
  }
  const fff = [];
  for (let j = 0; j < fffCount; j++) {
    fff.push(j % 2 === 0
      ? { id: `f${j + 1}`, type: 'order', text: `Ułóż ${j + 1}`, answers: { A: 'a', B: 'b', C: 'c', D: 'd' }, order: ['B', 'D', 'A', 'C'] }
      : { id: `f${j + 1}`, type: 'single', text: `Wybierz ${j + 1}`, answers: { A: 'a', B: 'b', C: 'c', D: 'd' }, correct: 'C' });
  }
  return { name: 'Testowy', questions, fff };
}

function newGame({ settings = {}, setData = makeSet(), seed = 7, ladder } = {}) {
  const clock = fakeClock();
  const changes = [];
  const fxs = [];
  const game = createGame({
    id: 'g_test', pin: '123456', joinUrl: 'http://localhost/play?pin=123456', qr: 'data:image/svg+xml;base64,AAAA',
    ladder, settings: { revealDelayMs: 0, ...settings }, setData, clock, random: seededRandom(seed),
    onChange: (info) => changes.push(info), onFx: (fx) => fxs.push(fx),
  });
  return { game, clock, changes, fxs };
}

function must(r, msg) {
  if (!r || r.ok !== true) throw new Error(`${msg || 'akcja'} nie powiodła się: ${JSON.stringify(r)}`);
  return r;
}

const act = (g, type, data) => g.host({ type, ...(data || {}) });
const doAct = (g, type, data) => must(act(g, type, data), type);

function addPlayers(g, n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(must(g.addPlayer(`Gracz ${i + 1}`, `hash${i + 1}`)).player);
  return out;
}

const currentQuestion = (g) => g.state.questions.find((q) => q.id === g.state.round.questionId);
const wrongLetter = (q) => L.find((x) => x !== q.correct && !(q.fiftyRemove || []).includes(x)) || L.find((x) => x !== q.correct);

// Od LOBBY do Q_ANSWERS z 4 odpowiedziami dla gracza `pid`.
function toAnswers(g, pid) {
  doAct(g, 'assignPlayer', { playerId: pid });
  doAct(g, 'startRound');
  doAct(g, 'showQuestion');
  doAct(g, 'showAllAnswers');
}

// Bieżące pytanie: zaznacz literę, zablokuj, odkryj (revealDelayMs = 0).
function answer(g, clock, letter) {
  doAct(g, 'select', { letter });
  doAct(g, 'lock');
  doAct(g, 'reveal');
  if (clock) clock.advance(g.state.settings.revealDelayMs + 1);
}

module.exports = { fakeClock, seededRandom, makeSet, newGame, must, act, doAct, addPlayers, currentQuestion, wrongLetter, toAnswers, answer, L };
