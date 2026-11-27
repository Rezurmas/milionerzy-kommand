'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { winningsFor, percentOf, DEFAULT_LADDER, fromJSON, normalizeSet } = require('../server/game');
const { newGame, makeSet, must, act, doAct, addPlayers, currentQuestion, wrongLetter, toAnswers, answer, seededRandom, L } = require('./helpers');

const amounts = DEFAULT_LADDER.map((r) => r.amount);

// ---------- Wypłaty ----------

test('kwoty: bieżąca, po błędzie i gwarantowane', () => {
  assert.deepEqual(winningsFor(DEFAULT_LADDER, 1, false), { current: 0, ifWrong: 0, playingFor: 500 });
  assert.deepEqual(winningsFor(DEFAULT_LADDER, 2, false), { current: 500, ifWrong: 0, playingFor: 1000 });
  assert.deepEqual(winningsFor(DEFAULT_LADDER, 3, false), { current: 1000, ifWrong: 1000, playingFor: 2000 });
  assert.deepEqual(winningsFor(DEFAULT_LADDER, 7, false), { current: 20000, ifWrong: 1000, playingFor: 40000 });
  assert.deepEqual(winningsFor(DEFAULT_LADDER, 8, false), { current: 40000, ifWrong: 40000, playingFor: 75000 });
  assert.deepEqual(winningsFor(DEFAULT_LADDER, 12, false), { current: 500000, ifWrong: 40000, playingFor: 1000000 });
  assert.equal(winningsFor(DEFAULT_LADDER, 12, true).current, 1000000);
});

test('pełna gra: 12 dobrych odpowiedzi → WIN z milionem, wpis w historii, gracz played', () => {
  const { game, clock, fxs } = newGame();
  const [p] = addPlayers(game, 2);
  toAnswers(game, p.id);
  for (let level = 1; level <= 12; level++) {
    assert.equal(game.state.round.level, level);
    if (level > 1) { doAct(game, 'showQuestion'); doAct(game, 'showAllAnswers'); }
    answer(game, clock, currentQuestion(game).correct);
    assert.equal(game.phase, 'Q_REVEAL');
    assert.equal(game.state.round.result.ok, true);
    doAct(game, 'next');
  }
  assert.equal(game.phase, 'WIN');
  assert.deepEqual(game.state.round.final, { amount: 1000000, reason: 'win' });
  assert.equal(game.state.history.length, 1);
  assert.equal(game.state.history[0].amount, 1000000);
  assert.equal(game.playerById(p.id).played, true);
  assert.ok(fxs.some((f) => f.type === 'win' && f.amount === 1000000));
  // gracz zostaje w puli publiczności
  assert.equal(game.state.players.length, 2);
});

function playUntilWrong(wrongAt) {
  const { game, clock, fxs } = newGame();
  const [p] = addPlayers(game, 2);
  toAnswers(game, p.id);
  for (let level = 1; level <= wrongAt; level++) {
    if (level > 1) { doAct(game, 'showQuestion'); doAct(game, 'showAllAnswers'); }
    const q = currentQuestion(game);
    answer(game, clock, level === wrongAt ? wrongLetter(q) : q.correct);
    doAct(game, 'next');
  }
  return { game, fxs, p };
}

test('błąd → ostatnia osiągnięta kwota gwarantowana (albo 0)', () => {
  const cases = [[1, 0], [2, 0], [3, 1000], [7, 1000], [8, 40000], [12, 40000]];
  for (const [level, expected] of cases) {
    const { game, fxs, p } = playUntilWrong(level);
    assert.equal(game.phase, 'GAME_OVER', `poziom ${level}`);
    assert.deepEqual(game.state.round.final, { amount: expected, reason: 'wrong' }, `poziom ${level}`);
    assert.equal(game.state.history[0].amount, expected);
    assert.equal(game.playerById(p.id).played, true);
    assert.ok(fxs.some((f) => f.type === 'gameOver' && f.amount === expected));
  }
});

test('rezygnacja → bieżąca kwota, correct w wyniku', () => {
  for (const level of [1, 2, 5, 9]) {
    const { game, clock } = newGame();
    const [p] = addPlayers(game, 1);
    toAnswers(game, p.id);
    for (let l = 1; l < level; l++) {
      answer(game, clock, currentQuestion(game).correct);
      doAct(game, 'next');
      doAct(game, 'showQuestion');
      doAct(game, 'showAllAnswers');
    }
    const q = currentQuestion(game);
    doAct(game, 'walkAway');
    assert.equal(game.phase, 'GAME_OVER');
    const expected = level === 1 ? 0 : amounts[level - 2];
    assert.deepEqual(game.state.round.final, { amount: expected, reason: 'walkAway' });
    assert.equal(game.state.round.result.correct, q.correct);
  }
});

test('rezygnacja niedozwolona po blokadzie', () => {
  const { game } = newGame();
  const [p] = addPlayers(game, 1);
  toAnswers(game, p.id);
  doAct(game, 'select', { letter: 'A' });
  doAct(game, 'lock');
  assert.equal(act(game, 'walkAway').error, 'WRONG_PHASE');
});

test('drabinka niestandardowa: ostatni szczebel → WIN', () => {
  const { game, clock } = newGame({ ladder: [{ amount: 10, safe: false }, { amount: 20, safe: true }, { amount: 30 }] });
  const [p] = addPlayers(game, 1);
  toAnswers(game, p.id);
  for (let l = 1; l <= 3; l++) {
    if (l > 1) { doAct(game, 'showQuestion'); doAct(game, 'showAllAnswers'); }
    answer(game, clock, currentQuestion(game).correct);
    doAct(game, 'next');
  }
  assert.equal(game.phase, 'WIN');
  assert.equal(game.state.round.final.amount, 30);
});

// ---------- Przejścia z tabeli 4.5 ----------

// Budowanie gry w zadanej fazie. Gracze: p1 (w fotelu), p2, p3.
function inPhase(name) {
  const h = newGame();
  const { game, clock } = h;
  const players = addPlayers(game, 3);
  const [p1] = players;
  const steps = {
    LOBBY: () => {},
    FFF_QUESTION: () => doAct(game, 'startFff'),
    FFF_RESULTS: () => {
      doAct(game, 'startFff');
      const q = game.state.fffQuestions.find((x) => x.id === game.state.fff.questionId);
      must(game.playFff(p1.id, q.type === 'order' ? q.order : q.correct));
      doAct(game, 'closeFff');
    },
    INTRO_PLAYER: () => doAct(game, 'assignPlayer', { playerId: p1.id }),
    Q_READY: () => { steps.INTRO_PLAYER(); doAct(game, 'startRound'); },
    Q_SHOWN: () => { steps.Q_READY(); doAct(game, 'showQuestion'); },
    Q_ANSWERS2: () => { steps.Q_SHOWN(); doAct(game, 'showAnswer'); doAct(game, 'showAnswer'); },
    Q_ANSWERS4: () => { steps.Q_SHOWN(); doAct(game, 'showAllAnswers'); },
    Q_SELECTED: () => { steps.Q_ANSWERS4(); doAct(game, 'select', { letter: currentQuestion(game).correct }); },
    Q_LOCKED: () => { steps.Q_SELECTED(); doAct(game, 'lock'); },
    Q_REVEAL_OK: () => { steps.Q_LOCKED(); doAct(game, 'reveal'); clock.advance(1); },
    Q_REVEAL_BAD: () => { steps.Q_ANSWERS4(); answer(game, clock, wrongLetter(currentQuestion(game))); },
    GAME_OVER: () => { steps.Q_REVEAL_BAD(); doAct(game, 'next'); },
    WIN: () => {
      steps.Q_ANSWERS4();
      for (let l = 1; l <= 12; l++) {
        if (l > 1) { doAct(game, 'showQuestion'); doAct(game, 'showAllAnswers'); }
        answer(game, clock, currentQuestion(game).correct);
        doAct(game, 'next');
      }
    },
    ENDED: () => doAct(game, 'endGame'),
  };
  steps[name]();
  return { ...h, players };
}

const PHASE_NAMES = ['LOBBY', 'FFF_QUESTION', 'FFF_RESULTS', 'INTRO_PLAYER', 'Q_READY', 'Q_SHOWN', 'Q_ANSWERS2', 'Q_ANSWERS4',
  'Q_SELECTED', 'Q_LOCKED', 'Q_REVEAL_OK', 'Q_REVEAL_BAD', 'GAME_OVER', 'WIN', 'ENDED'];
const ALL_BUT_ENDED = PHASE_NAMES.filter((p) => p !== 'ENDED');
const PICK = ['Q_ANSWERS4', 'Q_SELECTED'];
const BEFORE_LOCK = ['Q_READY', 'Q_SHOWN', 'Q_ANSWERS2', 'Q_ANSWERS4', 'Q_SELECTED'];

// [akcja, dane(h), fazy dozwolone, oczekiwana faza po akcji (dla nazwy fazy startowej)]
const TABLE = [
  ['startFff', () => ({}), ['LOBBY', 'FFF_RESULTS', 'GAME_OVER', 'WIN'], () => 'FFF_QUESTION'],
  ['closeFff', () => ({}), ['FFF_QUESTION'], () => 'FFF_RESULTS'],
  ['confirmWinner', () => ({}), ['FFF_RESULTS'], () => 'INTRO_PLAYER'],
  ['assignPlayer', (h) => ({ playerId: h.players[1].id }), ['LOBBY', 'FFF_RESULTS', 'GAME_OVER', 'WIN'], () => 'INTRO_PLAYER'],
  ['startRound', () => ({}), ['INTRO_PLAYER'], () => 'Q_READY'],
  ['showQuestion', () => ({}), ['Q_READY'], () => 'Q_SHOWN'],
  ['showAnswer', () => ({}), ['Q_SHOWN', 'Q_ANSWERS2'], () => 'Q_ANSWERS'],
  ['showAllAnswers', () => ({}), ['Q_SHOWN', 'Q_ANSWERS2'], () => 'Q_ANSWERS'],
  ['select', (h) => ({ letter: h.game.state.round && h.game.state.round.questionId ? currentQuestion(h.game).correct : 'A' }), PICK, () => 'Q_SELECTED'],
  ['lock', () => ({}), ['Q_SELECTED'], () => 'Q_LOCKED'],
  ['reveal', () => ({}), ['Q_LOCKED'], () => 'Q_REVEAL'],
  ['next', () => ({}), ['Q_REVEAL_OK', 'Q_REVEAL_BAD'], (from) => (from === 'Q_REVEAL_OK' ? 'Q_READY' : 'GAME_OVER')],
  ['walkAway', () => ({}), BEFORE_LOCK, () => 'GAME_OVER'],
  ['replaceQuestion', () => ({}), BEFORE_LOCK, () => 'Q_READY'],
  ['undo', () => ({}), ['Q_SELECTED', 'Q_LOCKED'], (from) => (from === 'Q_SELECTED' ? 'Q_ANSWERS' : 'Q_SELECTED')],
  ['fifty', () => ({}), PICK, (from) => (from === 'Q_ANSWERS4' ? 'Q_ANSWERS' : 'Q_SELECTED')],
  ['audienceStart', () => ({}), PICK, (from) => (from === 'Q_ANSWERS4' ? 'Q_ANSWERS' : 'Q_SELECTED')],
  ['phoneStart', () => ({}), PICK, (from) => (from === 'Q_ANSWERS4' ? 'Q_ANSWERS' : 'Q_SELECTED')],
  ['toLobby', () => ({}), ['GAME_OVER', 'WIN', 'FFF_RESULTS'], () => 'LOBBY'],
  ['endGame', () => ({}), ALL_BUT_ENDED, () => 'ENDED'],
  ['lockJoin', () => ({ locked: true }), ALL_BUT_ENDED, null],
  ['rename', (h) => ({ playerId: h.players[2].id, name: 'Nowe imię' }), ALL_BUT_ENDED, null],
  ['kick', (h) => ({ playerId: h.players[2].id }), ALL_BUT_ENDED, null],
];

for (const [type, data, allowed, expectPhase] of TABLE) {
  test(`akcja ${type}: dozwolona tylko w ${allowed.join(', ')}`, () => {
    for (const phase of PHASE_NAMES) {
      const h = inPhase(phase);
      const before = h.game.phase;
      const r = act(h.game, type, data(h));
      if (allowed.includes(phase)) {
        assert.equal(r.ok, true, `${type} w ${phase}: ${JSON.stringify(r)}`);
        if (expectPhase) assert.equal(h.game.phase, expectPhase(phase), `${type} z ${phase}`);
      } else {
        assert.equal(r.ok, false, `${type} w ${phase} powinno być odrzucone`);
        assert.equal(typeof r.message, 'string');
        assert.equal(h.game.phase, before, `${type} w ${phase} nie może zmienić fazy`);
      }
    }
  });
}

test('acceptProposal: zaznacza propozycję tabletu; bez propozycji błąd', () => {
  const { game } = inPhase('Q_ANSWERS4');
  assert.equal(act(game, 'acceptProposal').error, 'NO_PROPOSAL');
  must(game.seatPropose('c'));
  assert.equal(game.state.round.proposal, 'C');
  doAct(game, 'acceptProposal');
  assert.equal(game.phase, 'Q_SELECTED');
  assert.equal(game.state.round.selected, 'C');
  const g2 = inPhase('Q_READY').game;
  assert.equal(act(g2, 'acceptProposal').error, 'WRONG_PHASE');
});

test('seat:propose i seat:lifeline – walidacja i prośba czyszczona przez zaznaczenie', () => {
  const { game, fxs } = inPhase('Q_SHOWN');
  assert.equal(game.seatPropose('A').error, 'WRONG_PHASE');
  must(game.seatLifeline('audience'));
  assert.equal(game.state.round.request, 'audience');
  assert.ok(fxs.some((f) => f.type === 'lifelineRequest' && f.lifeline === 'audience'));
  doAct(game, 'showAllAnswers');
  assert.equal(game.seatPropose('X').error, 'BAD_LETTER');
  assert.equal(game.seatLifeline('joker').error, 'BAD_LIFELINE');
  must(game.seatPropose('B'));
  assert.ok(fxs.some((f) => f.type === 'proposal' && f.letter === 'B'));
  doAct(game, 'select', { letter: 'A' });
  assert.equal(game.state.round.request, null);
  must(game.seatLifeline('phone'));
  doAct(game, 'denyRequest');
  assert.equal(game.state.round.request, null);
  assert.equal(act(game, 'denyRequest').error, 'NO_REQUEST');
  must(game.seatLifeline('phone'));
  doAct(game, 'lock');
  assert.equal(game.state.round.request, null);
  assert.equal(game.seatPropose('C').error, 'WRONG_PHASE');
});

test('select: litera spoza A–D odrzucona', () => {
  const { game } = inPhase('Q_ANSWERS4');
  assert.equal(act(game, 'select', { letter: 'E' }).error, 'BAD_LETTER');
  assert.equal(act(game, 'select', {}).error, 'BAD_LETTER');
  assert.equal(act(game, 'select', { letter: 1 }).error, 'BAD_LETTER');
});

test('showAnswer pokazuje kolejno A→D', () => {
  const { game, fxs } = inPhase('Q_SHOWN');
  for (let i = 0; i < 4; i++) {
    doAct(game, 'showAnswer');
    assert.equal(game.state.round.shownCount, i + 1);
    assert.equal(fxs[fxs.length - 1].letter, L[i]);
  }
  assert.equal(act(game, 'showAnswer').ok, false);
  assert.equal(act(game, 'showAllAnswers').ok, false);
  // zaznaczanie dopiero gdy pokazane wszystkie
  const g2 = inPhase('Q_ANSWERS2').game;
  assert.equal(act(g2, 'select', { letter: 'A' }).error, 'WRONG_PHASE');
});

test('undo cofa ostatnie select/lock po kolei', () => {
  const { game } = inPhase('Q_ANSWERS4');
  doAct(game, 'select', { letter: 'A' });
  doAct(game, 'select', { letter: 'C' });
  doAct(game, 'lock');
  doAct(game, 'undo');
  assert.equal(game.phase, 'Q_SELECTED');
  assert.equal(game.state.round.locked, false);
  assert.equal(game.state.round.selected, 'C');
  doAct(game, 'undo');
  assert.equal(game.state.round.selected, 'A');
  assert.equal(game.phase, 'Q_SELECTED');
  doAct(game, 'undo');
  assert.equal(game.state.round.selected, null);
  assert.equal(game.phase, 'Q_ANSWERS');
  assert.equal(act(game, 'undo').ok, false);
});

test('odkrycie z suspensem: revealing, inne akcje odrzucone, endGame dozwolone', () => {
  const h = newGame({ settings: { revealDelayMs: 2500 } });
  const { game, clock, fxs } = h;
  const [p] = addPlayers(game, 2);
  toAnswers(game, p.id);
  const q = currentQuestion(game);
  doAct(game, 'select', { letter: q.correct });
  doAct(game, 'lock');
  doAct(game, 'reveal');
  assert.equal(game.state.revealing, true);
  assert.equal(game.phase, 'Q_LOCKED');
  assert.equal(game.state.round.result, null);
  assert.equal(fxs[fxs.length - 1].type, 'revealing');
  assert.equal(act(game, 'undo').error, 'REVEALING');
  assert.equal(act(game, 'next').error, 'REVEALING');
  assert.equal(act(game, 'reveal').error, 'REVEALING');
  clock.advance(2499);
  assert.equal(game.phase, 'Q_LOCKED');
  clock.advance(1);
  assert.equal(game.phase, 'Q_REVEAL');
  assert.equal(game.state.revealing, false);
  const last = fxs[fxs.length - 1];
  assert.equal(last.type, 'reveal');
  assert.deepEqual({ ok: last.ok, correct: last.correct }, { ok: true, correct: q.correct });

  // endGame w trakcie suspensu
  const h2 = newGame({ settings: { revealDelayMs: 2500 } });
  const [p2] = addPlayers(h2.game, 1);
  toAnswers(h2.game, p2.id);
  doAct(h2.game, 'select', { letter: 'A' });
  doAct(h2.game, 'lock');
  doAct(h2.game, 'reveal');
  doAct(h2.game, 'endGame');
  assert.equal(h2.game.phase, 'ENDED');
  assert.equal(h2.clock.pending(), 0);
  h2.clock.advance(5000);
  assert.equal(h2.game.phase, 'ENDED');
});

test('po ENDED wszystko odrzucane', () => {
  const { game } = inPhase('ENDED');
  assert.equal(act(game, 'startFff').error, 'GAME_ENDED');
  assert.equal(game.addPlayer('X', 'h').error, 'GAME_ENDED');
  assert.equal(game.seatPropose('A').error, 'GAME_ENDED');
});

test('nieznana akcja i złe dane', () => {
  const { game } = newGame();
  assert.equal(game.host({ type: 'hack' }).error, 'UNKNOWN_ACTION');
  assert.equal(game.host({ type: 'constructor' }).error, 'UNKNOWN_ACTION');
  assert.equal(game.host(null).error, 'BAD_REQUEST');
  assert.equal(game.host({}).error, 'BAD_REQUEST');
  assert.equal(act(game, 'lockJoin', { locked: 'tak' }).error, 'BAD_REQUEST');
});

// ---------- Koła ratunkowe ----------

test('50:50 przypisane: usuwa dokładnie fiftyRemove', () => {
  const setData = makeSet({ correctFor: () => 'B' });
  for (const q of setData.questions) q.fiftyRemove = ['A', 'D'];
  const { game, fxs } = newGame({ setData });
  const [p] = addPlayers(game, 1);
  toAnswers(game, p.id);
  assert.deepEqual(game.state.round.removed, []);
  doAct(game, 'fifty');
  assert.deepEqual(game.state.round.removed, ['A', 'D']);
  assert.deepEqual(fxs[fxs.length - 1], { type: 'fifty', at: fxs[fxs.length - 1].at, removed: ['A', 'D'] });
  assert.equal(game.state.round.lifelines.fifty, 'used');
  assert.equal(act(game, 'select', { letter: 'A' }).error, 'INVALID');
  assert.equal(game.seatPropose('D').error, 'INVALID');
  assert.equal(act(game, 'fifty').error, 'LIFELINE_USED');
});

test('50:50 losowe: nigdy nie usuwa poprawnej, zawsze 2 błędne', () => {
  for (let seed = 1; seed <= 60; seed++) {
    const { game } = newGame({ setData: makeSet({ fifty: false }), seed });
    const [p] = addPlayers(game, 1);
    toAnswers(game, p.id);
    const q = currentQuestion(game);
    doAct(game, 'fifty');
    const removed = game.state.round.removed;
    assert.equal(removed.length, 2);
    assert.equal(new Set(removed).size, 2);
    assert.ok(!removed.includes(q.correct), `seed ${seed}`);
  }
});

test('50:50 po zaznaczeniu usuniętej odpowiedzi czyści zaznaczenie i propozycję', () => {
  const setData = makeSet({ correctFor: () => 'B' });
  for (const q of setData.questions) q.fiftyRemove = ['A', 'D'];
  const { game } = newGame({ setData });
  const [p] = addPlayers(game, 1);
  toAnswers(game, p.id);
  must(game.seatPropose('A'));
  doAct(game, 'select', { letter: 'D' });
  doAct(game, 'fifty');
  assert.equal(game.state.round.selected, null);
  assert.equal(game.state.round.proposal, null);
  assert.equal(game.phase, 'Q_ANSWERS');
});

test('publiczność: jeden głos, zmiana głosu, gracz w fotelu nie głosuje, procenty = 100', () => {
  const { game, clock, fxs } = newGame({ settings: { audienceSeconds: 20 } });
  const players = addPlayers(game, 8);
  const [hot] = players;
  toAnswers(game, hot.id);
  assert.equal(game.playVote(players[1].id, 'A').error, 'NOT_ACTIVE');
  doAct(game, 'audienceStart');
  assert.equal(game.state.round.lifelines.audience, 'active');
  assert.ok(fxs.some((f) => f.type === 'audienceStart'));
  assert.equal(game.playVote(hot.id, 'A').error, 'NOT_ALLOWED');
  assert.equal(game.playVote(players[1].id, 'Z').error, 'BAD_LETTER');
  must(game.playVote(players[1].id, 'A'));
  must(game.playVote(players[1].id, 'B')); // zmiana głosu
  must(game.playVote(players[2].id, 'B'));
  must(game.playVote(players[3].id, 'C'));
  assert.equal(Object.keys(game.state.round.audience.votes).length, 3);
  assert.equal(game.state.round.audience.votes[players[1].id], 'B');
  // podczas głosowania nie można zablokować ani użyć innego koła
  doAct(game, 'select', { letter: 'A' });
  assert.equal(act(game, 'lock').error, 'LIFELINE_ACTIVE');
  assert.equal(act(game, 'phoneStart').error, 'LIFELINE_ACTIVE');
  assert.equal(act(game, 'fifty').error, 'LIFELINE_ACTIVE');
  clock.advance(20000);
  assert.equal(game.state.round.audience.status, 'closed');
  assert.equal(game.state.round.lifelines.audience, 'used');
  assert.ok(fxs.some((f) => f.type === 'audienceClosed'));
  assert.equal(game.playVote(players[4].id, 'A').error, 'NOT_ACTIVE');
  const pc = percentOf(game.state.round.audience.votes);
  assert.equal(pc.A + pc.B + pc.C + pc.D, 100);
  assert.deepEqual(pc, { A: 0, B: 67, C: 33, D: 0 });
  doAct(game, 'lock');
});

test('publiczność zamyka się, gdy zagłosują wszyscy uprawnieni; audienceClose przed czasem', () => {
  const { game } = newGame();
  const players = addPlayers(game, 4);
  toAnswers(game, players[0].id);
  doAct(game, 'audienceStart');
  game.setPlayerConnected(players[3].id, false); // rozłączony nie blokuje zamknięcia
  must(game.playVote(players[1].id, 'A'));
  assert.equal(game.state.round.audience.status, 'voting');
  must(game.playVote(players[2].id, 'C'));
  assert.equal(game.state.round.audience.status, 'closed');

  const h = newGame();
  const ps = addPlayers(h.game, 3);
  toAnswers(h.game, ps[0].id);
  doAct(h.game, 'audienceStart');
  doAct(h.game, 'audienceClose');
  assert.equal(h.game.state.round.audience.status, 'closed');
  assert.equal(act(h.game, 'audienceClose').error, 'NOT_ACTIVE');
});

test('procenty zawsze sumują się do 100', () => {
  const rnd = seededRandom(3);
  for (let i = 0; i < 300; i++) {
    const votes = {};
    const n = 1 + Math.floor(rnd() * 40);
    for (let k = 0; k < n; k++) votes['p' + k] = L[Math.floor(rnd() * 4)];
    const pc = percentOf(votes);
    assert.equal(pc.A + pc.B + pc.C + pc.D, 100);
  }
  assert.deepEqual(percentOf({}), { A: 0, B: 0, C: 0, D: 0 });
});

test('telefon: odpowiada tylko przyjaciel; answered → done przy następnej akcji pytania', () => {
  const { game, fxs } = newGame({ settings: { phoneSeconds: 30 } });
  const players = addPlayers(game, 4);
  const [hot, friend, other] = players;
  toAnswers(game, hot.id);
  assert.equal(act(game, 'phoneStart', { friendId: hot.id }).error, 'NO_PLAYER');
  assert.equal(act(game, 'phoneStart', { friendId: 'p999' }).error, 'NO_PLAYER');
  doAct(game, 'phoneStart', { friendId: friend.id });
  assert.ok(fxs.some((f) => f.type === 'phoneStart' && f.friendName === friend.name));
  assert.equal(game.state.round.phone.status, 'ringing');
  assert.equal(game.state.round.lifelines.phone, 'active');
  assert.equal(game.playPhone(other.id, 'A', 50).error, 'NOT_FRIEND');
  assert.equal(game.playPhone(hot.id, 'A', 50).error, 'NOT_FRIEND');
  assert.equal(game.playPhone(friend.id, 'A', 150).error, 'BAD_CONFIDENCE');
  assert.equal(game.playPhone(friend.id, 'A', '50').error, 'BAD_CONFIDENCE');
  assert.equal(game.playPhone(friend.id, 'Q', 50).error, 'BAD_LETTER');
  must(game.playPhone(friend.id, 'b', 80));
  assert.equal(game.state.round.phone.status, 'answered');
  assert.deepEqual(game.state.round.phone.answer, { letter: 'B', confidence: 80 });
  assert.equal(game.state.round.lifelines.phone, 'used');
  assert.ok(fxs.some((f) => f.type === 'phoneAnswered'));
  assert.equal(game.playPhone(friend.id, 'C', 80).error, 'NOT_ACTIVE');
  doAct(game, 'select', { letter: 'B' });
  assert.equal(game.state.round.phone.status, 'done');
  assert.deepEqual(game.state.round.phone.answer, { letter: 'B', confidence: 80 });
});

test('telefon: koniec po czasie, phoneEnd, rozmowa na żywo bez przyjaciela, rozłączony przyjaciel', () => {
  const { game, clock } = newGame({ settings: { phoneSeconds: 30 } });
  const players = addPlayers(game, 3);
  toAnswers(game, players[0].id);
  game.setPlayerConnected(players[2].id, false);
  assert.equal(act(game, 'phoneStart', { friendId: players[2].id }).error, 'NOT_CONNECTED');
  doAct(game, 'phoneStart');
  assert.equal(game.state.round.phone.friendId, null);
  assert.equal(game.state.round.phone.deadline, clock.now() + 30000);
  doAct(game, 'select', { letter: 'A' });
  assert.equal(act(game, 'lock').error, 'LIFELINE_ACTIVE');
  clock.advance(30000);
  assert.equal(game.state.round.phone.status, 'done');
  assert.equal(game.state.round.lifelines.phone, 'used');
  doAct(game, 'lock');

  const h = newGame();
  const ps = addPlayers(h.game, 2);
  toAnswers(h.game, ps[0].id);
  doAct(h.game, 'phoneStart', { friendId: ps[1].id });
  doAct(h.game, 'phoneEnd');
  assert.equal(h.game.state.round.phone.status, 'done');
  assert.equal(act(h.game, 'phoneEnd').error, 'NOT_ACTIVE');
  assert.equal(h.game.playPhone(ps[1].id, 'A', 10).error, 'NOT_ACTIVE');
});

test('koła są per gracz i mogą być wyłączone w ustawieniach', () => {
  const { game, clock } = newGame({ settings: { lifelines: ['fifty', 'phone'] } });
  const [p1, p2] = addPlayers(game, 3);
  toAnswers(game, p1.id);
  assert.deepEqual(game.state.round.lifelines, { fifty: 'available', audience: 'disabled', phone: 'available' });
  assert.equal(act(game, 'audienceStart').error, 'LIFELINE_DISABLED');
  assert.equal(game.seatLifeline('audience').error, 'LIFELINE_DISABLED');
  doAct(game, 'fifty');
  answer(game, clock, wrongLetter(currentQuestion(game)));
  doAct(game, 'next');
  assert.equal(game.phase, 'GAME_OVER');
  doAct(game, 'assignPlayer', { playerId: p2.id });
  assert.deepEqual(game.state.round.lifelines, { fifty: 'available', audience: 'disabled', phone: 'available' });
});

test('wymiana pytania: inne pytanie, stan pytania od nowa, użyte koło zostaje użyte', () => {
  const { game } = newGame();
  const [p] = addPlayers(game, 2);
  toAnswers(game, p.id);
  const before = game.state.round.questionId;
  doAct(game, 'fifty');
  doAct(game, 'select', { letter: currentQuestion(game).correct });
  doAct(game, 'replaceQuestion');
  const r = game.state.round;
  assert.notEqual(r.questionId, before);
  assert.equal(game.phase, 'Q_READY');
  assert.equal(r.level, 1);
  assert.deepEqual([r.shownCount, r.removed, r.selected, r.locked, r.questionShown], [0, [], null, false, false]);
  assert.equal(r.lifelines.fifty, 'used');
});

// ---------- Losowanie pytań ----------

test('pytania się nie powtarzają; brak pytania z poziomu → najbliższy poziom', () => {
  // tylko poziomy 1, 5 i 12 (po 4 pytania)
  const setData = makeSet({ perLevel: 4, levels: 12 });
  setData.questions = setData.questions.filter((q) => [1, 5, 12].includes(q.level));
  const { game, clock } = newGame({ setData });
  const [p] = addPlayers(game, 1);
  toAnswers(game, p.id);
  const seen = [];
  for (let l = 1; l <= 12; l++) {
    if (l > 1) { doAct(game, 'showQuestion'); doAct(game, 'showAllAnswers'); }
    const q = currentQuestion(game);
    seen.push({ l, ql: q.level, id: q.id });
    answer(game, clock, q.correct);
    doAct(game, 'next');
  }
  assert.equal(new Set(seen.map((x) => x.id)).size, 12, 'bez powtórzeń');
  // szczebel 4: poziom 5 (odległość 1) wygrywa z poziomem 1 (odległość 3); przy równej odległości – niższy
  assert.deepEqual(seen.map((x) => x.ql), [1, 1, 1, 5, 5, 5, 5, 12, 12, 12, 12, 1]);
});

test('gdy brak nieużytych pytań – dowolne, ale nie bieżące', () => {
  const setData = makeSet({ perLevel: 1 }); // dokładnie 12
  const { game, clock } = newGame({ setData });
  const [p1, p2] = addPlayers(game, 2);
  toAnswers(game, p1.id);
  for (let l = 1; l <= 11; l++) { answer(game, clock, currentQuestion(game).correct); doAct(game, 'next'); doAct(game, 'showQuestion'); doAct(game, 'showAllAnswers'); }
  const cur = game.state.round.questionId;
  doAct(game, 'replaceQuestion');
  assert.notEqual(game.state.round.questionId, cur);
  doAct(game, 'walkAway');
  doAct(game, 'assignPlayer', { playerId: p2.id });
  doAct(game, 'startRound');
  assert.ok(game.state.round.questionId);
});

test('normalizeSet nadaje id i odrzuca błędne pytania', () => {
  const n = normalizeSet({
    questions: [
      { level: 1, text: 'a', answers: { A: '1', B: '2', C: '3', D: '4' }, correct: 'A' },
      { level: 1, text: 'b', answers: { A: '1', B: '2', C: '3', D: '4' }, correct: 'E' },
      { level: 1, text: 'c', answers: { A: '1', B: '2', C: '3' }, correct: 'A' },
      { id: 'x', level: 3, text: 'd', answers: { A: '1', B: '2', C: '3', D: '4' }, correct: 'B', fiftyRemove: ['B', 'C'] },
    ],
    fff: [{ type: 'order', text: 't', answers: { A: '1', B: '2', C: '3', D: '4' }, order: ['A', 'A', 'B', 'C'] },
      { type: 'single', text: 't', answers: { A: '1', B: '2', C: '3', D: '4' }, correct: 'D' }],
  });
  assert.equal(n.questions.length, 2);
  assert.equal(n.questions[0].id, 'q1');
  assert.equal(n.questions[1].fiftyRemove, null, 'fiftyRemove z poprawną literą odrzucone');
  assert.equal(n.fffQuestions.length, 1);
});

// ---------- Eliminacje ----------

function fffGame(n = 4, settings = {}) {
  const h = newGame({ settings: { fffSeconds: 20, ...settings }, setData: makeSet({ fffCount: 1 }) });
  const players = addPlayers(h.game, n);
  return { ...h, players };
}

test('eliminacje: korekta RTT – wolne łącze nie przegrywa', () => {
  const { game, clock, players } = fffGame(3);
  const [a, b, c] = players;
  for (let i = 0; i < 7; i++) { game.addRtt(a.id, 20); game.addRtt(b.id, 400); }
  game.addRtt(b.id, 5000); // pojedynczy skok nie psuje mediany
  doAct(game, 'startFff');
  const t0 = game.state.fff.t0;
  const order = ['B', 'D', 'A', 'C'];
  must(game.playFff(a.id, order, t0 + 1100)); // 1100 − 10 = 1090
  must(game.playFff(b.id, order, t0 + 1250)); // 1250 − 200 = 1050
  assert.equal(game.playFff(a.id, order, t0 + 1300).error, 'ALREADY_ANSWERED');
  must(game.playFff(c.id, ['A', 'B', 'C', 'D'], t0 + 500));
  // wszyscy odpowiedzieli → auto-zamknięcie
  assert.equal(game.phase, 'FFF_RESULTS');
  const f = game.state.fff;
  assert.deepEqual(f.results.map((r) => [r.playerId, r.timeMs, r.ok]), [[b.id, 1050, true], [a.id, 1090, true], [c.id, 500, false]]);
  assert.equal(f.winnerId, b.id);
  assert.equal(f.tie, true); // 40 ms ≤ 100 ms
  doAct(game, 'confirmWinner', { playerId: a.id });
  assert.equal(game.state.round.playerId, a.id);
  assert.equal(game.phase, 'INTRO_PLAYER');
  clock.advance(60000);
});

test('eliminacje: bez remisu, nikt poprawnie, zamknięcie po czasie', () => {
  const { game, clock, players } = fffGame(3);
  doAct(game, 'startFff');
  const t0 = game.state.fff.t0;
  must(game.playFff(players[0].id, ['B', 'D', 'A', 'C'], t0 + 1000));
  must(game.playFff(players[1].id, ['B', 'D', 'A', 'C'], t0 + 1200));
  clock.advance(20000 + 1000);
  assert.equal(game.phase, 'FFF_RESULTS');
  assert.equal(game.state.fff.winnerId, players[0].id);
  assert.equal(game.state.fff.tie, false);
  doAct(game, 'confirmWinner');
  assert.equal(game.state.round.playerId, players[0].id);

  const h = fffGame(2);
  doAct(h.game, 'startFff');
  must(h.game.playFff(h.players[0].id, ['A', 'B', 'C', 'D']));
  doAct(h.game, 'closeFff');
  assert.equal(h.game.state.fff.winnerId, null);
  assert.equal(act(h.game, 'confirmWinner').error, 'NO_WINNER');
  doAct(h.game, 'startFff'); // kolejne pytanie eliminacyjne
  assert.equal(h.game.phase, 'FFF_QUESTION');
});

test('eliminacje: grający już w fotelu i rozłączeni wykluczeni; walidacja odpowiedzi; spóźnienie', () => {
  const { game, clock, players } = fffGame(4);
  const [a, b, c, d] = players;
  toAnswers(game, a.id);
  doAct(game, 'walkAway');
  assert.equal(game.playerById(a.id).played, true);
  doAct(game, 'startFff');
  const t0 = game.state.fff.t0;
  assert.equal(game.playFff(a.id, ['B', 'D', 'A', 'C'], t0 + 100).error, 'NOT_ELIGIBLE');
  assert.equal(game.playFff(b.id, ['B', 'B', 'A', 'C'], t0 + 100).error, 'BAD_ANSWER');
  assert.equal(game.playFff(b.id, 'B', t0 + 100).error, 'BAD_ANSWER');
  must(game.playFff(b.id, ['b', 'd', 'a', 'c'], t0 + 300));
  must(game.playFff(c.id, ['B', 'D', 'A', 'C'], t0 + 200));
  game.setPlayerConnected(c.id, false);
  assert.equal(game.playFff(d.id, ['B', 'D', 'A', 'C'], t0 + 20001).error, 'TOO_LATE');
  clock.advance(21000);
  const ids = game.state.fff.results.map((r) => r.playerId);
  assert.deepEqual(ids, [b.id], 'rozłączony c i grający a nie są w rankingu');
  assert.equal(game.state.fff.winnerId, b.id);
});

test('eliminacje: kolejne pytania bez powtórzeń, potem dowolne inne niż ostatnie', () => {
  const h = newGame({ setData: makeSet({ fffCount: 3 }) });
  addPlayers(h.game, 1);
  const seen = [];
  for (let i = 0; i < 4; i++) {
    doAct(h.game, 'startFff');
    seen.push(h.game.state.fff.questionId);
    doAct(h.game, 'closeFff');
  }
  assert.equal(new Set(seen.slice(0, 3)).size, 3);
  assert.notEqual(seen[3], seen[2]);
});

// ---------- Uczestnicy ----------

test('dołączanie: duplikaty imion, blokada, walidacja imienia, kick i rename', () => {
  const { game, fxs } = newGame();
  const a = must(game.addPlayer('  Ola   K. ', 'h1')).player;
  assert.equal(a.name, 'Ola K.');
  assert.equal(must(game.addPlayer('ola k.', 'h2')).player.name, 'ola k. (2)');
  assert.equal(must(game.addPlayer('Ola K.', 'h3')).player.name, 'Ola K. (3)');
  assert.ok(fxs.some((f) => f.type === 'joined' && f.name === 'Ola K.'));
  assert.equal(game.addPlayer('', 'h').error, 'BAD_NAME');
  assert.equal(game.addPlayer('x'.repeat(21), 'h').error, 'BAD_NAME');
  assert.equal(game.addPlayer(42, 'h').error, 'BAD_NAME');
  doAct(game, 'lockJoin', { locked: true });
  assert.equal(game.addPlayer('Nowy', 'h9').error, 'LOCKED');
  doAct(game, 'lockJoin', { locked: false });
  doAct(game, 'rename', { playerId: a.id, name: 'Ola' });
  assert.equal(game.playerById(a.id).name, 'Ola');
  assert.equal(act(game, 'rename', { playerId: a.id, name: '' }).error, 'BAD_NAME');
  toAnswers(game, a.id);
  assert.equal(act(game, 'kick', { playerId: a.id }).error, 'HOT_SEAT');
  const r = act(game, 'kick', { playerId: 'p2' });
  assert.equal(r.ok, true);
  assert.equal(r.kickedPlayerId, 'p2');
  assert.equal(game.playerById('p2'), null);
  assert.equal(game.isKickedToken('h2'), true);
  assert.equal(game.playerByTokenHash('h2'), null);
  assert.equal(act(game, 'kick', { playerId: 'p2' }).error, 'NO_PLAYER');
});

test('kick przyjaciela w trakcie telefonu kończy telefon; kick głosującego usuwa głos', () => {
  const { game } = newGame();
  const ps = addPlayers(game, 4);
  toAnswers(game, ps[0].id);
  doAct(game, 'audienceStart');
  must(game.playVote(ps[1].id, 'A'));
  doAct(game, 'kick', { playerId: ps[1].id });
  assert.equal(game.state.round.audience.votes[ps[1].id], undefined);
  doAct(game, 'audienceClose');
  doAct(game, 'phoneStart', { friendId: ps[2].id });
  doAct(game, 'kick', { playerId: ps[2].id });
  assert.equal(game.state.round.phone.status, 'done');
});

// ---------- Zapis i odtworzenie ----------

function roundTrip(h, extra = {}) {
  const json = JSON.parse(JSON.stringify(h.game.toJSON()));
  h.game.dispose();
  const fxs = [];
  const game = fromJSON(json, { clock: h.clock, random: seededRandom(9), onFx: (f) => fxs.push(f), ...extra });
  return { game, fxs, json };
}

test('toJSON/fromJSON w środku pytania – stan identyczny, gra toczy się dalej', () => {
  const h = newGame();
  const ps = addPlayers(h.game, 3);
  toAnswers(h.game, ps[0].id);
  doAct(h.game, 'fifty');
  must(h.game.seatPropose(currentQuestion(h.game).correct));
  doAct(h.game, 'select', { letter: currentQuestion(h.game).correct });
  const before = h.game.toJSON();
  const { game } = roundTrip(h);
  const after = game.toJSON();
  // po restarcie nikt nie jest połączony
  assert.ok(after.players.every((p) => p.connected === false));
  for (const p of before.players) p.connected = false;
  assert.deepEqual(after, before);
  doAct(game, 'lock');
  doAct(game, 'reveal');
  h.clock.advance(1);
  assert.equal(game.phase, 'Q_REVEAL');
  assert.equal(game.state.round.result.ok, true);
});

test('fromJSON w trakcie głosowania: licznik odtworzony; głosy zachowane', () => {
  const h = newGame({ settings: { audienceSeconds: 20 } });
  const ps = addPlayers(h.game, 4);
  toAnswers(h.game, ps[0].id);
  doAct(h.game, 'audienceStart');
  must(h.game.playVote(ps[1].id, 'C'));
  h.clock.advance(5000);
  const { game, fxs } = roundTrip(h);
  assert.equal(game.state.round.audience.status, 'voting');
  // telefony wracają po restarcie
  for (const p of ps) game.setPlayerConnected(p.id, true);
  must(game.playVote(ps[2].id, 'C'));
  h.clock.advance(14999);
  assert.equal(game.state.round.audience.status, 'voting');
  h.clock.advance(1);
  assert.equal(game.state.round.audience.status, 'closed');
  assert.ok(fxs.some((f) => f.type === 'audienceClosed'));
  assert.deepEqual(percentOf(game.state.round.audience.votes), { A: 0, B: 0, C: 100, D: 0 });
});

test('fromJSON z deadline w przeszłości → natychmiastowe zamknięcie (głosowanie, telefon, eliminacje, suspens)', () => {
  // głosowanie
  let h = newGame({ settings: { audienceSeconds: 20 } });
  let ps = addPlayers(h.game, 3);
  toAnswers(h.game, ps[0].id);
  doAct(h.game, 'audienceStart');
  let json = h.game.toJSON();
  h.game.dispose();
  h.clock.advance(60000);
  let changed = 0;
  let g = fromJSON(json, { clock: h.clock, onChange: () => changed++ });
  assert.equal(g.state.round.audience.status, 'closed');
  assert.ok(changed > 0);

  // telefon
  h = newGame();
  ps = addPlayers(h.game, 3);
  toAnswers(h.game, ps[0].id);
  doAct(h.game, 'phoneStart', { friendId: ps[1].id });
  json = h.game.toJSON();
  h.clock.advance(60000);
  g = fromJSON(json, { clock: h.clock });
  assert.equal(g.state.round.phone.status, 'done');

  // eliminacje
  h = newGame();
  ps = addPlayers(h.game, 2);
  doAct(h.game, 'startFff');
  must(h.game.playFff(ps[0].id, h.game.state.fffQuestions.find((q) => q.id === h.game.state.fff.questionId).type === 'order' ? ['B', 'D', 'A', 'C'] : 'C'));
  json = h.game.toJSON();
  h.clock.advance(60000);
  g = fromJSON(json, { clock: h.clock });
  assert.equal(g.phase, 'FFF_RESULTS');
  assert.equal(g.state.fff.results.length, 0, 'po restarcie gracz rozłączony – wykluczony');

  // suspens
  h = newGame({ settings: { revealDelayMs: 3000 } });
  ps = addPlayers(h.game, 1);
  toAnswers(h.game, ps[0].id);
  doAct(h.game, 'select', { letter: 'A' });
  doAct(h.game, 'lock');
  doAct(h.game, 'reveal');
  json = h.game.toJSON();
  h.clock.advance(10000);
  g = fromJSON(json, { clock: h.clock });
  assert.equal(g.phase, 'Q_REVEAL');
  assert.equal(g.state.revealing, false);
});

test('fromJSON odrzuca nieznany format', () => {
  assert.throws(() => fromJSON({ v: 999 }));
  assert.throws(() => fromJSON(null));
});

test('onChange: ważne zmiany (zmiana fazy) oznaczone', () => {
  const { game, changes } = newGame();
  addPlayers(game, 1);
  changes.length = 0;
  doAct(game, 'lockJoin', { locked: true });
  assert.equal(changes[changes.length - 1].important, false);
  doAct(game, 'startFff');
  assert.equal(changes[changes.length - 1].important, true);
});
